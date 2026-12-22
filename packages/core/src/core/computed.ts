/**
 * @module ComputedNodes
 *
 * Responsibility:
 * Defines derived reactive nodes (`ComputedAtom`) as flat data records and
 * modular evaluation functions. Manages both synchronous and asynchronous
 * reactive calculations.
 *
 * Design Intent:
 * Implements a pull-based, lazy evaluation strategy using bitmask state
 * transitions, version-aware resolution, and shared `tracker.ts` primitives.
 */

import { isPromise, mergeValues } from '@but212/atom-effect-utils';
import {
  AsyncState,
  BRAND,
  BrandFlags,
  EMPTY_ERROR_ARRAY,
  ERROR_MESSAGES,
  FLAGS,
  IS_DEV,
  UNINITIALIZED_EPOCH,
  UNSET,
} from '@/constants';
import {
  isSessionStale,
  nodeNotifySubscribers,
  nodeSubscribe,
  trackingContext,
  untracked,
} from '@/core/base';
import type {
  AsyncStateType,
  ComputedAtom,
  ComputedOptions,
  Dependency,
  DependencyId,
  DependencyLink,
  MergedDependencyValue,
  ReactiveRecord,
  SubscribableNode,
  Subscriber,
  SubscriberTarget,
  TrackerNode,
} from '@/types';
import {
  ComputedError,
  debug,
  generateId,
  invokeErrorHandler,
  isSystemError,
  nextSmi,
  type SlotBuffer,
  wrapError,
} from '@/utils';
import { isDepsDirty, runTracked, trackDependency, truncateDepsFrom } from './tracker';

const STATE_MASKS = {
  CYCLIC_OR_RECOMPUTING_MASK: FLAGS.RECOMPUTING | FLAGS.CHECKING_DIRTY,
  LIFECYCLE_MASK: FLAGS.ASYNC_MASK | FLAGS.DIRTY,
  STABLE_MASK:
    FLAGS.ASYNC_MASK | FLAGS.DIRTY | FLAGS.FORCE_COMPUTE | FLAGS.DISPOSED | FLAGS.RECOMPUTING,
} as const;

interface ComputedRecord<T>
  extends ComputedAtom<T>,
    ReactiveRecord<T>,
    Omit<Subscriber, 'isComputed'>,
    SubscribableNode<T>,
    Omit<TrackerNode, 'isComputed'> {
  readonly isDirty: boolean;
  flags: number;
  readonly id: DependencyId;
  version: number;
  _lastSeenEpoch: number;
  _error: Error | null;
  _subscriberSlots: SlotBuffer<SubscriberTarget<T>> | null;
  _depSlots: SlotBuffer<DependencyLink> | null;
  _trackEpoch: number;
  _trackCount: number;
  _sessionId: number;
  readonly [BRAND]: number;

  _value: T;
  _isEqual: (a: T, b: T) => boolean;
  _computationCallback: (() => T | Promise<T>) | null;
  _defaultValue: T | typeof UNSET;
  _onErrorCallback: ((error: Error) => void) | null;
}

function getFallbackOrError<T>(node: ComputedRecord<T>, error: Error): T {
  if (node._defaultValue !== UNSET) {
    return node._defaultValue;
  }
  throw error;
}

function checkComputedValueState<T>(node: ComputedRecord<T>): T {
  if ((node.flags & FLAGS.DISPOSED) !== 0) {
    throw new ComputedError(ERROR_MESSAGES.COMPUTED_DISPOSED);
  }

  const flags = node.flags;
  if ((flags & FLAGS.ASYNC_MASK) === FLAGS.REJECTED && (flags & FLAGS.DIRTY) === 0) {
    return getFallbackOrError(node, node._error as Error);
  }

  if ((flags & STATE_MASKS.CYCLIC_OR_RECOMPUTING_MASK) !== 0) {
    throw new ComputedError(ERROR_MESSAGES.COMPUTED_CIRCULAR_DEPENDENCY);
  }

  node.flags = flags | FLAGS.CHECKING_DIRTY;
  try {
    const currentFlags = node.flags;
    const asyncState = currentFlags & FLAGS.ASYNC_MASK;
    if (
      (currentFlags & (FLAGS.FORCE_COMPUTE | FLAGS.DIRTY)) !== 0 ||
      asyncState === FLAGS.IDLE ||
      isDepsDirty(node, true)
    ) {
      recomputeComputed(node);
    }
  } finally {
    node.flags &= ~FLAGS.CHECKING_DIRTY;
  }

  const nextFlags = node.flags;
  const asyncState = nextFlags & FLAGS.ASYNC_MASK;
  if (asyncState === FLAGS.RESOLVED) return node._value;

  if (asyncState === FLAGS.REJECTED) {
    return getFallbackOrError(node, node._error as Error);
  }

  return getFallbackOrError(
    node,
    new ComputedError(ERROR_MESSAGES.COMPUTED_ASYNC_PENDING_NO_DEFAULT)
  );
}

function recomputeComputed<T>(node: ComputedRecord<T>): void {
  const computationCallback = node._computationCallback;
  if (!computationCallback) return;

  node.flags = (node.flags & ~FLAGS.FORCE_COMPUTE) | FLAGS.RECOMPUTING;

  try {
    let computedValue: T | Promise<T>;
    try {
      computedValue = runTracked(node, computationCallback);
    } catch (computationError) {
      if (isSystemError(computationError)) {
        throw computationError;
      }
      handleComputedError(node, computationError, ERROR_MESSAGES.COMPUTED_COMPUTATION_FAILED);
      return;
    }

    if (isPromise(computedValue)) {
      handleComputedAsync(node, computedValue);
    } else {
      finalizeComputedResolution(node, computedValue);
    }
  } finally {
    node.flags &= ~FLAGS.RECOMPUTING;
  }
}

function handleComputedAsync<T>(node: ComputedRecord<T>, promise: Promise<T>): void {
  const flushSessionId = ++node._sessionId;
  node.flags = (node.flags & ~(STATE_MASKS.LIFECYCLE_MASK | FLAGS.RECOMPUTING)) | FLAGS.PENDING;
  nodeNotifySubscribers(node, undefined, undefined);

  promise.then(
    (result) => {
      if (isSessionStale(node, flushSessionId)) return;

      if ((node.flags & FLAGS.DIRTY) !== 0 || isDepsDirty(node, true)) {
        node.flags |= FLAGS.FORCE_COMPUTE;
        return markComputedDirty(node);
      }

      finalizeComputedResolution(node, result);
      nodeNotifySubscribers(node, result, undefined);
    },
    (error) => {
      if (isSessionStale(node, flushSessionId)) return;
      if ((node.flags & FLAGS.DIRTY) !== 0 || isDepsDirty(node, true)) {
        node.flags |= FLAGS.FORCE_COMPUTE;
        return markComputedDirty(node);
      }
      handleComputedError(node, error, ERROR_MESSAGES.COMPUTED_ASYNC_COMPUTATION_FAILED);
    }
  );
}

function handleComputedError<T>(node: ComputedRecord<T>, error: unknown, message: string): void {
  node.flags = (node.flags & ~(STATE_MASKS.LIFECYCLE_MASK | FLAGS.RECOMPUTING)) | FLAGS.REJECTED;

  const wrappedError = wrapError(error, ComputedError, message);
  node.version = nextSmi(node.version);
  node._error = wrappedError;

  invokeErrorHandler(node._onErrorCallback as ((error: unknown) => void) | null, wrappedError);
  nodeNotifySubscribers(node, undefined, undefined);
}

function finalizeComputedResolution<T>(node: ComputedRecord<T>, value: T): void {
  const flags = node.flags;
  const asyncState = flags & FLAGS.ASYNC_MASK;
  if (asyncState !== FLAGS.RESOLVED || !node._isEqual(node._value, value)) {
    node.version = nextSmi(node.version);
  }

  node._value = value;
  node._error = null;
  node.flags = (flags & ~(STATE_MASKS.LIFECYCLE_MASK | FLAGS.RECOMPUTING)) | FLAGS.RESOLVED;
}

function markComputedDirty<T>(node: ComputedRecord<T>): void {
  const flags = node.flags;

  if (
    (flags & (FLAGS.DISPOSED | FLAGS.RECOMPUTING | FLAGS.DIRTY)) !== 0 ||
    (!(flags & FLAGS.FORCE_COMPUTE) && !isDepsDirty(node, false))
  ) {
    return;
  }

  node.flags = flags | FLAGS.DIRTY;
  if (IS_DEV) debug.trackUpdate(node.id);
  nodeNotifySubscribers(node, undefined, undefined);
}

function disposeComputed<T>(node: ComputedRecord<T>): void {
  if ((node.flags & FLAGS.DISPOSED) !== 0) return;

  truncateDepsFrom(node, 0);
  node._subscriberSlots?.clear();

  node._computationCallback = null;
  node._isEqual = Object.is;
  node._defaultValue = UNSET;
  node._onErrorCallback = null;

  node.flags = FLAGS.DISPOSED | FLAGS.DIRTY | FLAGS.IDLE;
  node._error = null;
}

function collectTrackedErrors(startNode: ComputedRecord<unknown>, stopOnFirst: boolean): Error[] {
  type ErrorWalkNode = ReactiveRecord & { _depSlots?: TrackerNode['_depSlots'] };
  const collected: Error[] = [];
  const seen = new Set<number>();

  const walk = (node: ErrorWalkNode): boolean => {
    if (seen.has(node.id)) return false;
    seen.add(node.id);

    if (node._error) {
      collected.push(node._error);
      if (stopOnFirst) return true;
    }

    const slots = node._depSlots;
    if (slots) {
      const slotsLength = slots.length;
      for (let i = 0; i < slotsLength; i++) {
        const dependency = slots.at(i)?.node;
        if (dependency?.isComputed && walk(dependency as ErrorWalkNode)) return true;
      }
    }
    return false;
  };

  walk(startNode);
  return collected;
}

function trackComputedRead(node: ComputedRecord<unknown>): void {
  const ctx = trackingContext.current;
  if (ctx && ctx !== node && (node.flags & FLAGS.DISPOSED) === 0) {
    ctx.addDependency(node);
  }
}

const computedPrototype = {
  isComputed: true,

  get isDisposed(): boolean {
    return ((this as unknown as ComputedRecord<unknown>).flags & FLAGS.DISPOSED) !== 0;
  },
  get isDirty(): boolean {
    return ((this as unknown as ComputedRecord<unknown>).flags & FLAGS.DIRTY) !== 0;
  },
  get isRejected(): boolean {
    const node = this as unknown as ComputedRecord<unknown>;
    trackComputedRead(node);
    return (node.flags & FLAGS.ASYNC_MASK) === FLAGS.REJECTED;
  },
  get value(): unknown {
    const node = this as unknown as ComputedRecord<unknown>;
    if ((node.flags & STATE_MASKS.STABLE_MASK) === FLAGS.RESOLVED) {
      trackComputedRead(node);
      return node._value;
    }
    try {
      return checkComputedValueState(node);
    } finally {
      trackComputedRead(node);
    }
  },
  peek<T>(this: ComputedRecord<T>): T {
    return this._value;
  },
  get state(): AsyncStateType {
    const node = this as unknown as ComputedRecord<unknown>;
    trackComputedRead(node);
    const asyncState = node.flags & FLAGS.ASYNC_MASK;
    if (asyncState === FLAGS.RESOLVED) return AsyncState.RESOLVED;
    if (asyncState === FLAGS.PENDING) return AsyncState.PENDING;
    if (asyncState === FLAGS.REJECTED) return AsyncState.REJECTED;
    return AsyncState.IDLE;
  },
  get hasError(): boolean {
    const node = this as unknown as ComputedRecord<unknown>;
    trackComputedRead(node);
    if (node._error) return true;
    if (!node._depSlots?.length) return false;
    return untracked(() => collectTrackedErrors(node, true).length > 0);
  },
  get isValid(): boolean {
    return !(this as unknown as ComputedRecord<unknown>).hasError;
  },
  get errors(): readonly Error[] {
    const node = this as unknown as ComputedRecord<unknown>;
    trackComputedRead(node);
    if (!node._depSlots?.length) {
      return node._error ? Object.freeze([node._error]) : EMPTY_ERROR_ARRAY;
    }
    return untracked(() => Object.freeze(collectTrackedErrors(node, false)));
  },
  get lastError(): Error | null {
    const node = this as unknown as ComputedRecord<unknown>;
    trackComputedRead(node);
    return node._error;
  },
  get isPending(): boolean {
    const node = this as unknown as ComputedRecord<unknown>;
    trackComputedRead(node);
    return (node.flags & FLAGS.ASYNC_MASK) === FLAGS.PENDING;
  },
  get isResolved(): boolean {
    const node = this as unknown as ComputedRecord<unknown>;
    trackComputedRead(node);
    return (node.flags & FLAGS.ASYNC_MASK) === FLAGS.RESOLVED;
  },
  subscribe<T>(this: ComputedRecord<T>, listener: SubscriberTarget<T>): () => void {
    return nodeSubscribe(this, listener);
  },
  subscriberCount(this: ComputedRecord<unknown>): number {
    return this._subscriberSlots?.size ?? 0;
  },
  invalidate(this: ComputedRecord<unknown>): void {
    if ((this.flags & FLAGS.DISPOSED) !== 0) return;
    this.flags |= FLAGS.FORCE_COMPUTE;
    markComputedDirty(this);
  },
  dispose(this: ComputedRecord<unknown>): void {
    disposeComputed(this);
  },
  addDependency(this: ComputedRecord<unknown>, dependency: ReactiveRecord): void {
    if ((this.flags & FLAGS.DISPOSED) !== 0) return;
    trackDependency(this, dependency, this);
  },
  execute(this: ComputedRecord<unknown>): void {
    markComputedDirty(this);
  },
};

function createComputedRecord<T>(
  computation: () => T | Promise<T>,
  options?: ComputedOptions<T>
): ComputedRecord<T> {
  const node = Object.create(computedPrototype) as ComputedRecord<T>;
  node.flags = FLAGS.DIRTY | FLAGS.IDLE;
  (node as { id: DependencyId }).id = generateId();
  node.version = 0;
  node._lastSeenEpoch = UNINITIALIZED_EPOCH;
  node._error = null;
  node._subscriberSlots = null;
  node._depSlots = null;
  node._trackEpoch = 0;
  node._trackCount = 0;
  node._sessionId = 0;
  (node as { [BRAND]: number })[BRAND] = BrandFlags.Atom | BrandFlags.Computed;

  node._value = undefined as T;
  node._isEqual = options?.equal ?? Object.is;
  node._computationCallback = computation;
  node._defaultValue = options && 'defaultValue' in options ? (options.defaultValue as T) : UNSET;
  node._onErrorCallback = options?.onError ?? null;

  if (IS_DEV) debug.attachDebugInfo(node, 'computed', node.id, options?.name);

  if (options?.lazy === false) {
    recomputeComputed(node);
  }

  return node;
}

/**
 * Creates a reactive computation derived from other atoms or computed nodes.
 */
export function computed<T>(
  computationCallback: () => Promise<T>,
  options: ComputedOptions<T> & { defaultValue: T }
): ComputedAtom<T>;
export function computed<T>(
  computationCallback: () => Promise<T>,
  options?: ComputedOptions<T>
): ComputedAtom<T>;
export function computed<T>(
  computationCallback: () => T,
  options?: ComputedOptions<T>
): ComputedAtom<T>;
export function computed<T>(
  computationCallback: () => T | Promise<T>,
  options?: ComputedOptions<T>
): ComputedAtom<T> {
  if (typeof computationCallback !== 'function') {
    throw new ComputedError(ERROR_MESSAGES.COMPUTED_MUST_BE_FUNCTION);
  }
  return createComputedRecord(computationCallback, options);
}

/**
 * Combines multiple object-based atoms into a single computed atom with a flattened type.
 */
export function mergeAtoms<T extends Dependency<unknown>[]>(
  ...atoms: T
): ComputedAtom<MergedDependencyValue<T>> {
  return computed(() =>
    mergeValues<Dependency<unknown>, MergedDependencyValue<T>>(atoms, (d) => d.value)
  );
}

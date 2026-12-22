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

import { isPromise } from '@but212/atom-effect-utils';
import { isSessionStale, nodeNotifySubscribers, nodeSubscribe, trackingContext } from '@/base';
import {
  AsyncState,
  BRAND,
  BrandFlags,
  ERROR_CODES,
  ERROR_MESSAGES,
  FLAGS,
  IS_DEV,
  UNINITIALIZED_EPOCH,
  UNSET,
} from '@/constants';
import { debug } from '@/debug';
import { ComputedError, invokeErrorHandler, isSystemError, wrapError } from '@/errors';
import { generateId, nextSmi } from '@/runtime';
import { scheduler } from '@/scheduler';
import { SlotBuffer } from '@/slot-buffer';
import { isDepsDirty, runTracked, trackDependency, truncateDepsFrom } from '@/tracker';
import type {
  AsyncStateType,
  ComputedAtom,
  ComputedOptions,
  DependencyId,
  DependencyLink,
  ReactiveRecord,
  SubscribableNode,
  Subscriber,
  SubscriberTarget,
  TrackerNode,
} from '@/types';

const STATE_MASKS = {
  CYCLIC_OR_RECOMPUTING_MASK: FLAGS.RECOMPUTING | FLAGS.CHECKING_DIRTY,
  LIFECYCLE_MASK: FLAGS.ASYNC_MASK | FLAGS.DIRTY,
  STABLE_MASK:
    FLAGS.ASYNC_MASK |
    FLAGS.DIRTY |
    FLAGS.FORCE_COMPUTE |
    FLAGS.DISPOSED |
    FLAGS.RECOMPUTING |
    FLAGS.CHECKING_DIRTY,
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

  _value: T;
  _isEqual: (a: T, b: T) => boolean;
  _computationCallback: (() => T | Promise<T>) | null;
  _pendingValue: T | typeof UNSET;
  _errorFallback: T | typeof UNSET;
  _onErrorCallback: ((error: Error) => void) | null;
}

function getFallbackOrError<T>(fallback: T | typeof UNSET, error: Error): T {
  if (fallback !== UNSET) {
    return fallback;
  }
  throw error;
}

function isCycleError(error: unknown): error is ComputedError {
  return error instanceof ComputedError && error.code === ERROR_CODES.CIRCULAR_DEPENDENCY;
}

function getRejectedFallbackOrError<T>(node: ComputedRecord<T>): T {
  const error = node._error as Error;
  if ((node.flags & FLAGS.CYCLE_POLICY_FALLBACK) === 0 && isCycleError(error)) {
    throw error;
  }
  return getFallbackOrError(node._errorFallback, error);
}

function checkComputedValueState<T>(node: ComputedRecord<T>): T {
  if ((node.flags & FLAGS.DISPOSED) !== 0) {
    return node._value;
  }

  const flags = node.flags;
  if ((flags & FLAGS.ASYNC_MASK) === FLAGS.REJECTED && (flags & FLAGS.DIRTY) === 0) {
    return getRejectedFallbackOrError(node);
  }

  if ((flags & STATE_MASKS.CYCLIC_OR_RECOMPUTING_MASK) !== 0) {
    throw new ComputedError(ERROR_MESSAGES.COMPUTED_CIRCULAR_DEPENDENCY, {
      code: ERROR_CODES.CIRCULAR_DEPENDENCY,
    });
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
  if ((nextFlags & FLAGS.DISPOSED) !== 0) return node._value;
  const asyncState = nextFlags & FLAGS.ASYNC_MASK;
  if (asyncState === FLAGS.RESOLVED) return node._value;

  if (asyncState === FLAGS.REJECTED) {
    return getRejectedFallbackOrError(node);
  }

  return getFallbackOrError(
    node._pendingValue,
    new ComputedError(ERROR_MESSAGES.COMPUTED_ASYNC_PENDING_NO_DEFAULT)
  );
}

function recordComputedRollback<T>(node: ComputedRecord<T>): void {
  if (scheduler.hasRollback(node)) return;
  const flags = node.flags;
  const prevDirty = flags & FLAGS.DIRTY;
  const prevForce = flags & FLAGS.FORCE_COMPUTE;
  const prevValue = node._value;
  const prevError = node._error;
  const prevAsyncState = flags & FLAGS.ASYNC_MASK;
  const prevSessionId = node._sessionId;
  const slots = node._depSlots;
  let prevDeps: Array<{ node: ReactiveRecord; version: number }> | null = null;
  if (slots && slots.length > 0) {
    prevDeps = [];
    for (let i = 0; i < slots.length; i++) {
      const link = slots.at(i);
      if (link) prevDeps.push({ node: link.node, version: link.version });
    }
  }
  scheduler.recordRollback(
    node,
    () => {
      if ((node.flags & FLAGS.DISPOSED) !== 0) return;
      const sessionChanged = node._sessionId !== prevSessionId;
      if (sessionChanged) {
        node._sessionId++;
      }
      node._value = prevValue;
      node._error = prevError;
      // Keep version monotonic so unrolled-back effects created inside the batch cannot hit version ABA.
      node.version = nextSmi(node.version);
      node.flags =
        (node.flags & ~(FLAGS.ASYNC_MASK | FLAGS.DIRTY | FLAGS.FORCE_COMPUTE)) |
        prevAsyncState |
        prevDirty |
        prevForce;
      if (sessionChanged && prevAsyncState === FLAGS.PENDING) {
        node.flags |= FLAGS.DIRTY;
        const rollbackSessionId = node._sessionId;
        scheduler.schedulePostRollback(() => {
          if (
            (node.flags & FLAGS.DISPOSED) === 0 &&
            (node.flags & FLAGS.DIRTY) !== 0 &&
            node._sessionId === rollbackSessionId
          ) {
            nodeNotifySubscribers(node, undefined, undefined);
          }
        });
      }
      const currentSlots = node._depSlots;
      if (!prevDeps) {
        if (currentSlots && currentSlots.length > 0) {
          truncateDepsFrom(node, 0);
          node.flags |= FLAGS.DIRTY;
        }
        return;
      }
      let depsMatch = currentSlots !== null && currentSlots.length === prevDeps.length;
      if (depsMatch && currentSlots) {
        for (let i = 0; i < prevDeps.length; i++) {
          const link = currentSlots.at(i);
          const prev = prevDeps[i];
          if (!link || !prev || link.node !== prev.node) {
            depsMatch = false;
            break;
          }
          link.version = prev.version;
        }
      }
      if (!depsMatch) {
        let skippedDisposed = false;
        truncateDepsFrom(node, 0);
        node._trackEpoch = 0;
        node._trackCount = 0;
        node.flags |= FLAGS.DIRTY;
        for (let i = 0; i < prevDeps.length; i++) {
          const prev = prevDeps[i];
          if (!prev) continue;
          if ((prev.node.flags & FLAGS.DISPOSED) !== 0) {
            skippedDisposed = true;
            continue;
          }
          const unsubscribe = prev.node.subscribe(node);
          node._depSlots ??= new SlotBuffer<DependencyLink>();
          node._depSlots.push({
            node: prev.node,
            version: prev.version,
            unsubscribeCallback: unsubscribe,
          });
        }
        if (!skippedDisposed) {
          node.flags = (node.flags & ~FLAGS.DIRTY) | prevDirty;
        }
      }
    },
    true,
    node.version,
    (preVersions) => {
      if ((node.flags & FLAGS.DISPOSED) !== 0) return;
      const slotsAfter = node._depSlots;
      if (!slotsAfter) return;
      for (let i = 0; i < slotsAfter.length; i++) {
        const link = slotsAfter.at(i);
        if (!link) continue;
        const preVersion = preVersions.get(link.node);
        if (preVersion !== undefined && link.version === preVersion) {
          link.version = link.node.version;
        }
      }
    }
  );
}

function recomputeComputed<T>(node: ComputedRecord<T>): void {
  const computationCallback = node._computationCallback;
  if (!computationCallback) return;

  if (scheduler.isBatching) {
    recordComputedRollback(node);
  }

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
  if ((node.flags & FLAGS.DISPOSED) !== 0) return;

  const flushSessionId = ++node._sessionId;
  node._error = null;
  node.flags = (node.flags & ~(STATE_MASKS.LIFECYCLE_MASK | FLAGS.RECOMPUTING)) | FLAGS.PENDING;
  nodeNotifySubscribers(node, undefined, undefined);

  const deferIfStale = (): boolean => {
    if ((node.flags & FLAGS.DIRTY) !== 0 || isDepsDirty(node, true)) {
      markComputedDirty(node, true);
      return true;
    }
    return false;
  };

  promise.then(
    (result) => {
      if (isSessionStale(node, flushSessionId) || deferIfStale()) return;

      const prevValue = node._value;
      finalizeComputedResolution(node, result);
      nodeNotifySubscribers(node, result, prevValue);
    },
    (error) => {
      if (isSessionStale(node, flushSessionId) || deferIfStale()) return;
      handleComputedError(node, error, ERROR_MESSAGES.COMPUTED_ASYNC_COMPUTATION_FAILED);
    }
  );
}

function handleComputedError<T>(node: ComputedRecord<T>, error: unknown, message: string): void {
  if ((node.flags & FLAGS.DISPOSED) !== 0) return;

  node.flags = (node.flags & ~(STATE_MASKS.LIFECYCLE_MASK | FLAGS.RECOMPUTING)) | FLAGS.REJECTED;

  const wrappedError = isCycleError(error) ? error : wrapError(error, ComputedError, message);
  node.version = nextSmi(node.version);
  node._error = wrappedError;

  invokeErrorHandler(node._onErrorCallback as ((error: unknown) => void) | null, wrappedError);
  nodeNotifySubscribers(node, undefined, undefined);
}

function finalizeComputedResolution<T>(node: ComputedRecord<T>, value: T): void {
  const flags = node.flags;
  if ((flags & FLAGS.DISPOSED) !== 0) return;

  const asyncState = flags & FLAGS.ASYNC_MASK;
  if (asyncState !== FLAGS.RESOLVED || !node._isEqual(node._value, value)) {
    node.version = nextSmi(node.version);
  }

  node._value = value;
  node._error = null;
  node.flags = (flags & ~(STATE_MASKS.LIFECYCLE_MASK | FLAGS.RECOMPUTING)) | FLAGS.RESOLVED;
}

function markComputedDirty<T>(node: ComputedRecord<T>, force = false): void {
  const flags = node.flags;
  if ((flags & FLAGS.DISPOSED) !== 0) return;

  if ((flags & (FLAGS.RECOMPUTING | FLAGS.DIRTY)) !== 0) {
    if (force && (flags & FLAGS.FORCE_COMPUTE) === 0) {
      if (scheduler.isBatching) recordComputedRollback(node);
      node.flags = flags | FLAGS.FORCE_COMPUTE;
    }
    return;
  }

  if (!force && !(flags & FLAGS.FORCE_COMPUTE) && !isDepsDirty(node, false)) {
    return;
  }

  if (scheduler.isBatching) {
    recordComputedRollback(node);
  }

  node.flags = flags | FLAGS.DIRTY | (force ? FLAGS.FORCE_COMPUTE : 0);
  if (IS_DEV) debug.trackUpdate(node.id);
  nodeNotifySubscribers(node, undefined, undefined);
}

function trackComputedRead(node: ComputedRecord<unknown>): void {
  const ctx = trackingContext.current;
  if (ctx && ctx !== node && (node.flags & FLAGS.DISPOSED) === 0) {
    ctx.addDependency(node);
  }
}

const computedPrototype = {
  isComputed: true,
  [BRAND]: BrandFlags.Atom | BrandFlags.Computed,

  get isDisposed(): boolean {
    return ((this as unknown as ComputedRecord<unknown>).flags & FLAGS.DISPOSED) !== 0;
  },
  get isDirty(): boolean {
    return ((this as unknown as ComputedRecord<unknown>).flags & FLAGS.DIRTY) !== 0;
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
  get lastError(): Error | null {
    const node = this as unknown as ComputedRecord<unknown>;
    trackComputedRead(node);
    return node._error;
  },
  subscribe<T>(this: ComputedRecord<T>, listener: SubscriberTarget<T>): () => void {
    return nodeSubscribe(this, listener);
  },
  subscriberCount(this: ComputedRecord<unknown>): number {
    return this._subscriberSlots?.size ?? 0;
  },
  invalidate(this: ComputedRecord<unknown>): void {
    if ((this.flags & FLAGS.DISPOSED) !== 0) return;
    markComputedDirty(this, true);
  },
  dispose(this: ComputedRecord<unknown>): void {
    if ((this.flags & FLAGS.DISPOSED) !== 0) return;

    truncateDepsFrom(this, 0);
    this._depSlots = null;
    this._subscriberSlots?.clear();
    this._subscriberSlots = null;

    this._computationCallback = null;
    this._isEqual = Object.is;
    this._value = undefined;
    this._pendingValue = UNSET;
    this._errorFallback = UNSET;
    this._onErrorCallback = null;

    this.flags = FLAGS.DISPOSED | FLAGS.DIRTY | FLAGS.IDLE;
    this._error = null;
  },
  addDependency(this: ComputedRecord<unknown>, dependency: ReactiveRecord): void {
    if ((this.flags & FLAGS.DISPOSED) !== 0) return;
    trackDependency(this, dependency, this);
  },
  execute(this: ComputedRecord<unknown>): void {
    markComputedDirty(this);
  },
};

/**
 * Creates a reactive computation derived from other atoms or computed nodes.
 */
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

  const node = Object.create(computedPrototype) as ComputedRecord<T>;
  node.flags =
    FLAGS.DIRTY |
    FLAGS.IDLE |
    (options?.cyclePolicy === 'fallback' ? FLAGS.CYCLE_POLICY_FALLBACK : 0);
  (node as { id: DependencyId }).id = generateId();
  node.version = 0;
  node._lastSeenEpoch = UNINITIALIZED_EPOCH;
  node._error = null;
  node._subscriberSlots = null;
  node._depSlots = null;
  node._trackEpoch = 0;
  node._trackCount = 0;
  node._sessionId = 0;

  node._value = undefined as T;
  node._isEqual = options?.equal ?? Object.is;
  node._computationCallback = computationCallback;
  node._pendingValue = options && 'pendingValue' in options ? (options.pendingValue as T) : UNSET;
  node._errorFallback =
    options && 'errorFallback' in options ? (options.errorFallback as T) : UNSET;
  node._onErrorCallback = options?.onError ?? null;

  if (IS_DEV) debug.attachDebugInfo(node, 'computed', options?.name);

  if (options?.lazy === false) {
    recomputeComputed(node);
  }

  return node;
}

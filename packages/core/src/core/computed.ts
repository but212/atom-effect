/**
 * @module ComputedNodes
 *
 * Responsibility:
 * Defines derived reactive nodes (`ComputedAtom`) that automatically update
 * based on upstream dependency changes. Manages both synchronous and
 * asynchronous reactive calculations.
 *
 * Design Intent:
 * Implements a pull-based, lazy evaluation strategy to minimize unnecessary
 * computations. Utilizes bitmask state transitions and version-aware resolution
 * to ensure high-performance propagation through the dependency graph.
 */

import type { SlotBuffer } from '@but212/atom-effect-utils';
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
  nodeNotifySubscribers,
  nodeSubscribe,
  runInTrackingContext,
  trackingContext,
  untracked,
} from '@/core/base';
import type {
  AsyncStateType,
  ComputedAtom,
  ComputedOptions,
  Dependency,
  MergedDependencyValue,
  SubscribableNode,
  Subscriber,
  SubscriberTarget,
} from '@/types';
import {
  ComputedError,
  debug,
  invokeErrorHandler,
  isSystemError,
  mergeAtomValues,
  nextSmi,
  wrapError,
} from '@/utils';
import { isPromise } from '@/utils/type-guards';
import { ReactiveTracker } from './tracker';

const STATE_MASKS = {
  CYCLIC_OR_RECOMPUTING_MASK: FLAGS.RECOMPUTING | FLAGS.CHECKING_DIRTY,
  LIFECYCLE_MASK: FLAGS.ASYNC_MASK | FLAGS.DIRTY,
} as const;

/**
 * Role: Implementation of a derived reactive value.
 *
 * Logic: Pull-based lazy evaluation
 * This node only re-computes its value when accessed (if dirty). It tracks
 * upstream dependencies dynamically during execution and supports both
 * synchronous and promise-based computations.
 *
 * @internal
 */
class ComputedAtomImpl<T>
  extends ReactiveTracker
  implements ComputedAtom<T>, Subscriber, SubscribableNode<T>
{
  // Logic: Engine-exposed state (Public fields for monomorphic performance)
  public version: number = 0;
  public _lastSeenEpoch: number = UNINITIALIZED_EPOCH;
  public _error: Error | null = null;

  public _subscriberSlots: SlotBuffer<SubscriberTarget<T>> | null = null;

  /** @internal */
  public readonly [BRAND] = BrandFlags.Atom | BrandFlags.Computed;

  // Logic: Strictly encapsulated state
  #asyncSession = 0;

  #value: T;
  #isEqual: (a: T, b: T) => boolean;
  #computationCallback: (() => T | Promise<T>) | null;
  #defaultValue: T | typeof UNSET;
  #onErrorCallback: ((error: Error) => void) | null;

  constructor(computation: () => T | Promise<T>, options?: ComputedOptions<T>) {
    super(FLAGS.DIRTY | FLAGS.IDLE);

    this.#value = undefined as T;

    this.#isEqual = options?.equal ?? Object.is;
    this.#computationCallback = computation;
    this.#defaultValue = options && 'defaultValue' in options ? (options.defaultValue as T) : UNSET;
    this.#onErrorCallback = options?.onError ?? null;

    if (IS_DEV) debug.attachDebugInfo(this, 'computed', this.id, options?.name);

    if (options?.lazy === false) {
      this.#recompute();
    }
  }

  get isComputed(): boolean {
    return true;
  }

  get isDirty(): boolean {
    return (this.flags & FLAGS.DIRTY) !== 0;
  }
  get isRejected(): boolean {
    trackingContext.current?.addDependency(this);
    return (this.flags & FLAGS.ASYNC_MASK) === FLAGS.REJECTED;
  }

  /**
   * Logic: Pull-based Synchronization
   * Accessing this property validates the entire upstream dependency sub-graph
   * and triggers evaluation if any node has transitioned.
   *
   * Caution: Circular Dependencies & Error Fallback
   * If a node is accessed during its own execution (RECOMPUTING) or is in a failed
   * error state (REJECTED due to sync/async computation failure), it returns
   * the `defaultValue` if provided, otherwise it throws a `ComputedError`.
   */
  get value(): T {
    trackingContext.current?.addDependency(this);

    if (this.#isStable()) return this.#value;

    return this.#checkValueState();
  }

  #checkValueState(): T {
    if (this.isDisposed) {
      throw new ComputedError(ERROR_MESSAGES.COMPUTED_DISPOSED);
    }

    const flags = this.flags;
    if ((flags & FLAGS.ASYNC_MASK) === FLAGS.REJECTED && (flags & FLAGS.DIRTY) === 0) {
      return this.#getFallbackOrError(this._error as Error);
    }

    if ((flags & STATE_MASKS.CYCLIC_OR_RECOMPUTING_MASK) !== 0) {
      throw new ComputedError(ERROR_MESSAGES.COMPUTED_CIRCULAR_DEPENDENCY);
    }

    this.flags = flags | FLAGS.CHECKING_DIRTY;
    try {
      const currentFlags = this.flags;
      const asyncState = currentFlags & FLAGS.ASYNC_MASK;
      if (
        (currentFlags & (FLAGS.FORCE_COMPUTE | FLAGS.DIRTY)) !== 0 ||
        asyncState === FLAGS.IDLE ||
        this.isDepsDirty(true) ||
        (asyncState === FLAGS.RESOLVED && (this._depSlots?.size ?? 0) === 0)
      ) {
        this.#recompute();
      } else {
        this.flags &= ~FLAGS.DIRTY;
      }
    } finally {
      this.flags &= ~FLAGS.CHECKING_DIRTY;
    }

    const nextFlags = this.flags;
    const asyncState = nextFlags & FLAGS.ASYNC_MASK;
    if (asyncState === FLAGS.RESOLVED) return this.#value;

    if (asyncState === FLAGS.REJECTED) {
      return this.#getFallbackOrError(this._error as Error);
    }

    return this.#getFallbackOrError(
      new ComputedError(ERROR_MESSAGES.COMPUTED_ASYNC_PENDING_NO_DEFAULT)
    );
  }

  #getFallbackOrError(error: Error): T {
    if (this.#defaultValue !== UNSET) {
      return this.#defaultValue;
    }
    throw error;
  }

  /**
   * Logic: Stability Optimization
   * A node is stable if it is RESOLVED and not marked as DIRTY or currently
   * undergoing re-computation.
   */
  #isStable(): boolean {
    const STABLE_MASK =
      FLAGS.ASYNC_MASK | FLAGS.DIRTY | FLAGS.FORCE_COMPUTE | FLAGS.DISPOSED | FLAGS.RECOMPUTING;
    return (this.flags & STABLE_MASK) === FLAGS.RESOLVED;
  }
  /**
   * Reads the current cached value without triggering reactive tracking.
   */
  peek(): T {
    return this.#value;
  }

  /**
   * Logic: Lifecycle Inspection
   * Registers a dependency and returns the current state of the async lifecycle.
   */
  get state(): AsyncStateType {
    trackingContext.current?.addDependency(this);
    const asyncState = this.flags & FLAGS.ASYNC_MASK;
    if (asyncState === FLAGS.RESOLVED) return AsyncState.RESOLVED;
    if (asyncState === FLAGS.PENDING) return AsyncState.PENDING;
    if (asyncState === FLAGS.REJECTED) return AsyncState.REJECTED;
    return AsyncState.IDLE;
  }

  /**
   * Logic: Silent Error Scan
   * Determines if any node in the upstream graph is in an error state.
   * Optimization: Performed untracked to avoid mass subscription to deep nodes.
   */
  get hasError(): boolean {
    trackingContext.current?.addDependency(this);

    if (this._error) return true;
    if (!this._hasComputedDeps) return false;

    return untracked(() => collectErrorsRecursive(this, true).length > 0);
  }

  get isValid(): boolean {
    return !this.hasError;
  }

  /**
   * Aggregates all errors from the dependency sub-graph into a frozen array.
   */
  get errors(): readonly Error[] {
    trackingContext.current?.addDependency(this);

    if (!this._hasComputedDeps) {
      return this._error ? Object.freeze([this._error]) : EMPTY_ERROR_ARRAY;
    }

    return untracked(() => Object.freeze(collectErrorsRecursive(this, false)));
  }

  get lastError(): Error | null {
    trackingContext.current?.addDependency(this);
    return this._error;
  }

  get isPending(): boolean {
    trackingContext.current?.addDependency(this);
    return (this.flags & FLAGS.ASYNC_MASK) === FLAGS.PENDING;
  }

  get isResolved(): boolean {
    trackingContext.current?.addDependency(this);
    return (this.flags & FLAGS.ASYNC_MASK) === FLAGS.RESOLVED;
  }

  subscribe(listener: SubscriberTarget<T>): () => void {
    return nodeSubscribe(this, listener);
  }

  subscriberCount(): number {
    return this._subscriberSlots?.size ?? 0;
  }

  /**
   * Manually flags the node for re-computation on the next access.
   */
  invalidate(): void {
    this.flags |= FLAGS.FORCE_COMPUTE;
    this.#markDirty();
  }

  #releaseComputationState(): void {
    this.#computationCallback = null;
    this.#isEqual = Object.is;
    this.#defaultValue = UNSET;
    this.#onErrorCallback = null;
  }

  /**
   * Logic: Resource Teardown
   * Disconnects from all dependencies and releases memory.
   */
  dispose(): void {
    const flags = this.flags;
    if ((flags & FLAGS.DISPOSED) !== 0) return;

    this.truncateDepsFrom(0);

    this._subscriberSlots?.clear();
    this.#releaseComputationState();
    this.flags = FLAGS.DISPOSED | FLAGS.DIRTY | FLAGS.IDLE;

    this._error = null;
  }

  /**
   * Logic: Dependency Integration
   * Captures a dependency during the tracking phase.
   * @internal
   */
  addDependency(dependency: Dependency): void {
    if ((this.flags & FLAGS.DISPOSED) !== 0) return;
    this.trackDependency(dependency, this);
  }

  /**
   * Logic: Tracked Execution Orchestrator
   * Manages the tracking lifecycle (epoch advance, commit, rollback) during
   * computation execution.
   */
  #recompute(): void {
    const computationCallback = this.#computationCallback;
    if (!computationCallback) return;

    this.flags = (this.flags & ~FLAGS.FORCE_COMPUTE) | FLAGS.RECOMPUTING;

    try {
      this.startTracking();

      let computedValue: T | Promise<T>;
      try {
        computedValue = runInTrackingContext(this, computationCallback);
      } catch (computationError) {
        if (isSystemError(computationError)) {
          throw computationError;
        }
        this.#handleError(computationError, ERROR_MESSAGES.COMPUTED_COMPUTATION_FAILED);
        return;
      }

      this.truncateDepsFrom(this._trackCount);

      if (isPromise(computedValue)) {
        this.#handleAsyncComputation(computedValue);
      } else {
        this.#finalizeResolution(computedValue);
      }
    } finally {
      this.flags &= ~FLAGS.RECOMPUTING;
    }
  }

  /**
   * Logic: Async Lifecycle Management
   * Orchestrates Promise resolution using unique session IDs (Drift Detection)
   * to discard results from computation cycles that are no longer valid.
   */
  #handleAsyncComputation(promise: Promise<T>): void {
    const flushSessionId = ++this.#asyncSession;
    this.flags = (this.flags & ~(STATE_MASKS.LIFECYCLE_MASK | FLAGS.RECOMPUTING)) | FLAGS.PENDING;
    nodeNotifySubscribers(this, undefined, undefined);

    promise.then(
      (result) => {
        if (this.#asyncSession !== flushSessionId || this.isDisposed) return;

        // Logic: Stale Result Suppression
        // If the node became dirty during the wait, defer resolution.
        if (this.isDirty || this.isDepsDirty(true)) return this.#markDirty();

        this.#finalizeResolution(result);
        nodeNotifySubscribers(this, result, undefined);
      },
      (error) => {
        if (this.#asyncSession !== flushSessionId || this.isDisposed) return;
        if (this.isDirty || this.isDepsDirty(true)) return this.#markDirty();
        this.#handleError(error, ERROR_MESSAGES.COMPUTED_ASYNC_COMPUTATION_FAILED);
      }
    );
  }

  #handleError(error: unknown, message: string): void {
    this.flags = (this.flags & ~(STATE_MASKS.LIFECYCLE_MASK | FLAGS.RECOMPUTING)) | FLAGS.REJECTED;

    // Logic: Reactive Error Boundary
    // The version bump signals downstream nodes that the failure state is a change,
    // even though no valid value was produced.
    const wrappedError = wrapError(error, ComputedError, message);
    this.version = nextSmi(this.version);
    this._error = wrappedError;

    invokeErrorHandler(this.#onErrorCallback as ((error: unknown) => void) | null, wrappedError);

    nodeNotifySubscribers(this, undefined, undefined);
  }

  /**
   * Logic: Version-Aware Resolution
   * Increments the node's version ONLY if the new value is structurally different
   * (via `_equal`). This prevents unnecessary downstream propagation cascades.
   */
  #finalizeResolution(value: T): void {
    const flags = this.flags;
    const asyncState = flags & FLAGS.ASYNC_MASK;
    if (asyncState !== FLAGS.RESOLVED || !this.#isEqual(this.#value, value)) {
      this.version = nextSmi(this.version);
    }

    this.#value = value;
    this._error = null;
    this.flags = (flags & ~(STATE_MASKS.LIFECYCLE_MASK | FLAGS.RECOMPUTING)) | FLAGS.RESOLVED;
  }

  /** @internal - Interface for the global scheduler. */
  execute(): void {
    this.#markDirty();
  }

  /**
   * Optimization: Notification Filtering
   * Marks the node as DIRTY and propagates notifications only if structural
   * changes are detected in dependencies.
   * @internal
   */
  #markDirty(): void {
    const flags = this.flags;

    if (
      (flags & (FLAGS.RECOMPUTING | FLAGS.DIRTY)) !== 0 ||
      (!(flags & FLAGS.FORCE_COMPUTE) && !this.isDepsDirty(false))
    ) {
      return;
    }

    this.flags = flags | FLAGS.DIRTY;
    if (IS_DEV) debug.trackUpdate(this.id, debug.getDebugName(this));
    nodeNotifySubscribers(this, undefined, undefined);
  }
}

/**
 * Logic: Error Collection (Graph Traversal)
 * Crawls the computed sub-graph to collect errors, tracking visited nodes
 * to handle diamonds.
 * @internal
 */
// biome-ignore lint/suspicious/noExplicitAny: ComputedAtomImpl<T> is invariant in T; any is needed for heterogeneous graph traversal
function collectErrorsRecursive(startNode: ComputedAtomImpl<any>, stopOnFirst: boolean) {
  const collected: Error[] = [];
  const seen = new Set<number>();

  // biome-ignore lint/suspicious/noExplicitAny: heterogeneous computed graph traversal
  const walk = (node: ComputedAtomImpl<any>): boolean => {
    if (seen.has(node.id)) return false;
    seen.add(node.id);

    if (node._error) {
      collected.push(node._error);
      if (stopOnFirst) return true;
    }

    if (node._hasComputedDeps) {
      const slots = node._depSlots;
      if (slots) {
        const slotsLength = slots.length;
        for (let i = 0; i < slotsLength; i++) {
          const dependency = slots.at(i)?.node;
          if (dependency instanceof ComputedAtomImpl && walk(dependency)) return true;
        }
      }
    }
    return false;
  };

  walk(startNode);
  return collected;
}

/**
 * Creates a reactive computation derived from other atoms or computed nodes.
 *
 * When to use:
 * - To define values that automatically update when their dependencies change.
 * - To optimize performance through caching of expensive calculations.
 * - To transform or aggregate raw state for UI presentation.
 *
 * @param computationCallback The computation function.
 * @param options Configuration for custom equality checks or error handlers.
 *
 * @example
 * ```typescript
 * import { atom, computed } from '@but212/atom-effect';
 *
 * const count = atom(1);
 * const doubled = computed(() => count.value * 2);
 *
 * console.log(doubled.value); // 2
 * count.value = 5;
 * console.log(doubled.value); // 10
 * ```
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
  return new ComputedAtomImpl(computationCallback, options);
}

/**
 * Combines multiple object-based atoms into a single computed atom with a flattened type.
 *
 * Logic: Snapshot Aggregation
 * Merges the value types of all input atoms into a single unified object.
 *
 * @param atoms A variadic list of atoms or computed nodes to merge.
 *
 * @example
 * ```typescript
 * import { atom, computed, mergeAtoms } from '@but212/atom-effect';
 *
 * const a = atom({ x: 1 });
 * const b = atom({ y: 2 });
 * const c = computed(() => ({ z: 3 }));
 *
 * const combined = mergeAtoms(a, b, c);
 * // combined.value is { x: number; y: number; z: number }
 * ```
 */
export function mergeAtoms<T extends Dependency<unknown>[]>(
  ...atoms: T
): ComputedAtom<MergedDependencyValue<T>> {
  return computed(() => mergeAtomValues(atoms));
}

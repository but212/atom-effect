/**
 * @module Types
 *
 * Responsibility:
 * Central entry point for all type definitions in the core reactive engine.
 * Consolidates all base, reactive, API, internal, error, debug, and scheduler types.
 */

import type { Merge } from '@but212/atom-effect-utils';
import type { AsyncState, BRAND } from '@/constants';
import type { SlotBuffer } from '@/utils/slot-buffer';

/**
 * A process-local numeric identifier for reactive nodes.
 * Monotonicity and lifetime uniqueness are limited by the 31-bit SMI mask used by node ids.
 */
export type DependencyId = number;

/**
 * Represents an object identifiable by a process-local DependencyId, typically used in debugging/diagnostics.
 * @internal
 */
export type IdentifiableNode = object & { id: DependencyId; readonly [BRAND]?: number };

/**
 * Interface for objects requiring explicit resource release.
 */
export interface Disposable {
  /**
   * Releases internal resources and detaches the node from the reactive graph.
   * After disposal, the object should be considered inactive.
   */
  dispose(): void;
}

/**
 * The union of all valid asynchronous lifecycle states.
 */
export type AsyncStateType = (typeof AsyncState)[keyof typeof AsyncState];

/**
 * Public reactive dependency contract observed by subscribers.
 */
export interface Dependency<T = unknown> {
  /**
   * Establishes a link between this dependency and a subscriber.
   * Returns a cleanup handle to sever the connection.
   */
  subscribe(listener: SubscriberTarget<T>): () => void;
  /** Retrieves the value without triggering dependency tracking. */
  peek(): T;
  /** The current value of the node. */
  readonly value: T;
}

/**
 * Internal reactive node record contract shared by engine modules.
 * @internal
 */
export interface ReactiveRecord<T = unknown> extends Dependency<T> {
  readonly [BRAND]?: number;
  readonly id: DependencyId;
  version: number;
  flags: number;
  _lastSeenEpoch: number;
  _error?: Error | null;
  readonly isComputed: boolean;
  readonly hasError: boolean;
}

/**
 * A read-only reactive container.
 */
export interface ReadonlyAtom<T = unknown> extends Dependency<T>, Disposable {
  /** True if the node has been permanently disposed. */
  readonly isDisposed: boolean;
  /** True if the most recent computation was rejected (async or sync). Always false for non-computed atoms. */
  readonly isRejected: boolean;
  /** Returns the count of active listeners for diagnostic purposes. */
  subscriberCount(): number;
}

/**
 * A reactive container supporting read and write operations.
 */
export interface WritableAtom<T = unknown> extends ReadonlyAtom<T> {
  /** Triggers a notification cycle to all dependent subscribers upon assignment. */
  value: T;
}

/**
 * Represents a value computed from other atoms or reactive nodes.
 */
export interface ComputedAtom<T = unknown> extends ReadonlyAtom<T> {
  /** The current status in the asynchronous lifecycle. */
  readonly state: AsyncStateType;
  /** Indicates if the most recent computation resulted in an error. */
  readonly hasError: boolean;
  /** The specific Error object if `hasError` is true. */
  readonly lastError: Error | null;

  /** True while an asynchronous formula is executing. */
  readonly isPending: boolean;
  /** True if the node has resolved to a valid value at least once. */
  readonly isResolved: boolean;
  /** True if the current value is safe to read (resolved and error-free). */
  readonly isValid: boolean;

  /** The complete list of errors caught during the last evaluation batch. */
  readonly errors: readonly Error[];

  /**
   * Manually marks the node as stale, forcing it to re-evaluate on next access
   * regardless of dependency status.
   */
  invalidate(): void;
}

/**
 * Common execution contract shared by reactive subscribers and scheduler jobs.
 */
export interface Executable {
  /** Invoked to perform the unit of work. */
  execute(): void;
}

/**
 * Represents a target that can react to dependency changes.
 */
export interface Subscriber extends Executable {
  /** @internal Identifies computed/derived nodes for synchronous dirty propagation. */
  readonly isComputed?: boolean;
  /** @internal Optional notification hook; falls back to `execute()` when omitted. */
  onNotify?(): void;
}

/**
 * Provides control and diagnostic information for a running side-effect.
 */
export interface EffectObject extends Disposable {
  /** @internal */
  readonly [BRAND]?: number;
  /** Forces an immediate execution of the effect logic. */
  run(): void;
  /** Indicates if the effect has been permanently stopped. */
  readonly isDisposed: boolean;
  /** Cumulative count of executions used to detect runaway loops. */
  readonly executionCount: number;
  /** True while the user-provided effect function is actively running. */
  readonly isExecuting: boolean;
}

/**
 * Represents a single directed edge in the graph (Subscriber -> Dependency).
 * @internal
 */
export interface DependencyLink {
  /** The dependency node being observed. */
  node: ReactiveRecord;
  /** The version of the node when the link was established. */
  version: number;
  /** The unsubscription cleanup function. */
  unsubscribeCallback: () => void;
}

/**
 * Minimal contract required by `nodeSubscribe` and `nodeNotifySubscribers`.
 * @internal
 */
export interface SubscribableNode<T = unknown> {
  flags: number;
  _subscriberSlots: SlotBuffer<SubscriberTarget<T>> | null;
}

/**
 * Minimal contract required by `isSessionStale`.
 * @internal
 */
export interface SessionNode {
  flags: number;
  _sessionId: number;
}

/**
 * Flat state contract for reactive consumers managed by `tracker.ts` functions.
 * @internal
 */
export interface TrackerNode extends DependencySubscriber {
  _depSlots: SlotBuffer<DependencyLink> | null;
  _trackEpoch: number;
  _trackCount: number;
}

/**
 * A node capable of recording reactive dependencies.
 * @internal
 */
export interface DependencySubscriber {
  /** Whether this subscriber pulls synchronously (computed) rather than pushing asynchronously (effect). */
  readonly isComputed?: boolean;
  /** Records a dependency in the current computation's tracking buffer. */
  addDependency(dependency: ReactiveRecord): void;
}

/**
 * Supports both functional callbacks for external listeners and structured
 * `Subscriber` nodes for internal propagation.
 * @internal
 */
export type SubscriberTarget<T> = ((newValue?: T, oldValue?: T) => void) | Subscriber;

/**
 * Represents a reactive node or object that can be scheduled for execution.
 * @internal
 */
export interface SchedulerJobObject extends Executable {
  /** Tracks the scheduler epoch in which this job was last added. */
  _nextEpoch?: number | undefined;
  /**
   * Called when the scheduler discards this job for good (overflow with no retry left),
   * so the owner can release any "already queued" state it keeps.
   */
  _onDrop?(): void;
}

/**
 * Represents a raw callback function that can be scheduled for execution.
 * @internal
 */
export interface SchedulerJobFunction {
  /** The core function logic to be executed. */
  (): void;
  /** Tracks the scheduler epoch to prevent duplicate scheduling. */
  _nextEpoch?: number | undefined;
}

/**
 * Unified type for any unit of work managed by the scheduler.
 * @internal
 */
export type SchedulerJob = SchedulerJobFunction | SchedulerJobObject;

/**
 * A high-performance structure for batching scheduler jobs.
 * @internal
 */
export interface JobBuffer {
  /** Fixed-capacity array of jobs. */
  items: (SchedulerJob | undefined)[];
  /** Current number of active jobs in the buffer. */
  size: number;
}

/**
 * Configuration for initializing a state source (Atom).
 */
export interface AtomOptions<T = unknown> {
  name?: string;
  sync?: boolean;
  equal?: (a: T, b: T) => boolean;
}

/**
 * Configuration for derived reactive values (Computed).
 */
export interface ComputedOptions<T = unknown> {
  name?: string;
  equal?: (a: T, b: T) => boolean;
  defaultValue?: T;
  lazy?: boolean;
  onError?: (error: Error) => void;
}

/**
 * A callback function to perform cleanup before the next effect run or upon disposal.
 */
export type EffectCleanup = () => void;

/**
 * The execution logic for a reactive side-effect.
 */
export type EffectFunction<T = void> = () => (T | EffectCleanup) | Promise<T | EffectCleanup>;

/**
 * Configuration for controlling reactive side-effects.
 */
export interface EffectOptions {
  name?: string;
  sync?: boolean;
  maxExecutionsPerSecond?: number;
  maxExecutionsPerFlush?: number;
  onError?: (error: unknown) => void;
}

/**
 * Extracts the underlying value type from a Dependency container.
 * @internal
 */
export type UnboxDependency<D> = D extends Dependency<infer V> ? V : never;

/**
 * Aggregates and merges the value types from an array of dependencies into a single object type.
 */
export type MergedDependencyValue<T extends readonly unknown[]> = Merge<UnboxDependency<T[number]>>;

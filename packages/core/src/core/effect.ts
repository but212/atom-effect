/**
 * @module Effects
 *
 * Responsibility:
 * Orchestrates reactive side-effects that synchronize internal state changes
 * with external systems (DOM, APIs, logging). Manages execution budgets and
 * automated resource cleanup.
 *
 * Design Intent:
 * Effects serve as terminal nodes in the reactive graph. They utilize an
 * automated tracking phase to capture dependencies and provide a structured
 * teardown mechanism for side-effects.
 */

import { Result } from '@but212/atom-effect-utils';
import {
  BRAND,
  BrandFlags,
  DEBUG_CONFIG,
  ERROR_CODES,
  ERROR_MESSAGES,
  FLAGS,
  IS_DEV,
  SCHEDULER_CONFIG,
  UNINITIALIZED_EPOCH,
} from '@/constants';
import { trackingContext } from '@/core/base';
import type { Dependency, EffectFunction, EffectObject, EffectOptions, Subscriber } from '@/types';
import { debug, EffectError, invokeErrorHandler, SchedulerError, wrapError } from '@/utils';
import { isPromise } from '@/utils/type-guards';
import { runInFlushScope, scheduler } from './scheduler';
import { ReactiveTracker } from './tracker';

const RESULT_OK: Result<void, Error> = Result.ok(undefined);

class EffectImpl extends ReactiveTracker implements EffectObject, Subscriber {
  /** @internal */
  readonly [BRAND] = BrandFlags.Effect;

  // Logic: Concurrency Control
  // Session IDs ensure that cleanup handles from asynchronous operations are
  // discarded if a new tracking cycle starts before the Promise resolves.
  #trackSessionId = 0;
  #cleanupCallback: (() => void) | null = null;

  #effectCallback: EffectFunction | null;
  #onErrorCallback: ((error: unknown) => void) | null;
  #notifyCallback: () => void;

  #maxExecutionsPerFlushLimit: number;
  #maxExecutionsPerSecondLimit: number;
  #flushIterationCount = 0;
  #lastFlushEpoch = UNINITIALIZED_EPOCH;
  #windowExecutionCount = 0;
  #windowStartTimestampMs = 0;
  #totalExecutionCount = 0;

  constructor(effectCallback: EffectFunction, options?: EffectOptions) {
    super();
    this.#effectCallback = effectCallback;
    this.#onErrorCallback = options?.onError ?? null;

    this.#maxExecutionsPerSecondLimit =
      options?.maxExecutionsPerSecond ?? SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_SECOND;
    this.#maxExecutionsPerFlushLimit =
      options?.maxExecutionsPerFlush ?? SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_EFFECT;

    this.#notifyCallback =
      (options?.sync ?? false)
        ? () => {
            const executionResult = runInFlushScope(() => this.execute());
            if (
              !executionResult.ok &&
              !(
                executionResult.error instanceof SchedulerError &&
                executionResult.error.code === ERROR_CODES.AGGREGATE_EXECUTION_LIMIT
              )
            ) {
              console.error(executionResult.error);
            }
          }
        : () => scheduler.schedule(this);

    if (IS_DEV) debug.attachDebugInfo(this, 'effect', this.id, options?.name);
  }

  /** Triggers the effect execution immediately. */
  run(): void {
    if (this.isDisposed) {
      throw new EffectError(ERROR_MESSAGES.EFFECT_DISPOSED);
    }
    runInFlushScope(() => Result.unwrap(this.execute(true)));
  }

  /**
   * Logic: Final Resource Release
   * Releases all dependencies and executes the current cleanup handle.
   */
  dispose(): void {
    if (this.isDisposed) return;
    this.flags |= FLAGS.DISPOSED;

    this.#execCleanup();
    this.truncateDepsFrom(0);
    if (!this.isExecuting) this.#releaseCallbacks();
  }

  /** Total executions since initialization. */
  get executionCount(): number {
    return this.#totalExecutionCount;
  }

  /** Returns true if the effect is currently executing its function. */
  get isExecuting(): boolean {
    return (this.flags & FLAGS.EFFECT_EXECUTING) !== 0;
  }

  /**
   * Logic: Execution Lifecycle Orchestration
   * Synchronizes the effect state with its captured dependencies.
   */
  execute(force = false): Result<void, Error> {
    const flags = this.flags;
    const effectCallback = this.#effectCallback;
    if ((flags & (FLAGS.DISPOSED | FLAGS.EFFECT_EXECUTING)) !== 0 || !effectCallback) {
      return RESULT_OK;
    }

    if (!(force || (this._depSlots?.size ?? 0) === 0 || this.isDepsDirty(true))) {
      return RESULT_OK;
    }

    const budgetValidationResult = this.#validateBudget();
    if (!budgetValidationResult.ok) return budgetValidationResult;
    if (IS_DEV) debug.trackUpdate(this.id, debug.getDebugName(this));

    this.flags |= FLAGS.EFFECT_EXECUTING;
    this.#execCleanup();
    const sessionId = ++this.#trackSessionId;

    this.startTracking();

    try {
      let executionResult: ReturnType<EffectFunction>;
      const prevSubscriber = trackingContext.current;
      if (prevSubscriber !== this) trackingContext.current = this;
      try {
        executionResult = effectCallback();
      } finally {
        if (prevSubscriber !== this) trackingContext.current = prevSubscriber;
      }
      this.truncateDepsFrom(this._trackCount);
      this.#handleResult(executionResult, sessionId);
    } catch (executionError) {
      this.#handleExecutionError(executionError);
    } finally {
      this.flags &= ~FLAGS.EFFECT_EXECUTING;
      if (this.isDisposed) this.#releaseCallbacks();
    }

    return RESULT_OK;
  }

  /** Registers a dependency during the tracking session. */
  addDependency(dependency: Dependency): void {
    if (!this.isExecuting || this.isDisposed) return;
    this.trackDependency(dependency, this.#notifyCallback);
  }

  /**
   * Logic: Resolution Handling
   * Synchronously assigns the cleanup handle or delegates to the async handler.
   */
  #handleResult(executionResult: ReturnType<EffectFunction>, sessionId: number): void {
    if (typeof executionResult === 'function') {
      this.#cleanupCallback = executionResult;
      if (this.isDisposed) this.#execCleanup();
    } else if (isPromise(executionResult)) {
      this.#handleAsyncResult(executionResult, sessionId);
    }
  }

  /**
   * Logic: Async Cleanup Tracking
   * Orchestrates cleanup handles returned from Promises. Uses session IDs
   * to discard stale handles from invalidated tracking cycles.
   */
  #handleAsyncResult(
    // biome-ignore lint/suspicious/noConfusingVoidType: matches public EffectFunction return type
    promise: Promise<void | (() => void)>,
    sessionId: number
  ): void {
    promise.then(
      (cleanupCallback) => {
        const isStale = this.#trackSessionId !== sessionId || this.isDisposed;
        if (typeof cleanupCallback !== 'function') return;

        if (isStale) {
          // Logic: Stale or Disposed Teardown
          // If the handle arrived after a new session started, it is invoked
          // immediately and discarded to prevent memory leaks.
          try {
            cleanupCallback();
          } catch (e) {
            this.#handleExecutionError(e, ERROR_MESSAGES.EFFECT_CLEANUP_FAILED);
          }
          return;
        }

        this.#cleanupCallback = cleanupCallback;
      },
      (executionError) => {
        if (this.#trackSessionId === sessionId && !this.isDisposed) {
          this.#handleExecutionError(executionError);
        }
      }
    );
  }

  #execCleanup(): void {
    const cleanupCallback = this.#cleanupCallback;
    if (!cleanupCallback) return;

    this.#cleanupCallback = null;

    try {
      cleanupCallback();
    } catch (cleanupError) {
      this.#handleExecutionError(cleanupError, ERROR_MESSAGES.EFFECT_CLEANUP_FAILED);
    }
  }

  #releaseCallbacks(): void {
    this.#effectCallback = null;
    this.#onErrorCallback = null;
  }

  #validateBudget(): Result<void, Error> {
    const epoch = scheduler.sessionEpoch;
    if (this.#lastFlushEpoch !== epoch) {
      this.#lastFlushEpoch = epoch;
      this.#flushIterationCount = 0;
    }

    if (++this.#flushIterationCount > this.#maxExecutionsPerFlushLimit) {
      const error = new EffectError(
        `Infinite loop detected (per-effect): executed ${this.#flushIterationCount} times in current flush.`
      );
      this.dispose();
      return Result.err(error);
    }

    // Constraint: Global safeguard against aggregate scheduler instability.
    const globalExecutionCountResult = scheduler.incrementFlushExecutionCount(this);
    if (!globalExecutionCountResult.ok) {
      return globalExecutionCountResult;
    }

    this.#totalExecutionCount++;

    if (IS_DEV) {
      const executionsPerSecondLimit = this.#maxExecutionsPerSecondLimit;
      if (Number.isFinite(executionsPerSecondLimit)) {
        const currentTimestampMs = Date.now();
        if (
          currentTimestampMs - this.#windowStartTimestampMs >=
          DEBUG_CONFIG.EFFECT_FREQUENCY_WINDOW
        ) {
          this.#windowStartTimestampMs = currentTimestampMs;
          this.#windowExecutionCount = 1;
        } else if (++this.#windowExecutionCount > executionsPerSecondLimit) {
          const error = new EffectError(ERROR_MESSAGES.EFFECT_FREQUENCY_LIMIT_EXCEEDED);
          this.dispose();
          this.#handleExecutionError(error);
          return Result.err(error);
        }
      }
    }

    return Result.ok(undefined);
  }

  #handleExecutionError(
    executionError: unknown,
    message: string = ERROR_MESSAGES.EFFECT_EXECUTION_FAILED
  ): void {
    const wrappedError = wrapError(executionError, EffectError, message);
    console.error(wrappedError);
    invokeErrorHandler(this.#onErrorCallback, wrappedError);
  }
}

/**
 * Creates a reactive side-effect that synchronizes state with external systems.
 *
 * When to use:
 * - To update the DOM or integrate with third-party libraries.
 * - To perform logging, monitoring, or diagnostic tasks.
 * - To manage timers, network requests, or global subscriptions.
 *
 * @param effectCallback The function to execute. Can return a synchronous or asynchronous cleanup handle.
 * @param options Configuration for execution limits, custom error handlers, and sync delivery.
 * @returns An `EffectObject` used to manually trigger or stop the effect.
 *
 * @throws {EffectError} If the provided `effectCallback` is not a function.
 *
 * @example
 * ```typescript
 * import { atom, effect } from '@but212/atom-effect';
 *
 * const count = atom(0);
 *
 * // Automatically logs whenever 'count' changes
 * const subscribe = effect(() => {
 *   console.log('Value:', count.value);
 *
 *   // Optional teardown called before the next run or on disposal
 *   return () => console.log('Cleaning up...');
 * });
 *
 * count.value++; // Logs: "Value: 1"
 * subscribe.dispose(); // Stops the effect
 * ```
 */
export function effect(effectCallback: EffectFunction, options?: EffectOptions): EffectObject {
  if (typeof effectCallback !== 'function') {
    throw new EffectError(ERROR_MESSAGES.EFFECT_MUST_BE_FUNCTION);
  }
  const effectInstance = new EffectImpl(effectCallback, options);
  runInFlushScope(() => Result.unwrap(effectInstance.execute()));
  return effectInstance;
}

/**
 * @module ReactiveScheduler
 *
 * Responsibility:
 * Orchestrates the execution of reactive jobs (Effects, Computeds) using
 * a prioritized queuing system. Manages batching cycles and ensures
 * glitch-free propagation through asynchronous microtasks.
 *
 * Design Intent:
 * Implements a double-buffering strategy to allow safe job queuing during
 * execution phases. Utilizes SMI-safe versioning and epoch tracking to minimize
 * V8 de-optimization in high-frequency hot paths.
 */

import { SchedulerError } from '@/errors';
import {
  ERROR_CODES,
  ERROR_MESSAGES,
  IS_DEV,
  LOG_PREFIX,
  SCHEDULER_CONFIG,
  SCHEDULER_STATE,
  UNINITIALIZED_EPOCH,
} from '@/internal/constants';
import { nextSmi } from '@/internal/primitives';
import { trackingContext } from '@/internal/tracking';
import type { JobBuffer, RollbackPhase, SchedulerJob } from '@/types';

const NO_RESTORE_ERROR = Symbol('no-restore-error');

interface RollbackFrame {
  atoms: Map<object, () => void>;
  derived: Map<object, () => void>;
  preVersions: Map<object, number>;
  syncs: Map<object, (preVersions: ReadonlyMap<object, number>) => void>;
}

function createRollbackFrame(): RollbackFrame {
  return { atoms: new Map(), derived: new Map(), preVersions: new Map(), syncs: new Map() };
}

function mergeBucketInto(
  source: Map<object, () => void>,
  targetBucket: Map<object, () => void>,
  parent: RollbackFrame,
  sourcePreVersions: Map<object, number>
): void {
  for (const [target, restore] of source) {
    if (!parent.atoms.has(target) && !parent.derived.has(target)) {
      targetBucket.set(target, restore);
      const preVersion = sourcePreVersions.get(target);
      if (preVersion !== undefined) parent.preVersions.set(target, preVersion);
    }
  }
}

/**
 * Role: Central orchestrator for the reactive task lifecycle.
 *
 * Logic: Double Buffering
 * Maintains 'active' and 'standby' queues to allow new jobs to be scheduled
 * safely while the current batch is being processed.
 */
class ReactiveScheduler {
  #epoch = 0;
  #state = SCHEDULER_STATE.IDLE;
  #batchDepth = 0;
  #maxFlushIterations: number = SCHEDULER_CONFIG.MAX_FLUSH_ITERATIONS;
  #isSessionActive = false;
  #sessionEpoch = 0;
  #sessionExecutionCount = 0;

  #activeJobBuffer: JobBuffer = { items: [], size: 0 };
  #standbyJobBuffer: JobBuffer = { items: [], size: 0 };

  #onOverflowCallback: ((droppedCount: number, droppedJobs: SchedulerJob[]) => void) | null = null;
  #overflowRetryUsed = false;
  #inSyncOverflow = false;
  /** Jobs discarded by the aggregate overflow of the current flush session; null until one occurs. */
  #aggregateOverflow: Set<SchedulerJob> | null = null;
  #processingJobs: (SchedulerJob | undefined)[] | null = null;
  #processingIndex = -1;
  #isDraining = false;
  #rollbackFrames: Array<RollbackFrame | null> = [];
  #postRollbackCallbacks: Array<() => void> = [];
  #jobBufferCheckpoints: number[] = [];

  // Standard Getters/Setters for SchedulerState compliance
  get epoch() {
    return this.#epoch;
  }
  get state() {
    return this.#state;
  }
  get maxFlushIterations() {
    return this.#maxFlushIterations;
  }
  get isBatching() {
    return this.#batchDepth > 0;
  }
  get isSessionActive() {
    return this.#isSessionActive;
  }
  get sessionEpoch() {
    return this.#sessionEpoch;
  }
  get queueSize() {
    return this.#activeJobBuffer.size;
  }
  get onOverflow() {
    return this.#onOverflowCallback;
  }
  set maxFlushIterations(iterationsLimit) {
    if (
      !Number.isInteger(iterationsLimit) ||
      iterationsLimit < SCHEDULER_CONFIG.MIN_FLUSH_ITERATIONS
    ) {
      throw new SchedulerError('Invalid limit.');
    }
    this.#maxFlushIterations = iterationsLimit;
  }
  set onOverflow(callback) {
    this.#onOverflowCallback = callback;
  }

  /**
   * Logic: Queue Exhaustion
   * Continues flushing until active queue is empty.
   *
   * Constraint: Loop Guard
   * Throws an error if the number of iterations exceeds the limit to prevent
   * infinite reactive loops.
   */
  #drainQueue(): void {
    let flushIterationCount = 0;
    const maxFlushIterationsLimit = this.#maxFlushIterations;

    this.#isDraining = true;
    try {
      while (this.#activeJobBuffer.size > 0) {
        if (++flushIterationCount > maxFlushIterationsLimit) {
          this.#isDraining = false;
          this.#handleFlushOverflow();
          return;
        }

        this.#processQueue();
        if (this.#aggregateOverflow !== null) return;
      }

      // Logic: Recovery Rearm
      // A clean drain re-enables the one-shot overflow recovery for future cycles.
      this.#overflowRetryUsed = false;
    } finally {
      this.#isDraining = false;
    }
  }

  /**
   * Logic: Job Execution
   * Executes all jobs in the active buffer. Swaps buffers at the start
   * to ensure new schedules during execution go into the standby queue.
   */
  #processQueue(): void {
    const activeJobBuffer = this.#activeJobBuffer;
    const activeJobs = activeJobBuffer.items;
    const activeJobsCount = activeJobBuffer.size;

    // Logic: Buffer Swap
    this.#activeJobBuffer = this.#standbyJobBuffer;
    this.#standbyJobBuffer = activeJobBuffer;
    this.#activeJobBuffer.size = 0;

    this.#epoch = nextSmi(this.#epoch);
    this.#processingJobs = activeJobs;

    for (let i = 0; i < activeJobsCount; i++) {
      this.#processingIndex = i;
      const job = activeJobs[i];
      if (job === undefined) continue;
      activeJobs[i] = undefined;

      try {
        if (typeof job === 'function') {
          job();
        } else {
          job.execute();
        }
      } catch (unknownError) {
        this.#logExecutionError(unknownError);
      }

      if (this.#aggregateOverflow !== null) break;
    }

    this.#processingJobs = null;
    this.#processingIndex = -1;
  }

  #logExecutionError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      new SchedulerError(`Error occurred during scheduler execution: ${message}`, {
        cause: error,
      })
    );
  }

  /**
   * Logic: Flush Arming
   * Guarantees exactly one pending flush microtask whenever the active buffer
   * is non-empty. schedule() cannot queue a flush while PROCESSING is set, so
   * jobs scheduled during a drain (including from the onOverflow callback)
   * are picked up by the re-arm in the microtask's finally block.
   */
  #armFlush(): void {
    if (
      (this.#state & SCHEDULER_STATE.PROCESSING) !== 0 ||
      this.#batchDepth > 0 ||
      this.#isDraining
    ) {
      return;
    }
    this.#state |= SCHEDULER_STATE.PROCESSING;
    queueMicrotask(() => {
      try {
        if (this.#activeJobBuffer.size === 0) return;
        this.flushQueues();
      } catch (microtaskError) {
        trackingContext.current = null;
        throw microtaskError;
      } finally {
        this.#state &= ~SCHEDULER_STATE.PROCESSING;
        // Re-arm if jobs were scheduled after the last drain decision
        // (e.g. during job execution or inside onOverflow).
        if (this.#activeJobBuffer.size > 0) this.#armFlush();
      }
    });
  }

  /**
   * Logic: Terminal Drop
   * Clears the per-epoch dedupe mark (the epoch does not advance without a
   * processed queue, so a stale mark would reject every future schedule) and
   * tells job owners the job will not run.
   */
  #dropJobs(jobs: Iterable<SchedulerJob>): void {
    for (const job of jobs) {
      job._nextEpoch = UNINITIALIZED_EPOCH;
      if (typeof job !== 'function') job._onDrop?.();
    }
  }

  #requeue(job: SchedulerJob): void {
    job._nextEpoch = UNINITIALIZED_EPOCH;
    this.schedule(job);
  }

  #notifyOverflow(dropped: readonly SchedulerJob[], error: SchedulerError): void {
    console.error(error);
    if (!this.#onOverflowCallback) return;
    try {
      this.#onOverflowCallback(dropped.length, dropped.slice());
    } catch {
      /* Suppress */
    }
  }

  /**
   * Logic: Overflow Settlement
   * Shared tail of every overflow: reports the error, empties both queues,
   * notifies `onOverflow`, then either retries the dropped jobs or discards them.
   *
   * One-shot Overflow Recovery:
   * Re-queue the dropped jobs exactly once so transient overload (e.g. a burst
   * that tripped a guard) still converges instead of leaving effects
   * permanently stale. If the loop persists, the next overflow is terminal
   * until a clean drain re-arms recovery.
   */
  #settleOverflow(dropped: readonly SchedulerJob[], error: SchedulerError): void {
    this.#activeJobBuffer.size = 0;
    this.#activeJobBuffer.items.length = 0;
    this.#standbyJobBuffer.size = 0;
    this.#standbyJobBuffer.items.length = 0;

    this.#notifyOverflow(dropped, error);

    if (!this.#overflowRetryUsed && dropped.length > 0) {
      this.#overflowRetryUsed = true;
      for (const job of dropped) this.#requeue(job);
      // PROCESSING is still set here, so armFlush() no-ops; the owning flush
      // microtask's finally re-arms once it clears PROCESSING.
      this.#armFlush();
    } else {
      this.#dropJobs(dropped);
    }
  }

  #handleFlushOverflow(): void {
    const dropped: SchedulerJob[] = [];
    const activeItems = this.#activeJobBuffer.items;
    for (let i = 0; i < this.#activeJobBuffer.size; i++) {
      const job = activeItems[i];
      if (job !== undefined) dropped.push(job);
    }

    this.#settleOverflow(
      dropped,
      new SchedulerError(
        ERROR_MESSAGES.SCHEDULER_FLUSH_OVERFLOW(this.#maxFlushIterations, dropped.length)
      )
    );
  }

  #handleAggregateExecutionOverflow(job: SchedulerJob): void {
    const handled = this.#aggregateOverflow;
    if (handled !== null) {
      if (handled.has(job)) return;
      handled.add(job);
      this.#dropJobs([job]);
      return;
    }

    const droppedJobs = new Set<SchedulerJob>([job]);
    this.#aggregateOverflow = droppedJobs;

    const processingJobs = this.#processingJobs;
    if (processingJobs) {
      for (let i = this.#processingIndex + 1; i < processingJobs.length; i++) {
        const pendingJob = processingJobs[i];
        if (pendingJob !== undefined) droppedJobs.add(pendingJob);
      }
    }
    this.#isDraining = false;

    const activeJobs = this.#activeJobBuffer.items;
    for (let i = 0; i < this.#activeJobBuffer.size; i++) {
      const pendingJob = activeJobs[i];
      if (pendingJob !== undefined) droppedJobs.add(pendingJob);
    }

    this.#settleOverflow(
      [...droppedJobs],
      new SchedulerError(
        `Aggregate scheduler execution exceeded ${SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_FLUSH} effects.`,
        { code: ERROR_CODES.AGGREGATE_EXECUTION_LIMIT }
      )
    );
  }

  /** @internal - Starts a new flush session. */
  startFlush(): boolean {
    if (this.#isSessionActive) {
      if (IS_DEV) console.warn('startFlush() called during flush - ignored');
      return false;
    }
    this.#isSessionActive = true;
    this.#sessionEpoch = nextSmi(this.#sessionEpoch);
    this.#sessionExecutionCount = 0;
    this.#aggregateOverflow = null;
    return true;
  }

  /** @internal - Ends the current flush session. */
  endFlush(): void {
    this.#isSessionActive = false;
    this.#aggregateOverflow = null;
  }

  /** @internal - Tracks the number of jobs executed in the current cycle. */
  incrementFlushExecutionCount(job?: SchedulerJob): void {
    if (!this.#isSessionActive) return;
    const count = ++this.#sessionExecutionCount;
    if (count <= SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_FLUSH) return;

    const error = new SchedulerError(`${LOG_PREFIX} Infinite loop detected: limit exceeded.`, {
      code: ERROR_CODES.AGGREGATE_EXECUTION_LIMIT,
    });
    if (job) this.#handleAggregateExecutionOverflow(job);
    throw error;
  }

  flushQueues(): void {
    const started = this.startFlush();
    try {
      this.#drainQueue();
    } finally {
      if (started) this.endFlush();
    }
  }

  /**
   * Logic: Job Scheduling
   * Adds a job to the active buffer and triggers an asynchronous
   * microtask flush if the system is currently idle.
   */
  schedule(schedulerJob: SchedulerJob): void {
    if (
      IS_DEV &&
      typeof schedulerJob !== 'function' &&
      (!schedulerJob || typeof schedulerJob.execute !== 'function')
    ) {
      throw new SchedulerError(ERROR_MESSAGES.SCHEDULER_CALLBACK_MUST_BE_FUNCTION);
    }

    if (schedulerJob._nextEpoch === this.#epoch) return;
    schedulerJob._nextEpoch = this.#epoch;

    const target = this.#activeJobBuffer;
    target.items[target.size++] = schedulerJob;

    this.#armFlush();
  }

  flushSync(): void {
    if (this.#activeJobBuffer.size === 0) return;

    this.#state |= SCHEDULER_STATE.FLUSHING_SYNC;
    try {
      this.flushQueues();
    } finally {
      this.#state &= ~SCHEDULER_STATE.FLUSHING_SYNC;
    }
  }

  /** @internal - Reports overflow from synchronous atom flush loops through the shared overflow hook. */
  reportSyncOverflow(job: SchedulerJob, error: SchedulerError): void {
    if (this.#inSyncOverflow || !this.#onOverflowCallback) {
      console.error(error);
      return;
    }
    this.#inSyncOverflow = true;
    try {
      this.#notifyOverflow([job], error);
    } finally {
      this.#inSyncOverflow = false;
    }
  }

  /** @internal - Returns true if a rollback action is already recorded for the current batch frame. */
  hasRollback(target: object): boolean {
    const idx = this.#rollbackFrames.length - 1;
    if (idx < 0) return false;
    const frame = this.#rollbackFrames[idx];
    return (
      frame !== null &&
      frame !== undefined &&
      (frame.atoms.has(target) || frame.derived.has(target))
    );
  }

  /** @internal - Records a rollback action for the current batch frame if not already recorded. */
  recordRollback(
    target: object,
    restore: () => void,
    phase: RollbackPhase = 'source',
    preVersion?: number,
    onPostRestore?: (preVersions: ReadonlyMap<object, number>) => void
  ): void {
    const idx = this.#rollbackFrames.length - 1;
    if (idx < 0) return;

    let frame = this.#rollbackFrames[idx];
    if (!frame) {
      frame = createRollbackFrame();
      this.#rollbackFrames[idx] = frame;
    }

    if (frame.atoms.has(target) || frame.derived.has(target)) return;

    const bucket = phase === 'derived' ? frame.derived : frame.atoms;
    bucket.set(target, restore);
    if (preVersion !== undefined) {
      frame.preVersions.set(target, preVersion);
    }
    if (onPostRestore) {
      frame.syncs.set(target, onPostRestore);
    }
  }

  /** @internal - Schedules a notification callback to run after batch rollback completes and job checkpoints truncate. */
  schedulePostRollback(callback: () => void): void {
    this.#postRollbackCallbacks.push(callback);
  }

  startBatch(): void {
    this.#batchDepth++;
    this.#rollbackFrames.push(null);
    this.#jobBufferCheckpoints.push(this.#activeJobBuffer.size);
  }

  endBatch(shouldRollback = false): void {
    if (this.#batchDepth === 0) {
      if (IS_DEV) console.warn(ERROR_MESSAGES.SCHEDULER_END_BATCH_WITHOUT_START);
      return;
    }

    const frame = this.#rollbackFrames.pop();
    const jobCheckpoint = this.#jobBufferCheckpoints.pop();
    let restoreError: unknown = NO_RESTORE_ERROR;

    const runRestores = (bucket: Map<object, () => void>): void => {
      const restores = Array.from(bucket.values());
      for (let i = restores.length - 1; i >= 0; i--) {
        try {
          restores[i]?.();
        } catch (err) {
          if (restoreError === NO_RESTORE_ERROR) {
            restoreError = err;
          }
        }
      }
    };

    try {
      if (frame) {
        if (shouldRollback) {
          // Restore value-bearing atoms before derived/computed dependency rebuilds.
          runRestores(frame.atoms);
          runRestores(frame.derived);
          if (frame.syncs.size > 0 && frame.preVersions.size > 0) {
            for (const sync of frame.syncs.values()) {
              try {
                sync(frame.preVersions);
              } catch (err) {
                if (restoreError === NO_RESTORE_ERROR) {
                  restoreError = err;
                }
              }
            }
          }
        } else if (this.#rollbackFrames.length > 0) {
          const parentIdx = this.#rollbackFrames.length - 1;
          let parent = this.#rollbackFrames[parentIdx];
          if (!parent) {
            parent = createRollbackFrame();
            this.#rollbackFrames[parentIdx] = parent;
          }
          mergeBucketInto(frame.atoms, parent.atoms, parent, frame.preVersions);
          mergeBucketInto(frame.derived, parent.derived, parent, frame.preVersions);
          for (const [target, sync] of frame.syncs) {
            if (!parent.syncs.has(target)) {
              parent.syncs.set(target, sync);
            }
          }
        }
      }
    } finally {
      if (
        shouldRollback &&
        jobCheckpoint !== undefined &&
        jobCheckpoint < this.#activeJobBuffer.size
      ) {
        const items = this.#activeJobBuffer.items;
        const dropped: SchedulerJob[] = [];
        for (let i = jobCheckpoint; i < this.#activeJobBuffer.size; i++) {
          const job = items[i];
          if (job !== undefined) {
            items[i] = undefined;
            dropped.push(job);
          }
        }
        this.#activeJobBuffer.size = jobCheckpoint;
        this.#dropJobs(dropped);
      }

      if (--this.#batchDepth === 0) {
        if (this.#postRollbackCallbacks.length > 0) {
          const callbacks = this.#postRollbackCallbacks;
          this.#postRollbackCallbacks = [];
          for (let i = 0; i < callbacks.length; i++) {
            try {
              callbacks[i]?.();
            } catch (err) {
              if (restoreError === NO_RESTORE_ERROR) {
                restoreError = err;
              }
            }
          }
        }

        if (shouldRollback) {
          if (this.#activeJobBuffer.size > 0) this.#armFlush();
        } else if ((this.#state & SCHEDULER_STATE.FLUSHING_SYNC) === 0) {
          this.flushSync();
        }
      }
    }

    if (restoreError !== NO_RESTORE_ERROR) throw restoreError;
  }
}

/** @internal */
export const scheduler = new ReactiveScheduler();

/**
 * Logic: Atomic Update Batching
 * Groups multiple state updates into a single atomic change cycle.
 *
 * When to use:
 * - When performing multiple related updates to different atoms.
 * - To prevent intermediate re-computations or redundant effect executions.
 *
 * @param fn The function containing multiple state updates.
 * @returns The value returned by the provided function.
 *
 * @example
 * ```typescript
 * import { batch, atom, effect } from '@but212/atom-effect';
 *
 * const firstName = atom('John');
 * const lastName = atom('Doe');
 *
 * effect(() => console.log(`Full name: ${firstName.value} ${lastName.value}`));
 *
 * // Without batch, the effect would run twice.
 * batch(() => {
 *   firstName.value = 'Jane';
 *   lastName.value = 'Smith';
 * }); // Effect runs once here.
 * ```
 */
export function batch<T>(callback: () => T): T {
  if (IS_DEV && typeof callback !== 'function') {
    throw new TypeError(ERROR_MESSAGES.BATCH_CALLBACK_MUST_BE_FUNCTION);
  }

  scheduler.startBatch();
  let failed = false;
  try {
    return callback();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (failed) {
      try {
        scheduler.endBatch(true);
      } catch (restoreError) {
        console.error(`${LOG_PREFIX} Rollback failed:`, restoreError);
      }
    } else {
      scheduler.endBatch(false);
    }
  }
}

/** @internal */
export function runInFlushScope<T>(callback: () => T): T {
  if (scheduler.isSessionActive) return callback();

  const started = scheduler.startFlush();
  try {
    return callback();
  } finally {
    if (started) scheduler.endFlush();
  }
}

/**
 * Returns true if the error represents a scheduler aggregate execution budget overflow.
 * @internal
 */
export function isSchedulerOverflowError(error: unknown): boolean {
  return error instanceof SchedulerError && error.code === ERROR_CODES.AGGREGATE_EXECUTION_LIMIT;
}

let sharedNextTickPromise: Promise<void> | null = null;

/**
 * Logic: Asynchronous Synchronization
 * Returns a promise that resolves after the next scheduler flush is completed.
 *
 * When to use:
 * - In tests to wait for effects to finish propagating before making assertions.
 * - When manual synchronization with the reactive cycle is required.
 *
 * @param nextTickCallback Optional callback to execute after the next tick.
 * @returns A promise that resolves when the flush is complete.
 */
export function aeNextTick(nextTickCallback?: () => void): Promise<void> {
  if (nextTickCallback) {
    return new Promise<void>((resolve, reject) => {
      scheduler.schedule({
        execute() {
          try {
            nextTickCallback();
            resolve();
          } catch (error) {
            reject(error);
          }
        },
        _onDrop() {
          reject(
            new SchedulerError(
              'Scheduled nextTick callback was dropped (overflow or batch rollback).'
            )
          );
        },
      });
    });
  }

  if (sharedNextTickPromise) return sharedNextTickPromise;

  sharedNextTickPromise = new Promise<void>((resolve) => {
    const settle = () => {
      sharedNextTickPromise = null;
      resolve();
    };
    scheduler.schedule({
      execute: settle,
      _onDrop: settle,
    });
  });

  return sharedNextTickPromise;
}

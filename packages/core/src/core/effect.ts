/**
 * @module Effects
 *
 * Responsibility:
 * Orchestrates reactive side-effects as flat data records and modular functions
 * that synchronize state changes with external systems while managing execution
 * budgets and automated resource cleanup.
 */

import { Result, type SlotBuffer } from '@but212/atom-effect-utils';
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
import type {
  Dependency,
  DependencyId,
  DependencyLink,
  EffectFunction,
  EffectObject,
  EffectOptions,
  Subscriber,
  TrackerNode,
} from '@/types';
import {
  debug,
  EffectError,
  generateId,
  invokeErrorHandler,
  SchedulerError,
  wrapError,
} from '@/utils';
import { isPromise } from '@/utils/type-guards';
import { runInFlushScope, scheduler } from './scheduler';
import {
  isDepsDirty,
  isSessionStale,
  runTracked,
  trackDependency,
  truncateDepsFrom,
} from './tracker';

const RESULT_OK: Result<void, Error> = Result.ok(undefined);

interface EffectRecord extends EffectObject, Subscriber, TrackerNode {
  flags: number;
  readonly id: DependencyId;
  _depSlots: SlotBuffer<DependencyLink> | null;
  _hasComputedDeps: boolean;
  _trackEpoch: number;
  _trackCount: number;
  _sessionId: number;
  _nextEpoch: number | undefined;
  readonly [BRAND]: number;

  _cleanupCallback: (() => void) | null;
  _effectCallback: EffectFunction | null;
  _onErrorCallback: ((error: unknown) => void) | null;
  _sync: boolean;

  _maxExecutionsPerFlushLimit: number;
  _maxExecutionsPerSecondLimit: number;
  _flushIterationCount: number;
  _lastFlushEpoch: number;
  _windowExecutionCount: number;
  _windowStartTimestampMs: number;
  _totalExecutionCount: number;
}

function handleEffectError(
  node: EffectRecord,
  executionError: unknown,
  message: string = ERROR_MESSAGES.EFFECT_EXECUTION_FAILED
): void {
  const wrappedError = wrapError(executionError, EffectError, message);
  console.error(wrappedError);
  invokeErrorHandler(node._onErrorCallback, wrappedError);
}

function execEffectCleanup(node: EffectRecord): void {
  const cleanupCallback = node._cleanupCallback;
  if (!cleanupCallback) return;

  node._cleanupCallback = null;
  try {
    cleanupCallback();
  } catch (cleanupError) {
    handleEffectError(node, cleanupError, ERROR_MESSAGES.EFFECT_CLEANUP_FAILED);
  }
}

function releaseEffectCallbacks(node: EffectRecord): void {
  node._effectCallback = null;
  node._onErrorCallback = null;
}

function handleEffectAsyncResult(
  node: EffectRecord,
  // biome-ignore lint/suspicious/noConfusingVoidType: matches public EffectFunction return type
  promise: Promise<void | (() => void)>,
  sessionId: number
): void {
  promise.then(
    (cleanupCallback) => {
      const isStale = isSessionStale(node, sessionId);
      if (typeof cleanupCallback !== 'function') return;

      if (isStale) {
        try {
          cleanupCallback();
        } catch (e) {
          handleEffectError(node, e, ERROR_MESSAGES.EFFECT_CLEANUP_FAILED);
        }
        return;
      }

      node._cleanupCallback = cleanupCallback;
    },
    (executionError) => {
      if (!isSessionStale(node, sessionId)) {
        handleEffectError(node, executionError);
      }
    }
  );
}

function handleEffectResult(
  node: EffectRecord,
  executionResult: ReturnType<EffectFunction>,
  sessionId: number
): void {
  if (typeof executionResult === 'function') {
    node._cleanupCallback = executionResult;
    if ((node.flags & FLAGS.DISPOSED) !== 0) execEffectCleanup(node);
  } else if (isPromise(executionResult)) {
    handleEffectAsyncResult(node, executionResult, sessionId);
  }
}

function validateEffectBudget(node: EffectRecord): Result<void, Error> {
  const epoch = scheduler.sessionEpoch;
  if (node._lastFlushEpoch !== epoch) {
    node._lastFlushEpoch = epoch;
    node._flushIterationCount = 0;
  }

  if (++node._flushIterationCount > node._maxExecutionsPerFlushLimit) {
    const error = new EffectError(
      `Infinite loop detected (per-effect): executed ${node._flushIterationCount} times in current flush.`
    );
    disposeEffect(node);
    return Result.err(error);
  }

  const globalExecutionCountResult = scheduler.incrementFlushExecutionCount(node);
  if (!globalExecutionCountResult.ok) {
    return globalExecutionCountResult;
  }

  node._totalExecutionCount++;

  if (IS_DEV) {
    const executionsPerSecondLimit = node._maxExecutionsPerSecondLimit;
    if (Number.isFinite(executionsPerSecondLimit)) {
      const currentTimestampMs = Date.now();
      if (
        currentTimestampMs - node._windowStartTimestampMs >=
        DEBUG_CONFIG.EFFECT_FREQUENCY_WINDOW
      ) {
        node._windowStartTimestampMs = currentTimestampMs;
        node._windowExecutionCount = 1;
      } else if (++node._windowExecutionCount > executionsPerSecondLimit) {
        const error = new EffectError(ERROR_MESSAGES.EFFECT_FREQUENCY_LIMIT_EXCEEDED);
        disposeEffect(node);
        return Result.err(error);
      }
    }
  }

  return RESULT_OK;
}

function executeEffectResult(node: EffectRecord, force = false): Result<void, Error> {
  const flags = node.flags;
  const effectCallback = node._effectCallback;
  if ((flags & (FLAGS.DISPOSED | FLAGS.EFFECT_EXECUTING)) !== 0 || !effectCallback) {
    return RESULT_OK;
  }

  if (!(force || (node._depSlots?.size ?? 0) === 0 || isDepsDirty(node, true))) {
    return RESULT_OK;
  }

  const budgetValidationResult = validateEffectBudget(node);
  if (!budgetValidationResult.ok) return budgetValidationResult;
  if ((node.flags & FLAGS.DISPOSED) !== 0) return RESULT_OK;
  if (IS_DEV) debug.trackUpdate(node.id, debug.getDebugName(node));

  node.flags |= FLAGS.EFFECT_EXECUTING;
  execEffectCleanup(node);
  const sessionId = ++node._sessionId;

  try {
    const executionResult = runTracked(node, effectCallback);
    handleEffectResult(node, executionResult, sessionId);
  } catch (executionError) {
    handleEffectError(node, executionError);
  } finally {
    node.flags &= ~FLAGS.EFFECT_EXECUTING;
    if ((node.flags & FLAGS.DISPOSED) !== 0) releaseEffectCallbacks(node);
  }

  return RESULT_OK;
}

function disposeEffect(node: EffectRecord): void {
  if ((node.flags & FLAGS.DISPOSED) !== 0) return;
  node.flags |= FLAGS.DISPOSED;

  execEffectCleanup(node);
  truncateDepsFrom(node, 0);
  if ((node.flags & FLAGS.EFFECT_EXECUTING) === 0) {
    releaseEffectCallbacks(node);
  }
}

const effectPrototype = {
  get isDisposed(): boolean {
    return ((this as unknown as EffectRecord).flags & FLAGS.DISPOSED) !== 0;
  },
  get executionCount(): number {
    return (this as unknown as EffectRecord)._totalExecutionCount;
  },
  get isExecuting(): boolean {
    return ((this as unknown as EffectRecord).flags & FLAGS.EFFECT_EXECUTING) !== 0;
  },

  run(this: EffectRecord): void {
    if ((this.flags & FLAGS.DISPOSED) !== 0) {
      throw new EffectError(ERROR_MESSAGES.EFFECT_DISPOSED);
    }
    runInFlushScope(() => Result.unwrap(executeEffectResult(this, true)));
  },

  dispose(this: EffectRecord): void {
    disposeEffect(this);
  },

  addDependency(this: EffectRecord, dependency: Dependency): void {
    if ((this.flags & FLAGS.EFFECT_EXECUTING) === 0 || (this.flags & FLAGS.DISPOSED) !== 0) {
      return;
    }
    trackDependency(this, dependency, this);
  },

  execute(this: EffectRecord): void {
    const executionResult = executeEffectResult(this, false);
    if (
      !executionResult.ok &&
      !(
        executionResult.error instanceof SchedulerError &&
        executionResult.error.code === ERROR_CODES.AGGREGATE_EXECUTION_LIMIT
      )
    ) {
      throw executionResult.error;
    }
  },

  onNotify(this: EffectRecord): void {
    if (this._sync) {
      const executionResult = runInFlushScope(() => executeEffectResult(this, false));
      if (
        !executionResult.ok &&
        !(
          executionResult.error instanceof SchedulerError &&
          executionResult.error.code === ERROR_CODES.AGGREGATE_EXECUTION_LIMIT
        )
      ) {
        console.error(executionResult.error);
      }
    } else {
      scheduler.schedule(this);
    }
  },
};

function createEffectRecord(effectCallback: EffectFunction, options?: EffectOptions): EffectRecord {
  const node = Object.create(effectPrototype) as EffectRecord;
  node.flags = 0;
  (node as { id: DependencyId }).id = generateId();
  node._depSlots = null;
  node._hasComputedDeps = false;
  node._trackEpoch = 0;
  node._trackCount = 0;
  node._sessionId = 0;
  node._nextEpoch = undefined;
  (node as { [BRAND]: number })[BRAND] = BrandFlags.Effect;

  node._cleanupCallback = null;
  node._effectCallback = effectCallback;
  node._onErrorCallback = options?.onError ?? null;
  node._sync = options?.sync ?? false;

  node._maxExecutionsPerFlushLimit =
    options?.maxExecutionsPerFlush ?? SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_EFFECT;
  node._maxExecutionsPerSecondLimit =
    options?.maxExecutionsPerSecond ?? SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_SECOND;
  node._flushIterationCount = 0;
  node._lastFlushEpoch = UNINITIALIZED_EPOCH;
  node._windowExecutionCount = 0;
  node._windowStartTimestampMs = 0;
  node._totalExecutionCount = 0;

  if (IS_DEV) debug.attachDebugInfo(node, 'effect', node.id, options?.name);
  return node;
}

/**
 * Creates a reactive side-effect that synchronizes state with external systems.
 */
export function effect(effectCallback: EffectFunction, options?: EffectOptions): EffectObject {
  if (typeof effectCallback !== 'function') {
    throw new EffectError(ERROR_MESSAGES.EFFECT_MUST_BE_FUNCTION);
  }
  const effectInstance = createEffectRecord(effectCallback, options);
  runInFlushScope(() => Result.unwrap(executeEffectResult(effectInstance, false)));
  return effectInstance;
}

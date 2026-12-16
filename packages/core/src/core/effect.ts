/**
 * @module Effects
 *
 * Responsibility:
 * Orchestrates reactive side-effects as flat data records and modular functions
 * that synchronize state changes with external systems while managing execution
 * budgets and automated resource cleanup.
 */

import { isPromise, Result, type SlotBuffer } from '@but212/atom-effect-utils';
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
import { isSessionStale } from './base';
import { runInFlushScope, scheduler } from './scheduler';
import { isDepsDirty, runTracked, trackDependency, truncateDepsFrom } from './tracker';

interface EffectRecord extends EffectObject, Subscriber, TrackerNode {
  flags: number;
  readonly id: DependencyId;
  _depSlots: SlotBuffer<DependencyLink> | null;
  _trackEpoch: number;
  _trackCount: number;
  _sessionId: number;
  _nextEpoch: number | undefined;
  readonly [BRAND]: number;

  _cleanupCallback: (() => void) | null;
  _effectCallback: EffectFunction;
  _onErrorCallback: ((error: unknown) => void) | null;
  _sync: boolean;

  _maxExecutionsPerFlushLimit: number;
  _flushIterationCount: number;
  _lastFlushEpoch: number;
  _totalExecutionCount: number;

  _maxExecutionsPerSecondLimit?: number;
  _windowExecutionCount?: number;
  _windowStartTimestampMs?: number;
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

function releaseEffectCallback(node: EffectRecord): void {
  (node as { _effectCallback: EffectFunction | null })._effectCallback = null;
}

function isAggregateExecutionLimit(error: unknown): boolean {
  return error instanceof SchedulerError && error.code === ERROR_CODES.AGGREGATE_EXECUTION_LIMIT;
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

function validateEffectBudget(node: EffectRecord): void {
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
    throw error;
  }

  Result.unwrap(scheduler.incrementFlushExecutionCount(node));
  node._totalExecutionCount++;

  if (IS_DEV) {
    const executionsPerSecondLimit =
      node._maxExecutionsPerSecondLimit ?? SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_SECOND;
    if (Number.isFinite(executionsPerSecondLimit)) {
      const currentTimestampMs = Date.now();
      const windowStart = node._windowStartTimestampMs ?? 0;
      if (currentTimestampMs - windowStart >= DEBUG_CONFIG.EFFECT_FREQUENCY_WINDOW) {
        node._windowStartTimestampMs = currentTimestampMs;
        node._windowExecutionCount = 1;
      } else {
        const nextCount = (node._windowExecutionCount ?? 0) + 1;
        node._windowExecutionCount = nextCount;
        if (nextCount > executionsPerSecondLimit) {
          const error = new EffectError(ERROR_MESSAGES.EFFECT_FREQUENCY_LIMIT_EXCEEDED);
          disposeEffect(node);
          throw error;
        }
      }
    }
  }
}

function executeEffectResult(node: EffectRecord, force = false): void {
  const flags = node.flags;
  if ((flags & (FLAGS.DISPOSED | FLAGS.EFFECT_EXECUTING)) !== 0) {
    return;
  }

  if (!(force || (node._depSlots?.size ?? 0) === 0 || isDepsDirty(node, true))) {
    return;
  }

  validateEffectBudget(node);
  if (IS_DEV) debug.trackUpdate(node.id);

  node.flags |= FLAGS.EFFECT_EXECUTING;
  execEffectCleanup(node);
  const sessionId = ++node._sessionId;

  try {
    const executionResult = runTracked(node, node._effectCallback);
    handleEffectResult(node, executionResult, sessionId);
  } catch (executionError) {
    handleEffectError(node, executionError);
  } finally {
    node.flags &= ~FLAGS.EFFECT_EXECUTING;
    if ((node.flags & FLAGS.DISPOSED) !== 0) releaseEffectCallback(node);
  }
}

function disposeEffect(node: EffectRecord): void {
  if ((node.flags & FLAGS.DISPOSED) !== 0) return;
  node.flags |= FLAGS.DISPOSED;

  execEffectCleanup(node);
  truncateDepsFrom(node, 0);
  if ((node.flags & FLAGS.EFFECT_EXECUTING) === 0) {
    releaseEffectCallback(node);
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
    runInFlushScope(() => executeEffectResult(this, true));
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
    try {
      executeEffectResult(this, false);
    } catch (error) {
      if (!isAggregateExecutionLimit(error)) throw error;
    }
  },

  onNotify(this: EffectRecord): void {
    if (this._sync) {
      try {
        runInFlushScope(() => executeEffectResult(this, false));
      } catch (error) {
        if (!isAggregateExecutionLimit(error)) console.error(error);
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
  node._flushIterationCount = 0;
  node._lastFlushEpoch = UNINITIALIZED_EPOCH;
  node._totalExecutionCount = 0;

  if (IS_DEV) {
    node._maxExecutionsPerSecondLimit =
      options?.maxExecutionsPerSecond ?? SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_SECOND;
    node._windowExecutionCount = 0;
    node._windowStartTimestampMs = 0;
    debug.attachDebugInfo(node, 'effect', node.id, options?.name);
  }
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
  runInFlushScope(() => executeEffectResult(effectInstance, false));
  return effectInstance;
}

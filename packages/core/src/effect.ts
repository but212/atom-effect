/**
 * @module Effects
 *
 * Responsibility:
 * Orchestrates reactive side-effects as flat data records and modular functions
 * that synchronize state changes with external systems while managing execution
 * budgets and automated resource cleanup.
 */

import { isPromise } from '@but212/atom-effect-utils';
import { EffectError, invokeErrorHandler, wrapError } from '@/errors';
import {
  BRAND,
  BrandFlags,
  DEBUG_CONFIG,
  ERROR_MESSAGES,
  FLAGS,
  IS_DEV,
  SCHEDULER_CONFIG,
  UNINITIALIZED_EPOCH,
} from '@/internal/constants';
import { debug } from '@/internal/debug';
import { generateId } from '@/internal/primitives';
import { isSchedulerOverflowError, runInFlushScope, scheduler } from '@/internal/scheduler';
import type { SlotBuffer } from '@/internal/slot-buffer';
import { isSessionStale } from '@/internal/subscription';
import { isDepsDirty, runTracked, trackDependency, truncateDepsFrom } from '@/internal/tracking';
import type {
  DependencyId,
  DependencyLink,
  EffectFunction,
  EffectObject,
  EffectOptions,
  ReactiveRecord,
  Subscriber,
  TrackerNode,
} from '@/types';

interface EffectRateLimit {
  limit: number;
  count: number;
  windowStartMs: number;
}

interface EffectRecord extends EffectObject, Subscriber, TrackerNode {
  flags: number;
  readonly id: DependencyId;
  _depSlots: SlotBuffer<DependencyLink> | null;
  _trackCount: number;
  _seenDeps: Set<ReactiveRecord> | null;
  _sessionId: number;
  _nextEpoch: number;

  _cleanupCallback: (() => void) | null;
  _effectCallback: EffectFunction;
  _onErrorCallback: ((error: unknown) => void) | null;

  _maxExecutionsPerFlushLimit: number;
  _flushIterationCount: number;
  _lastFlushEpoch: number;
  _totalExecutionCount: number;

  _rateLimit: EffectRateLimit | null;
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

  scheduler.incrementFlushExecutionCount(node);

  const rateLimit = node._rateLimit;
  if (rateLimit !== null) {
    const currentTimestampMs = Date.now();
    if (currentTimestampMs - rateLimit.windowStartMs >= DEBUG_CONFIG.EFFECT_FREQUENCY_WINDOW) {
      rateLimit.windowStartMs = currentTimestampMs;
      rateLimit.count = 1;
    } else {
      const nextCount = ++rateLimit.count;
      if (nextCount > rateLimit.limit) {
        const error = new EffectError(ERROR_MESSAGES.EFFECT_FREQUENCY_LIMIT_EXCEEDED);
        disposeEffect(node);
        throw error;
      }
    }
  }

  node._totalExecutionCount++;
}

function runEffect(node: EffectRecord, force = false): void {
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
  node._depSlots = null;
  if ((node.flags & FLAGS.EFFECT_EXECUTING) === 0) {
    releaseEffectCallback(node);
  }
}

const effectPrototype = {
  [BRAND]: BrandFlags.Effect,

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
    runInFlushScope(() => runEffect(this, true));
  },

  dispose(this: EffectRecord): void {
    disposeEffect(this);
  },

  addDependency(this: EffectRecord, dependency: ReactiveRecord): void {
    if ((this.flags & FLAGS.EFFECT_EXECUTING) === 0 || (this.flags & FLAGS.DISPOSED) !== 0) {
      return;
    }
    trackDependency(this, dependency, this);
  },

  execute(this: EffectRecord): void {
    try {
      runEffect(this, false);
    } catch (error) {
      if (!isSchedulerOverflowError(error)) throw error;
    }
  },

  onNotify(this: EffectRecord): void {
    if ((this.flags & FLAGS.EFFECT_SYNC) !== 0 && !scheduler.isBatching) {
      try {
        runInFlushScope(() => runEffect(this, false));
      } catch (error) {
        if (!isSchedulerOverflowError(error)) console.error(error);
      }
    } else {
      scheduler.schedule(this);
    }
  },
};

function createEffectRecord(effectCallback: EffectFunction, options?: EffectOptions): EffectRecord {
  const node = Object.create(effectPrototype) as EffectRecord;
  node.flags = options?.sync ? FLAGS.EFFECT_SYNC : 0;
  (node as { id: DependencyId }).id = generateId();
  node._depSlots = null;
  node._trackCount = 0;
  node._seenDeps = null;
  node._sessionId = 0;
  node._nextEpoch = UNINITIALIZED_EPOCH;

  node._cleanupCallback = null;
  node._effectCallback = effectCallback;
  node._onErrorCallback = options?.onError ?? null;

  node._maxExecutionsPerFlushLimit =
    options?.maxExecutionsPerFlush ?? SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_EFFECT;
  node._flushIterationCount = 0;
  node._lastFlushEpoch = UNINITIALIZED_EPOCH;
  node._totalExecutionCount = 0;

  const perSecondLimit = IS_DEV
    ? (options?.maxExecutionsPerSecond ?? SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_SECOND)
    : Infinity;
  node._rateLimit = Number.isFinite(perSecondLimit)
    ? { limit: perSecondLimit, count: 0, windowStartMs: -Infinity }
    : null;
  if (IS_DEV) {
    debug.attachDebugInfo(node, 'effect', options?.name);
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
  runInFlushScope(() => runEffect(effectInstance, false));
  return effectInstance;
}

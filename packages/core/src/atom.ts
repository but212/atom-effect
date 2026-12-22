/**
 * @module Atom
 *
 * Responsibility:
 * Orchestrates the primary stateful primitive (`Atom`) for the reactive system
 * as a flat data record and modular state-transition functions.
 *
 * Design Intent:
 * Atoms act as leaf source nodes in the reactive graph. They are optimized for
 * low-overhead propagation, avoiding self-tracking to maximize performance
 * as data sources for Computeds, DerivedWritables, and Effects.
 */

import { AtomError, SchedulerError } from '@/errors';
import {
  BRAND,
  BrandFlags,
  ERROR_MESSAGES,
  FLAGS,
  IS_DEV,
  UNINITIALIZED_EPOCH,
  UNSET,
} from '@/internal/constants';
import { debug } from '@/internal/debug';
import { bumpVersion, generateId } from '@/internal/primitives';
import { scheduler } from '@/internal/scheduler';
import type { SlotBuffer } from '@/internal/slot-buffer';
import { nodeNotifySubscribers, nodeSubscribe } from '@/internal/subscription';
import { trackingContext } from '@/internal/tracking';
import type {
  AtomOptions,
  DependencyId,
  ReactiveRecord,
  SchedulerJobObject,
  SubscribableNode,
  SubscriberTarget,
  WritableAtom,
} from '@/types';

interface AtomRecord<T>
  extends WritableAtom<T>,
    Omit<ReactiveRecord<T>, 'value'>,
    SchedulerJobObject,
    SubscribableNode<T> {
  _nextEpoch: number;
  _subscriberSlots: SlotBuffer<SubscriberTarget<T>> | null;
  _value: T;
  _pendingPreviousValue: T | typeof UNSET;
  _isEqual: (a: T, b: T) => boolean;
}

function clearScheduledNotification<T>(node: AtomRecord<T>): void {
  node.flags &= ~FLAGS.ATOM_NOTIFICATION_SCHEDULED;
  node._pendingPreviousValue = UNSET;
}

function scheduleAtomNotification<T>(node: AtomRecord<T>, oldValue: T): void {
  const SCHED = FLAGS.ATOM_NOTIFICATION_SCHEDULED;
  const slots = node._subscriberSlots;

  if (!slots || slots.size === 0) return;

  const wasScheduled = (node.flags & SCHED) !== 0;
  if (!wasScheduled) {
    node._pendingPreviousValue = oldValue;
    node.flags |= SCHED;
  }

  // Computed/Derived nodes must become dirty on every write, not only the first
  // of a pending notification, so pull reads observe the latest source value even
  // while ordinary notifications remain batched.
  if ((node.flags & FLAGS.HAS_COMPUTED_SUB) !== 0) {
    nodeNotifySubscribers(node, undefined, undefined, true);
    if ((node.flags & FLAGS.DISPOSED) !== 0) return;
    if (slots.size === 0) {
      clearScheduledNotification(node);
      return;
    }
  }

  if (wasScheduled) return;

  if ((node.flags & FLAGS.ATOM_SYNC) !== 0 && !scheduler.isBatching) {
    if (!slots.isLocked) flushAtomNotifications(node);
  } else {
    scheduler.schedule(node);
  }
}

function flushAtomNotifications<T>(node: AtomRecord<T>): void {
  const SCHED = FLAGS.ATOM_NOTIFICATION_SCHEDULED;
  const MASK = SCHED | FLAGS.DISPOSED;
  const isSyncActive = (node.flags & FLAGS.ATOM_SYNC) !== 0 && !scheduler.isBatching;

  // SAFETY: never re-enters itself. `nodeNotifySubscribers` holds `slots.lock()`, so a
  // write-back from inside a subscriber takes `scheduler.schedule` instead of recursing.
  const maxRounds = scheduler.maxFlushIterations;
  let flushRounds = 0;

  while ((node.flags & MASK) === SCHED) {
    if (flushRounds >= maxRounds) {
      clearScheduledNotification(node);
      scheduler.reportSyncOverflow(
        node,
        new SchedulerError(ERROR_MESSAGES.ATOM_FLUSH_OVERFLOW(maxRounds))
      );
      break;
    }
    flushRounds++;

    const prev = node._pendingPreviousValue as T;
    const next = node._value;

    clearScheduledNotification(node);

    if (!node._isEqual(next, prev)) {
      nodeNotifySubscribers(node, next, prev);
    }

    if (!isSyncActive) break;
  }
}

const atomPrototype = {
  isComputed: false,
  [BRAND]: BrandFlags.Atom | BrandFlags.Writable,

  get isDisposed(): boolean {
    return ((this as unknown as AtomRecord<unknown>).flags & FLAGS.DISPOSED) !== 0;
  },
  subscriberCount(this: AtomRecord<unknown>): number {
    return this._subscriberSlots?.size ?? 0;
  },
  subscribe<T>(this: AtomRecord<T>, listener: SubscriberTarget<T>): () => void {
    return nodeSubscribe(this, listener);
  },
  get value(): unknown {
    const node = this as unknown as AtomRecord<unknown>;
    if ((node.flags & FLAGS.DISPOSED) === 0) {
      trackingContext.current?.addDependency(node);
    }
    return node._value;
  },
  set value(newValue: unknown) {
    const node = this as unknown as AtomRecord<unknown>;
    if ((node.flags & FLAGS.DISPOSED) !== 0) return;
    if (node._isEqual(node._value, newValue)) return;

    const oldValue = node._value;
    if (scheduler.isBatching && !scheduler.hasRollback(node)) {
      const wasScheduled = (node.flags & FLAGS.ATOM_NOTIFICATION_SCHEDULED) !== 0;
      const prevPending = node._pendingPreviousValue;
      scheduler.recordRollback(
        node,
        () => {
          if ((node.flags & FLAGS.DISPOSED) !== 0) return;
          node._value = oldValue;
          // Keep version monotonic so unrolled-back effects created inside the batch cannot hit version ABA.
          bumpVersion(node);
          if (wasScheduled) {
            node.flags |= FLAGS.ATOM_NOTIFICATION_SCHEDULED;
            node._pendingPreviousValue = prevPending;
          } else {
            clearScheduledNotification(node);
          }
        },
        'source',
        node.version
      );
    }
    node._value = newValue;
    bumpVersion(node);

    if (IS_DEV) debug.trackUpdate(node.id);

    scheduleAtomNotification(node, oldValue);
  },
  peek<T>(this: AtomRecord<T>): T {
    return this._value;
  },
  execute(this: AtomRecord<unknown>): void {
    flushAtomNotifications(this);
  },
  _onDrop(this: AtomRecord<unknown>): void {
    clearScheduledNotification(this);
  },
  dispose(this: AtomRecord<unknown>): void {
    if ((this.flags & FLAGS.DISPOSED) !== 0) return;

    this.flags = FLAGS.DISPOSED;
    this._subscriberSlots?.clear();
    this._subscriberSlots = null;

    this._value = undefined;
    this._pendingPreviousValue = UNSET;
    this._isEqual = Object.is;
  },
};

/**
 * Creates a reactive atom to manage mutable state.
 *
 * When to use:
 * - As the primary source of truth for local or shared application state.
 * - When data needs to be manually updated via the `.value` property.
 *
 * @param initialValue The starting value of the atom.
 * @param options Configuration for custom equality logic or delivery strategy.
 */
export function atom<T>(initialValue: T, options?: AtomOptions<T>): WritableAtom<T> {
  if (options?.equal !== undefined && typeof options.equal !== 'function') {
    throw new AtomError('options.equal must be a function');
  }

  const node = Object.create(atomPrototype) as AtomRecord<T>;
  node.flags = options?.sync ? FLAGS.ATOM_SYNC : 0;
  node.version = 0;
  node._nextEpoch = UNINITIALIZED_EPOCH;
  (node as { id: DependencyId }).id = generateId();
  node._subscriberSlots = null;
  node._value = initialValue;
  node._pendingPreviousValue = UNSET;
  node._isEqual = options?.equal ?? Object.is;

  if (IS_DEV) debug.attachDebugInfo(node, 'atom', options?.name);
  return node;
}

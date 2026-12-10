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

import type { SlotBuffer } from '@but212/atom-effect-utils';
import {
  BRAND,
  BrandFlags,
  ERROR_MESSAGES,
  FLAGS,
  IS_DEV,
  SCHEDULER_CONFIG,
  UNINITIALIZED_EPOCH,
  UNSET,
} from '@/constants';
import { nodeNotifySubscribers, nodeSubscribe, trackingContext } from '@/core/base';
import type {
  AtomOptions,
  DependencyId,
  SchedulerJobObject,
  SubscribableNode,
  SubscriberTarget,
  WritableAtom,
} from '@/types';
import { AtomError, debug, generateId, nextSmi, SchedulerError } from '@/utils';
import { scheduler } from './scheduler';

interface AtomRecord<T> extends WritableAtom<T>, SchedulerJobObject, SubscribableNode<T> {
  flags: number;
  version: number;
  _lastSeenEpoch: number;
  _nextEpoch: number | undefined;
  readonly id: DependencyId;
  _subscriberSlots: SlotBuffer<SubscriberTarget<T>> | null;
  readonly [BRAND]: number;
  _value: T;
  _pendingPreviousValue: T | typeof UNSET;
  _isEqual: (a: T, b: T) => boolean;
}

function scheduleAtomNotification<T>(node: AtomRecord<T>, oldValue: T): void {
  const SCHED = FLAGS.ATOM_NOTIFICATION_SCHEDULED;
  const slots = node._subscriberSlots;

  if (!slots || slots.length === 0) return;

  // Computed/Derived nodes must become dirty on every write, not only the first
  // of a pending notification, so pull reads observe the latest source value even
  // while ordinary notifications remain batched.
  if ((node.flags & FLAGS.HAS_COMPUTED_SUB) !== 0) {
    nodeNotifySubscribers(node, undefined, undefined, true);
  }

  if ((node.flags & SCHED) !== 0) return;

  node._pendingPreviousValue = oldValue;
  node.flags |= SCHED;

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
  const maxRounds = SCHEDULER_CONFIG.MAX_FLUSH_ITERATIONS;
  let flushRounds = 0;

  while ((node.flags & MASK) === SCHED) {
    if (flushRounds >= maxRounds) {
      console.error(new SchedulerError(ERROR_MESSAGES.SCHEDULER_FLUSH_OVERFLOW(maxRounds, 0)));
      node.flags &= ~SCHED;
      node._pendingPreviousValue = UNSET;
      break;
    }
    flushRounds++;

    const prev = node._pendingPreviousValue as T;
    const next = node._value;

    node._pendingPreviousValue = UNSET;
    node.flags &= ~SCHED;

    if (!node._isEqual(next, prev)) {
      nodeNotifySubscribers(node, next, prev);
    }

    if (!isSyncActive) break;
  }
}

function disposeAtom<T>(node: AtomRecord<T>): void {
  const DISP = FLAGS.DISPOSED;
  if ((node.flags & DISP) !== 0) return;

  node.flags |= DISP;
  node._subscriberSlots?.clear();

  node._value = undefined as T;
  node._pendingPreviousValue = UNSET;
  node._isEqual = Object.is;
}

const atomPrototype = {
  isComputed: false,
  isRejected: false,
  hasError: false,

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
    if ((node.flags & FLAGS.DISPOSED) !== 0) return undefined;
    const ctx = trackingContext.current;
    if (ctx) ctx.addDependency(node);
    return node._value;
  },
  set value(newValue: unknown) {
    const node = this as unknown as AtomRecord<unknown>;
    if ((node.flags & FLAGS.DISPOSED) !== 0) return;
    if (node._isEqual(node._value, newValue)) return;

    const oldValue = node._value;
    node._value = newValue;
    node.version = nextSmi(node.version);

    if (IS_DEV) debug.trackUpdate(node.id, debug.getDebugName(node));

    scheduleAtomNotification(node, oldValue);
  },
  peek<T>(this: AtomRecord<T>): T {
    return this._value;
  },
  execute(this: AtomRecord<unknown>): void {
    flushAtomNotifications(this);
  },
  _onDrop(this: AtomRecord<unknown>): void {
    this.flags &= ~FLAGS.ATOM_NOTIFICATION_SCHEDULED;
    this._pendingPreviousValue = UNSET;
  },
  dispose(this: AtomRecord<unknown>): void {
    disposeAtom(this);
  },
};

function createAtomRecord<T>(initialValue: T, options?: AtomOptions<T>): AtomRecord<T> {
  const node = Object.create(atomPrototype) as AtomRecord<T>;
  node.flags = options?.sync ? FLAGS.ATOM_SYNC : 0;
  node.version = 0;
  node._lastSeenEpoch = UNINITIALIZED_EPOCH;
  node._nextEpoch = undefined;
  (node as { id: DependencyId }).id = generateId();
  node._subscriberSlots = null;
  (node as { [BRAND]: number })[BRAND] = BrandFlags.Atom | BrandFlags.Writable;
  node._value = initialValue;
  node._pendingPreviousValue = UNSET;
  node._isEqual = options?.equal ?? Object.is;

  if (IS_DEV) debug.attachDebugInfo(node, 'atom', node.id, options?.name);
  return node;
}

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
  if (
    options != null &&
    typeof options === 'object' &&
    options.equal !== undefined &&
    typeof options.equal !== 'function'
  ) {
    throw new AtomError('options.equal must be a function');
  }
  return createAtomRecord(initialValue, options);
}

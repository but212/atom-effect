/**
 * @module Subscription
 *
 * Responsibility:
 * Single writer for subscriber storage, `HAS_COMPUTED_SUB` flag maintenance,
 * notification dispatch (with error isolation and untracked execution), and
 * async session staleness checks.
 *
 * Invariant:
 * `subscriber.isComputed` is immutable for the lifetime of a subscription.
 * Callers that switch push/pull mode (e.g. `lens.ts`) must unsubscribe and
 * re-subscribe with a new listener instead of mutating `isComputed` in place.
 */

import { AtomError } from '@/errors';
import { FLAGS, IS_DEV, LOG_PREFIX } from '@/internal/constants';
import { SlotBuffer } from '@/internal/slot-buffer';
import { untracked } from '@/internal/tracking';
import type { SessionNode, SubscribableNode, SubscriberTarget } from '@/types';

const NOOP = (): void => {};

/**
 * Returns true if the subscriber target is a pull/computed object listener.
 * @internal
 */
export function isComputedSubscriber<T>(subscriber: SubscriberTarget<T>): boolean {
  return typeof subscriber !== 'function' && Boolean(subscriber.isComputed);
}

/**
 * Attaches a subscriber to a reactive node using `SlotBuffer` for O(1) removal.
 * Single writer for `FLAGS.HAS_COMPUTED_SUB`.
 * @internal
 */
export function nodeSubscribe<T>(
  node: SubscribableNode<T>,
  listener: SubscriberTarget<T>
): () => void {
  const isFunctionListener = typeof listener === 'function';
  if (!isFunctionListener && (listener == null || typeof listener.execute !== 'function')) {
    throw new AtomError('Subscriber must be a function or Subscriber object');
  }

  if ((node.flags & FLAGS.DISPOSED) !== 0) {
    return NOOP;
  }

  node._subscriberSlots ??= new SlotBuffer<SubscriberTarget<T>>();
  const slots = node._subscriberSlots;

  if (slots.has(listener)) {
    if (IS_DEV) console.warn(`${LOG_PREFIX} Duplicate subscription ignored`);
    return NOOP;
  }

  const isComputedListener = isComputedSubscriber(listener);
  if (isComputedListener) {
    node.flags |= FLAGS.HAS_COMPUTED_SUB;
  }

  slots.push(listener);
  let subscribed = true;
  return () => {
    if (!subscribed) return;
    subscribed = false;
    slots.remove(listener);
    if (isComputedListener && (node.flags & FLAGS.HAS_COMPUTED_SUB) !== 0) {
      if (slots.size === 0) {
        node.flags &= ~FLAGS.HAS_COMPUTED_SUB;
        return;
      }
      let hasRemainingComputed = false;
      const slotsLength = slots.length;
      for (let i = 0; i < slotsLength; i++) {
        const subscriber = slots.at(i);
        if (subscriber && isComputedSubscriber(subscriber)) {
          hasRemainingComputed = true;
          break;
        }
      }
      if (!hasRemainingComputed) {
        node.flags &= ~FLAGS.HAS_COMPUTED_SUB;
      }
    }
  };
}

function dispatchSubscriber<T>(
  subscriber: SubscriberTarget<T>,
  newValue: T | undefined,
  oldValue: T | undefined,
  computedOnly: boolean
): void {
  try {
    if (typeof subscriber === 'function') {
      subscriber(newValue, oldValue);
    } else if (!computedOnly && subscriber.onNotify) {
      subscriber.onNotify();
    } else {
      subscriber.execute();
    }
  } catch (error) {
    console.error(`${LOG_PREFIX} Subscriber failed:`, error);
  }
}

/**
 * Synchronizes a state change across all attached subscribers inside an
 * `untracked` scope with `SlotBuffer.lock()` held.
 * @internal
 */
export function nodeNotifySubscribers<T>(
  node: SubscribableNode<T>,
  newValue: T | undefined,
  oldValue: T | undefined,
  computedOnly = false
): void {
  const slots = node._subscriberSlots;
  if (slots == null || slots.size === 0) return;

  untracked(() => {
    slots.lock();
    try {
      const slotsLength = slots.length;

      for (let i = 0; i < slotsLength; i++) {
        const subscriber = slots.at(i);
        if (!subscriber) continue;

        if (!computedOnly || isComputedSubscriber(subscriber)) {
          dispatchSubscriber(subscriber, newValue, oldValue, computedOnly);
        }
      }
    } finally {
      slots.unlock();
    }
  });
}

/**
 * Returns true if an async session token has been superseded or the node was disposed.
 * @internal
 */
export function isSessionStale(node: SessionNode, sessionId: number): boolean {
  return node._sessionId !== sessionId || (node.flags & FLAGS.DISPOSED) !== 0;
}

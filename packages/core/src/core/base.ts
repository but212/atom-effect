/**
 * @module BaseEngine
 *
 * Responsibility:
 * Orchestrates the fundamental reactive primitives, including tracking context
 * management, dependency registration, and subscription propagation.
 *
 * Design Intent:
 * Provides the low-level orchestration required for glitch-free propagation
 * and efficient memory management. Decouples node implementation from
 * tracking and notification logic to ensure architectural purity.
 */

import { SlotBuffer } from '@but212/atom-effect-utils';
import { ERROR_MESSAGES, FLAGS, IS_DEV, LOG_PREFIX } from '@/constants';
import type {
  DependencySubscriber,
  SessionNode,
  SubscribableNode,
  SubscriberTarget,
} from '@/types';
import { AtomError, wrapError } from '@/utils';

/**
 * Role: Global singleton orchestrating the current reactive tracking state.
 * @internal
 */
export const trackingContext: { current: DependencySubscriber | null } = { current: null };

/**
 * Clears the active tracking context after an uncaught scheduler failure.
 * @internal
 */
export function resetTrackingContext(): void {
  trackingContext.current = null;
}

/**
 * Marks a subscribable node as having at least one pull/computed downstream subscriber.
 * @internal
 */
export function promoteComputedSubscriber(node: SubscribableNode<unknown>): void {
  node.flags |= FLAGS.HAS_COMPUTED_SUB;
}

/**
 * Executes a scope where reactive dependencies are suppressed.
 *
 * When to use:
 * - Accessing atoms without creating an automatic subscription.
 * - Performing side-effects (e.g., logging, DOM analytics) that must not trigger re-runs.
 * - Breaking circular dependencies by performing silent reads.
 *
 * @param callback The non-reactive scope to execute.
 * @returns The value returned by the provided function.
 *
 * @example
 * ```typescript
 * import { untracked, effect, atom } from '@but212/atom-effect';
 *
 * const count = atom(0);
 *
 * effect(() => {
 *   // Re-runs only when 'someOtherAtom' changes, ignoring updates to 'count'
 *   untracked(() => console.log('Current count:', count.value));
 * });
 * ```
 */
export function untracked<T>(callback: () => T): T {
  const previous = trackingContext.current;
  if (previous === null) return callback();
  trackingContext.current = null;
  try {
    return callback();
  } finally {
    trackingContext.current = previous;
  }
}

const NOOP = (): void => {};

/**
 * Logic: Listener Registration
 * Attaches a subscriber to a reactive node, supporting both functional
 * and object-based listeners.
 *
 * Optimization: Slot-based Storage
 * Utilizes a `SlotBuffer` to support O(1) removal of listeners, which is
 * critical during high-frequency batch notification cycles.
 *
 * @internal
 */
export function nodeSubscribe<T>(
  node: SubscribableNode<T>,
  listener: SubscriberTarget<T>
): () => void {
  const isFunctionListener = typeof listener === 'function';
  if (!isFunctionListener && (listener == null || typeof listener.execute !== 'function')) {
    throw wrapError(
      new TypeError('Invalid subscriber'),
      AtomError,
      ERROR_MESSAGES.ATOM_SUBSCRIBER_MUST_BE_FUNCTION
    );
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

  if (!isFunctionListener && listener.isComputed) {
    node.flags |= FLAGS.HAS_COMPUTED_SUB;
  }

  slots.push(listener);
  let subscribed = true;
  return () => {
    if (!subscribed) return;
    subscribed = false;
    slots.remove(listener);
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
 * Logic: Subscriber Notification
 * Synchronizes the state change across all attached subscribers.
 *
 * Constraint: Phase Integrity
 * 1. Locks the `SlotBuffer` to prevent index shifts if a subscriber unsubscribes itself.
 * 2. Suppresses reactive tracking during execution to prevent accidental
 *    dependency capture or infinite reactive loops.
 *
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
      let hasComputed = false;

      for (let i = 0; i < slotsLength; i++) {
        const subscriber = slots.at(i);
        if (!subscriber) continue;

        const isComputedSub = typeof subscriber !== 'function' && subscriber.isComputed;
        if (isComputedSub) hasComputed = true;

        if (!computedOnly || isComputedSub) {
          dispatchSubscriber(subscriber, newValue, oldValue, computedOnly);
        }
      }

      if (!hasComputed && slots.length === slotsLength) {
        node.flags &= ~FLAGS.HAS_COMPUTED_SUB;
      }
    } finally {
      slots.unlock();
    }
  });
}

/**
 * Returns true if an async session token has been superseded or the node was disposed.
 */
export function isSessionStale(node: SessionNode, sessionId: number): boolean {
  return node._sessionId !== sessionId || (node.flags & FLAGS.DISPOSED) !== 0;
}

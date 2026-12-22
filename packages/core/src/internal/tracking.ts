/**
 * @module Tracking
 *
 * Responsibility:
 * Owns the active reactive tracking context, dependency registration,
 * deduplication (owned by the tracker node, never mutated onto dependencies),
 * snapshot/restore for batch rollbacks, and dirty checking.
 */

import { isSystemError } from '@/errors';
import { FLAGS, IS_DEV, LOG_PREFIX } from '@/internal/constants';
import { debug } from '@/internal/debug';
import { SlotBuffer } from '@/internal/slot-buffer';
import type {
  DependencyLink,
  DependencySnapshot,
  DependencySubscriber,
  ReactiveRecord,
  SubscriberTarget,
  TrackerNode,
} from '@/types';

const SEEN_SET_THRESHOLD = 16;

/**
 * Role: Global singleton orchestrating the current reactive tracking state.
 * @internal
 */
export const trackingContext: { current: DependencySubscriber | null } = { current: null };

/**
 * Executes a scope where reactive dependencies are suppressed.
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

/**
 * Starts a new dependency tracking phase for `node`.
 * @internal
 */
export function startTracking(node: TrackerNode): void {
  node._trackCount = 0;
  node._seenDeps?.clear();
}

function claimExisting(
  slots: SlotBuffer<DependencyLink> | null,
  dependency: ReactiveRecord,
  trackIndex: number
): boolean {
  if (!slots || slots.length <= trackIndex) return false;

  const current = slots.at(trackIndex);
  if (current?.node === dependency) {
    current.version = dependency.version;
    return true;
  }

  for (let i = trackIndex + 1, slotsLength = slots.length; i < slotsLength; i++) {
    const link = slots.at(i);
    if (link?.node !== dependency) continue;
    link.version = dependency.version;

    const swappedLink = slots.at(trackIndex);
    slots.setAt(trackIndex, link);
    slots.setAt(i, swappedLink);
    return true;
  }
  return false;
}

function hasSeen(node: TrackerNode, dependency: ReactiveRecord): boolean {
  const count = node._trackCount;
  if (count === 0) return false;

  const seenSet = node._seenDeps;
  if (seenSet) {
    return seenSet.has(dependency);
  }

  const slots = node._depSlots;
  if (slots) {
    for (let i = 0; i < count; i++) {
      if (slots.at(i)?.node === dependency) return true;
    }
  }
  return false;
}

function recordSeen(node: TrackerNode, dependency: ReactiveRecord, count: number): void {
  const seenSet = node._seenDeps;
  if (seenSet) {
    seenSet.add(dependency);
    return;
  }

  const slots = node._depSlots;
  if (slots && count >= SEEN_SET_THRESHOLD) {
    const nextSet = new Set<ReactiveRecord>();
    for (let i = 0; i < count; i++) {
      const link = slots.at(i);
      if (link) nextSet.add(link.node);
    }
    nextSet.add(dependency);
    node._seenDeps = nextSet;
  }
}

/**
 * Registers a dependency during an active tracking session.
 * Deduplication state lives strictly on `node`, avoiding cross-node mutation
 * and nested-tracking interference or SMI wrap-around bugs.
 * @internal
 */
export function trackDependency(
  node: TrackerNode,
  dependency: ReactiveRecord,
  notifyTarget: SubscriberTarget<unknown>
): void {
  if (hasSeen(node, dependency)) return;

  const trackIndex = node._trackCount;

  if (!claimExisting(node._depSlots, dependency, trackIndex)) {
    const unsubscribe = dependency.subscribe(notifyTarget);
    node._depSlots ??= new SlotBuffer<DependencyLink>();
    const slots = node._depSlots;
    const occupant = slots.at(trackIndex);
    slots.setAt(trackIndex, {
      node: dependency,
      version: dependency.version,
      unsubscribeCallback: unsubscribe,
    });
    if (occupant !== null) slots.push(occupant);
  }

  recordSeen(node, dependency, trackIndex);
  node._trackCount = trackIndex + 1;
}

/**
 * Cleans up subscriptions and state for all slots from the given index onwards.
 * @internal
 */
export function truncateDepsFrom(node: TrackerNode, index: number): void {
  const slots = node._depSlots;
  if (index === 0) {
    node._seenDeps?.clear();
    node._trackCount = 0;
  }
  if (!slots) return;
  const slotsLength = slots.length;
  if (index >= slotsLength) return;

  for (let i = index; i < slotsLength; i++) {
    const link = slots.at(i);
    if (link) {
      try {
        link.unsubscribeCallback();
      } catch (unsubscribeError) {
        if (IS_DEV) console.error(`${LOG_PREFIX} Unsubscribe failed:`, unsubscribeError);
      }
    }
  }
  slots.truncateFrom(index);
}

/**
 * Captures a lightweight snapshot of a tracker node's upstream dependencies for rollback.
 * @internal
 */
export function snapshotDeps(node: TrackerNode): DependencySnapshot[] | null {
  const slots = node._depSlots;
  if (!slots || slots.length === 0) return null;
  const snapshot: DependencySnapshot[] = [];
  for (let i = 0; i < slots.length; i++) {
    const link = slots.at(i);
    if (link) snapshot.push({ node: link.node, version: link.version });
  }
  return snapshot.length > 0 ? snapshot : null;
}

/**
 * Restores a tracker node's upstream dependencies from a rollback snapshot.
 * Returns `true` if every snapshot entry was restored intact, or `false` if any
 * dependency was disposed, removed, or threw during re-subscription.
 * @internal
 */
export function restoreDeps(
  node: TrackerNode,
  prevDeps: DependencySnapshot[] | null,
  notifyTarget: SubscriberTarget<unknown>
): boolean {
  const currentSlots = node._depSlots;
  if (!prevDeps) {
    if (currentSlots && currentSlots.length > 0) {
      truncateDepsFrom(node, 0);
      return false;
    }
    return true;
  }

  if (currentSlots && currentSlots.length === prevDeps.length) {
    let matches = true;
    for (let i = 0; i < prevDeps.length; i++) {
      const link = currentSlots.at(i);
      const prev = prevDeps[i];
      if (!link || !prev || link.node !== prev.node) {
        matches = false;
        break;
      }
      link.version = prev.version;
    }
    if (matches) return true;
  }

  let allRestored = true;
  truncateDepsFrom(node, 0);
  for (let i = 0; i < prevDeps.length; i++) {
    const prev = prevDeps[i];
    if (!prev) continue;
    if ((prev.node.flags & FLAGS.DISPOSED) !== 0) {
      allRestored = false;
      continue;
    }
    try {
      const unsubscribe = prev.node.subscribe(notifyTarget);
      node._depSlots ??= new SlotBuffer<DependencyLink>();
      node._depSlots.push({
        node: prev.node,
        version: prev.version,
        unsubscribeCallback: unsubscribe,
      });
    } catch (subscribeError) {
      allRestored = false;
      if (IS_DEV) console.error(`${LOG_PREFIX} Rollback resubscribe failed:`, subscribeError);
    }
  }
  return allRestored;
}

/**
 * Syncs link versions after rollback for dependencies whose pre-batch version matches.
 * @internal
 */
export function syncDepsAfterRollback(
  node: TrackerNode,
  preVersions: ReadonlyMap<object, number>
): void {
  const slotsAfter = node._depSlots;
  if (!slotsAfter) return;
  for (let i = 0; i < slotsAfter.length; i++) {
    const link = slotsAfter.at(i);
    if (!link) continue;
    const preVersion = preVersions.get(link.node);
    if (preVersion !== undefined && link.version === preVersion) {
      link.version = link.node.version;
    }
  }
}

/**
 * Checks whether any upstream dependency has changed or is dirty.
 * When `deep` is true, reading computed dependencies forces re-evaluation.
 * @internal
 */
export function isDepsDirty(node: TrackerNode, deep = true): boolean {
  const slots = node._depSlots;
  if (!slots) return false;
  const slotsLength = slots.length;
  if (slotsLength === 0) return false;

  for (let i = 0; i < slotsLength; i++) {
    const link = slots.at(i);
    if (!link) continue;

    const dependency = link.node;

    if (deep && dependency.isComputed) {
      const prevCtx = trackingContext.current;
      if (prevCtx !== null) trackingContext.current = null;
      try {
        dependency.value;
      } catch (error) {
        if (IS_DEV) debug.trackEvaluationFailure(dependency.id);
        if (isSystemError(error)) {
          throw error;
        }
        return true;
      } finally {
        if (prevCtx !== null) trackingContext.current = prevCtx;
      }
    }

    if (dependency.version !== link.version) return true;
    if (!deep && (dependency.flags & FLAGS.DIRTY) !== 0) return true;
  }
  return false;
}

/**
 * Executes `fn` inside a tracked dependency-capture scope for `node`,
 * pruning stale upstream subscriptions upon normal completion.
 * @internal
 */
export function runTracked<R>(node: TrackerNode, fn: () => R): R {
  startTracking(node);
  const prevSubscriber = trackingContext.current;
  if (prevSubscriber !== node) trackingContext.current = node;

  let result: R;
  try {
    result = fn();
  } finally {
    if (prevSubscriber !== node) trackingContext.current = prevSubscriber;
    node._seenDeps?.clear();
  }

  truncateDepsFrom(node, node._trackCount);
  return result;
}

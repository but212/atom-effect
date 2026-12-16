/**
 * @module ReactiveTracker
 *
 * Responsibility:
 * Pure/modular functions managing upstream dependency subscriptions, SlotBuffer
 * allocation, tracked execution scopes, and version-aware dirty checking for
 * reactive consumers (Computed, DerivedWritable, and Effect).
 *
 * Design Intent:
 * Eliminates class inheritance and duplicate dependency lifecycle management
 * across intermediate and terminal nodes in the reactive graph.
 */

import { SlotBuffer } from '@but212/atom-effect-utils';
import { FLAGS, IS_DEV, LOG_PREFIX } from '@/constants';
import type {
  Dependency,
  DependencyId,
  DependencyLink,
  SubscriberTarget,
  TrackerNode,
} from '@/types';
import { debug, isSystemError, nextSmi } from '@/utils';
import { trackingContext } from './base';

let trackingSessionEpoch = 0;

/**
 * Starts a new dependency tracking phase by advancing the tracking epoch
 * and resetting the track counter.
 */
export function startTracking(node: TrackerNode): number {
  trackingSessionEpoch = nextSmi(trackingSessionEpoch);
  const epoch = trackingSessionEpoch;
  node._trackEpoch = epoch;
  node._trackCount = 0;
  return epoch;
}

function claimExisting(
  slots: SlotBuffer<DependencyLink> | null,
  dependency: Dependency,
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

/**
 * Registers a dependency during an active tracking session.
 * Uses session-level versioning via `_lastSeenEpoch` for deduplication.
 */
export function trackDependency(
  node: TrackerNode,
  dependency: Dependency,
  notifyTarget: SubscriberTarget<unknown>
): void {
  const trackEpoch = node._trackEpoch;
  if (dependency._lastSeenEpoch === trackEpoch) return;

  if (dependency._lastSeenEpoch > trackEpoch) {
    const slots = node._depSlots;
    if (slots) {
      for (let i = 0; i < node._trackCount; i++) {
        if (slots.at(i)?.node === dependency) {
          dependency._lastSeenEpoch = trackEpoch;
          return;
        }
      }
    }
  }

  dependency._lastSeenEpoch = trackEpoch;

  const trackIndex = node._trackCount++;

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
}

/**
 * Cleans up subscriptions and state for all slots from the given index onwards.
 */
export function truncateDepsFrom(node: TrackerNode, index: number): void {
  const slots = node._depSlots;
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
 * Checks whether any upstream dependency has changed or is dirty.
 * When `deep` is true, reading computed dependencies forces re-evaluation.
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
  }

  truncateDepsFrom(node, node._trackCount);
  return result;
}

/**
 * Crawls the tracked dependency sub-graph to collect upstream errors,
 * tracking visited nodes to handle diamond dependencies.
 * @internal
 */
export function collectTrackedErrors(
  startNode: TrackerNode & { readonly id: DependencyId; _error?: Error | null },
  stopOnFirst: boolean
): Error[] {
  type ErrorWalkNode = TrackerNode & { readonly id: DependencyId; _error?: Error | null };
  const collected: Error[] = [];
  const seen = new Set<number>();

  const walk = (node: ErrorWalkNode): boolean => {
    if (seen.has(node.id)) return false;
    seen.add(node.id);

    if (node._error) {
      collected.push(node._error);
      if (stopOnFirst) return true;
    }

    const slots = node._depSlots;
    if (slots) {
      const slotsLength = slots.length;
      for (let i = 0; i < slotsLength; i++) {
        const dependency = slots.at(i)?.node;
        if (dependency?.isComputed && walk(dependency as unknown as ErrorWalkNode)) return true;
      }
    }
    return false;
  };

  walk(startNode);
  return collected;
}

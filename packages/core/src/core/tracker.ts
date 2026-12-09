/**
 * @module ReactiveTracker
 *
 * Responsibility:
 * Base abstraction managing upstream dependency subscriptions, SlotBuffer allocation,
 * and version-aware dirty tracking for reactive consumers (Computed and Effect).
 *
 * Design Intent:
 * Eliminates duplicate dependency buffer lifecycle management across intermediate
 * and terminal nodes in the reactive graph.
 */

import { SlotBuffer } from '@but212/atom-effect-utils';
import { FLAGS, IS_DEV, LOG_PREFIX } from '@/constants';
import type {
  Dependency,
  DependencyId,
  DependencyLink,
  DependencySubscriber,
  SubscriberTarget,
} from '@/types';
import { debug, generateId, isSystemError, nextSmi } from '@/utils';
import { trackingContext } from './base';

let trackingSessionEpoch = 0;

export abstract class ReactiveTracker implements DependencySubscriber {
  flags: number;
  readonly id: DependencyId = generateId();
  _depSlots: SlotBuffer<DependencyLink> | null = null;
  _hasComputedDeps = false;
  _trackEpoch: number = 0;
  _trackCount: number = 0;
  _nextEpoch: number | undefined = undefined;

  constructor(initialFlags = 0) {
    this.flags = initialFlags;
  }

  get isDisposed(): boolean {
    return (this.flags & FLAGS.DISPOSED) !== 0;
  }

  /** Lazily initializes and returns the dependency slot buffer. */
  ensureDepSlots(): SlotBuffer<DependencyLink> {
    if (!this._depSlots) {
      this._depSlots = new SlotBuffer<DependencyLink>();
    }
    return this._depSlots;
  }

  abstract addDependency(dependency: Dependency): void;

  /**
   * Starts a new dependency tracking phase by advancing the tracking epoch
   * and resetting the track counter.
   */
  startTracking(): number {
    trackingSessionEpoch = nextSmi(trackingSessionEpoch);
    const epoch = trackingSessionEpoch;
    this._trackEpoch = epoch;
    this._trackCount = 0;
    return epoch;
  }

  /**
   * Registers a dependency during an active tracking session.
   * Uses session-level versioning via `_lastSeenEpoch` for deduplication.
   */
  trackDependency(dependency: Dependency, notifyCallback: SubscriberTarget<unknown>): void {
    const trackEpoch = this._trackEpoch;
    if (dependency._lastSeenEpoch === trackEpoch) return;

    if (dependency._lastSeenEpoch > trackEpoch) {
      const slots = this._depSlots;
      if (slots) {
        for (let i = 0; i < this._trackCount; i++) {
          if (slots.at(i)?.node === dependency) {
            dependency._lastSeenEpoch = trackEpoch;
            return;
          }
        }
      }
    }

    dependency._lastSeenEpoch = trackEpoch;

    const trackIndex = this._trackCount++;

    if (!this.#claimExisting(dependency, trackIndex)) {
      const unsubscribe = dependency.subscribe(notifyCallback);
      const slots = this.ensureDepSlots();
      const occupant = slots.at(trackIndex);
      slots.setAt(trackIndex, {
        node: dependency,
        version: dependency.version,
        unsubscribeCallback: unsubscribe,
      });
      if (occupant !== null) slots.push(occupant);
    }

    if (!this._hasComputedDeps && dependency.isComputed) {
      this._hasComputedDeps = true;
    }
  }

  /**
   * Attempts to reuse an existing subscription for a dependency during re-evaluation.
   */
  #claimExisting(dependency: Dependency, trackIndex: number): boolean {
    const slots = this._depSlots;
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
   * Cleans up subscriptions and state for all slots from the given index onwards.
   */
  truncateDepsFrom(index: number): void {
    const slots = this._depSlots;
    if (!slots) {
      this._hasComputedDeps = false;
      return;
    }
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

    if (!this._hasComputedDeps) return;

    let hasComputed = false;
    const remainingLength = slots.length;
    for (let i = 0; i < remainingLength; i++) {
      if (slots.at(i)?.node.isComputed) {
        hasComputed = true;
        break;
      }
    }
    this._hasComputedDeps = hasComputed;
  }

  /**
   * Checks whether any upstream dependency has changed or is dirty.
   * When `deep` is true, reading computed dependencies forces re-evaluation.
   */
  isDepsDirty(deep = true): boolean {
    const slots = this._depSlots;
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
}

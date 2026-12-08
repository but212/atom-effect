/**
 * @module List Binding
 *
 * Responsibility:
 * Provides high-performance reactive list rendering and reconciliation for
 * jQuery collections, supporting complex data models and delegated events.
 *
 * Design Intent:
 * Orchestrates a specialized rendering pipeline (Diff -> Render -> Place)
 * while maintaining memory safety via automated lifecycle cleanup.
 */

import { effect, untracked } from '@but212/atom-effect';
import $ from 'jquery';
import { onCleanup } from '@/core/registry';
import type { ListKey, ListKeyFn, ListOptions, ReadonlyAtom } from '@/types';
import { atomEachElement } from '@/utils';
import { buildIndices } from './diff';
import {
  disposeContext,
  handleEmpty,
  type ListContext,
  placeItems,
  removeNode,
  renderItems,
} from './dom';

/** Resolves the nearest active list item's DOM element, its index, and the corresponding item. */
export function resolveEventTarget<T>(
  listContext: ListContext<T>,
  startingElement: Element,
  container: Element
): { target: Element; index: number; item: T } | null {
  let currentElement: Element | null = startingElement;
  while (currentElement && currentElement !== container) {
    const rawKey = currentElement.getAttribute('data-atom-key');
    if (rawKey !== null) {
      let index = listContext.keyToIndex.get(rawKey);
      if (index === undefined) {
        const numericKey = Number(rawKey);
        if (!Number.isNaN(numericKey)) index = listContext.keyToIndex.get(numericKey);
      }
      if (index !== undefined) {
        const snapshot = listContext.snapshots[index];
        if (snapshot) {
          return { target: currentElement, index, item: snapshot.item };
        }
      }
    }
    currentElement = currentElement.parentElement;
  }
  return null;
}

/** Stores the active list context for cleanup and replacement. */
const instances = new WeakMap<Element, ListContext<unknown>>();

/**
 * Role: List Reconciliation Engine
 * Orchestrates the full lifecycle: Empty state -> Diffing -> Rendering -> DOM placement.
 *
 * Boundary:
 * - Uses `untracked` to ensure DOM mutations don't accidentally trigger parent effects.
 * - Relies on `ListContext` for state persistence across render cycles.
 *
 * @internal
 */
function applyListBinding<T>(
  element: HTMLElement,
  source: ReadonlyAtom<T[]>,
  options: ListOptions<T>
): ListContext<T> {
  const { key, update, isEqual, empty, events, onRemove } = options;
  const containerElement = $(element);

  // 1. Lifecycle: Enforce single-binding per element by disposing old instances.
  const previousInstance = instances.get(element);
  if (previousInstance) {
    disposeContext(previousInstance);
  } else {
    // Register once per element lifecycle to avoid zombie cleanup accumulation
    onCleanup(element, () => {
      const active = instances.get(element);
      if (active) {
        disposeContext(active);
        instances.delete(element);
      }
    });
  }

  // 2. Optimization: Pre-calculate lookup strategies to minimize work inside the effect loop.
  const getKey: ListKeyFn<T> =
    typeof key === 'function'
      ? key
      : (item: T) => {
          const rawValue = item == null ? item : item[key];
          return typeof rawValue === 'string' || typeof rawValue === 'number'
            ? rawValue
            : String(rawValue);
        };

  const ctx: ListContext<T> = {
    snapshots: [],
    removingNodes: new Set<Node[]>(),
    keyToIndex: new Map<ListKey, number>(),
    $emptyElement: null,
    reactiveEffect: undefined,
    $container: containerElement,
    onRemove,
  };

  let prevItems: T[] | undefined;

  ctx.reactiveEffect = effect(() => {
    // Accessing .value establishes the reactive dependency.
    const items = source.value;
    const count = items.length;

    untracked(() => {
      if (items === prevItems) return;
      prevItems = items;

      handleEmpty(ctx, count, empty);
      if (count === 0) return;

      const isInitial = ctx.snapshots.length === 0 && ctx.removingNodes.size === 0;

      // Pipeline: Diff -> Render -> Cleanup -> Place
      const diff = buildIndices(
        ctx.snapshots,
        ctx.removingNodes,
        ctx.keyToIndex,
        items,
        count,
        getKey,
        update,
        isEqual
      );

      renderItems(diff, options, isInitial);

      // Tear down previous snapshots not claimed by any slot in the new diff
      // (e.g. duplicate-key occurrences superseded by fresh renders). Key-based
      // cleanup alone would miss them when the key still exists elsewhere.
      const claimedOldIndices = new Set<number>();
      for (const slot of diff.slots) {
        if (slot && slot.oldIndex !== -1) claimedOldIndices.add(slot.oldIndex);
      }
      for (let i = 0; i < ctx.snapshots.length; i++) {
        const snapshot = ctx.snapshots[i];
        if (snapshot && !claimedOldIndices.has(i) && !ctx.removingNodes.has(snapshot.node)) {
          removeNode(ctx, snapshot.node);
        }
      }
      placeItems(ctx, diff, options);

      // Snapshot current state and dense key-to-snapshot indices for the next O(N) diff cycle.
      ctx.snapshots = [];
      const snapshotKeyToIndex = new Map<ListKey, number>();
      for (const slot of diff.slots) {
        if (slot?.nodes) {
          if (!snapshotKeyToIndex.has(slot.key)) {
            snapshotKeyToIndex.set(slot.key, ctx.snapshots.length);
          }
          ctx.snapshots.push({ key: slot.key, item: slot.item, node: slot.nodes });
        }
      }
      ctx.keyToIndex = snapshotKeyToIndex;
    });
  });

  if (events) {
    setupEvents(ctx, events);
  }

  instances.set(element, ctx);
  return ctx;
}

$.fn.atomList = function <T>(
  this: JQuery,
  source: ReadonlyAtom<T[]>,
  options: ListOptions<T>
): JQuery {
  return atomEachElement(this, (element) => {
    applyListBinding(element, source, options);
  });
};

/**
 * Logic: Delegated Event Mapping
 * Implements efficient event listeners for list items via delegation.
 *
 * Optimization: Key-to-Snapshot Mapping
 * Uses `closest('[data-atom-key]')` to resolve the relevant item and maps it
 * back to the source data via O(1) context lookups.
 *
 * @internal
 */
function setupEvents<T>(ctx: ListContext<T>, events: NonNullable<ListOptions<T>['events']>): void {
  const containerEl = ctx.$container[0];
  if (!containerEl) return;
  for (const key in events) {
    if (!Object.hasOwn(events, key)) continue;
    const callback = events[key];
    if (!callback) continue;
    const trimmed = key.trim();
    const spaceIndex = trimmed.indexOf(' ');
    const type = spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex);
    const selector = spaceIndex === -1 ? '> *' : trimmed.slice(spaceIndex + 1).trim() || '> *';
    ctx.$container.on(
      `${type}.atomList`,
      selector,
      function (this: HTMLElement, e: JQuery.TriggeredEvent) {
        const resolved = resolveEventTarget(ctx, this, containerEl);
        if (resolved) {
          callback.call(resolved.target, resolved.item, resolved.index, e);
        }
      }
    );
  }
}

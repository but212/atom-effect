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
import { registry } from '@/core/registry';
import type { ListKey, ListKeyFn, ListOptions, ReadonlyAtom } from '@/types';
import { atomEachElement } from '@/utils';
import { buildIndices } from './diff';
import {
  cleanupNodes,
  commitRemoval,
  handleEmpty,
  type ListContext,
  placeItems,
  removeNode,
  renderItems,
} from './dom';

export { commitRemoval, type ListContext, removeNode };

interface EventBinding<T = unknown> {
  type: string;
  selector: string;
  callback: (this: Element, item: T, index: number, e: JQuery.TriggeredEvent) => void;
}

export function createListContext<T>(
  $container: JQuery,
  onRemove: (($element: JQuery) => Promise<void> | void) | undefined
): ListContext<T> {
  return {
    snapshots: [],
    removingNodes: new Set<Node[]>(),
    keyToIndex: new Map<ListKey, number>(),
    $emptyElement: null,
    reactiveEffect: undefined,
    $container,
    onRemove,
  };
}

function getIndex<T>(listContext: ListContext<T>, key: string): number | undefined {
  const index = listContext.keyToIndex.get(key);
  if (index !== undefined) return index;
  const numericKey = Number(key);
  return Number.isNaN(numericKey) ? undefined : listContext.keyToIndex.get(numericKey);
}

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
      const index = getIndex(listContext, rawKey);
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

/** Full cleanup of state and DOM references. */
function disposeContext<T>(listContext: ListContext<T>): void {
  listContext.reactiveEffect?.dispose();

  const nodes = new Set<Node[]>();
  for (const snapshot of listContext.snapshots) {
    if (snapshot.node) nodes.add(snapshot.node);
  }
  for (const pending of listContext.removingNodes) nodes.add(pending);

  for (const itemNodes of nodes) {
    cleanupNodes(itemNodes);
    for (const node of itemNodes) {
      if (node.parentNode) node.parentNode.removeChild(node);
    }
  }

  listContext.removingNodes.clear();
  listContext.snapshots = [];
  listContext.keyToIndex.clear();
  listContext.$emptyElement?.remove();
  listContext.$emptyElement = null;
  listContext.$container.off('.atomList');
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
export function applyListBinding<T>(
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
    registry.onCleanup(element, () => {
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
  const eventBindings = normalizeEvents(events);

  const ctx = createListContext<T>(containerElement, onRemove);

  let prevItems: T[] | undefined;

  ctx.reactiveEffect = effect(() => {
    // Accessing .value establishes the reactive dependency.
    const items = source.value;
    const count = items.length;

    untracked(() => {
      if (items === prevItems) return;
      prevItems = items;

      handleEmpty(ctx, count, containerElement, empty);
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

      const fragment = renderItems(diff, options, isInitial);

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
      placeItems(ctx, diff, element, options, fragment);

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

  if (eventBindings.length > 0) {
    setupEvents(ctx, containerElement, eventBindings, element);
  }

  instances.set(element, ctx);
  return ctx;
}

/**
 * Synchronizes an element's children with a reactive list source.
 *
 * When to use:
 * - Recommended for rendering dynamic collections with high-performance O(N) updates.
 * - Suitable for lists requiring complex item templates or delegated event handling.
 *
 * @param source The reactive atom containing the array of items.
 * @param options Configuration for rendering, identification, and lifecycle hooks.
 * @returns The original jQuery collection for chaining.
 *
 * @example
 * ```typescript
 * $('#todo-list').atomList(todosAtom, {
 *   key: 'id',
 *   render: (todo) => `<li class="item">${todo.text}</li>`,
 *   events: {
 *     'click .remove': (todo, index, e) => removeTodo(todo.id)
 *   }
 * });
 * ```
 */
function atomList<T>(this: JQuery, source: ReadonlyAtom<T[]>, options: ListOptions<T>): JQuery {
  return atomEachElement(this, (element) => {
    applyListBinding(element, source, options);
  });
}

/**
 * Logic: Event Normalization
 * Standardizes event strings into efficient binding tables.
 *
 * Optimization: Memory Pressure Reduction
 * Uses manual string slicing instead of Regex to minimize memory allocations
 * in the hot path of binding initialization.
 *
 * @internal
 */
function normalizeEvents<T>(events: ListOptions<T>['events']): EventBinding<T>[] {
  return Object.entries(events || {}).map(([key, callback]) => {
    const trimmed = key.trim();
    const spaceIndex = trimmed.indexOf(' ');
    const type = spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex);
    const selector = spaceIndex === -1 ? '> *' : trimmed.slice(spaceIndex + 1).trim() || '> *';
    return {
      type,
      selector,
      callback,
    };
  });
}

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
function setupEvents<T>(
  ctx: ListContext<T>,
  $container: JQuery,
  bindings: EventBinding<T>[],
  containerEl: HTMLElement
): void {
  for (const { type, selector, callback } of bindings) {
    $container.on(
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

$.fn.atomList = atomList;

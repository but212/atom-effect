/**
 * @module List Binding
 *
 * Responsibility:
 * Provides high-performance reactive list rendering, multi-pass O(N)
 * reconciliation, DOM mutation orchestration, and delegated event handling
 * for jQuery collections.
 *
 * Design Intent:
 * Orchestrates a specialized rendering pipeline (Diff -> Render -> Place)
 * with Fast-Forward Head/Tail diffing and "Cold Start" HTML string injection
 * while maintaining memory safety via automated lifecycle cleanup.
 */

import { type EffectObject, effect, isPromise, untracked } from '@but212/atom-effect';
import { shallowEqual } from '@but212/atom-effect-utils';
import $ from 'jquery';
import { debug } from '@/debug';
import { cleanupDescendants, cleanupTree, onCleanup } from '@/registry';
import { sanitizeHtml } from '@/sanitize';
import type { ListKey, ListKeyFn, ListOptions, ReadonlyAtom } from '@/types';

interface ListSnapshot<T> {
  key: ListKey;
  item: T;
  /** The actual raw DOM nodes representing this item. */
  node: Node[];
}

const ItemState = {
  Unchanged: 0,
  Existing: 1,
  New: 2,
  ForceReplace: 3,
} as const;

type ItemState = (typeof ItemState)[keyof typeof ItemState];

interface DiffSlot<T> {
  key: ListKey;
  item: T;
  state: ItemState;
  oldIndex: number;
  targetIndex: number;
  nodes: Node[] | undefined;
  oldNodes?: Node[] | undefined;
}

interface PreparedDiff<T> {
  slots: DiffSlot<T>[];
  toRender: DiffSlot<T>[];
}

export interface ListContext<T> {
  snapshots: ListSnapshot<T>[];
  readonly removingNodes: Set<Node[]>;
  keyToIndex: Map<ListKey, number>;
  $emptyElement: JQuery<Element> | null;
  reactiveEffect: EffectObject | undefined;
  readonly $container: JQuery;
  readonly onRemove: (($element: JQuery) => Promise<void> | void) | undefined;
}

/**
 * Generates a reconciliation plan between the previous and next state of a list.
 *
 * Optimization: Multi-pass O(N)
 * Uses head/tail fast-forward passes to achieve O(1) performance for common
 * append/prepend operations.
 */
function buildIndices<T>(
  snapshots: ListSnapshot<T>[],
  oldIndexMap: Map<ListKey, number>,
  items: T[],
  itemCount: number,
  getKey: ListKeyFn<T>,
  update: ListOptions<T>['update'],
  isEqual: ListOptions<T>['isEqual']
): PreparedDiff<T> {
  const previousLength = snapshots.length;
  const seenKeys = new Set<ListKey>();
  const isEqualFunction = isEqual || shallowEqual;

  let startIndex = 0;
  let oldEndIndex = previousLength - 1;
  let newEndIndex = itemCount - 1;

  const slots: DiffSlot<T>[] = new Array(itemCount);
  const toRender: DiffSlot<T>[] = [];

  const tryMatchUnchanged = (oldIndex: number, newIndex: number): boolean => {
    const item = items[newIndex];
    if (item === undefined) return false;
    const itemKey = getKey(item, newIndex);
    if (seenKeys.has(itemKey)) return false;
    const previousSnapshot = snapshots[oldIndex];
    if (
      !previousSnapshot ||
      previousSnapshot.key !== itemKey ||
      !isEqualFunction(previousSnapshot.item, item)
    ) {
      return false;
    }

    slots[newIndex] = {
      key: itemKey,
      item,
      state: ItemState.Unchanged,
      oldIndex,
      targetIndex: newIndex,
      nodes: previousSnapshot.node,
    };
    seenKeys.add(itemKey);
    return true;
  };

  // Logic: PASS 1 — Head Fast-Forward
  while (startIndex <= oldEndIndex && startIndex <= newEndIndex) {
    if (!tryMatchUnchanged(startIndex, startIndex)) break;
    startIndex++;
  }

  // Logic: PASS 2 — Tail Fast-Forward
  while (oldEndIndex >= startIndex && newEndIndex >= startIndex) {
    if (!tryMatchUnchanged(oldEndIndex, newEndIndex)) break;
    newEndIndex--;
    oldEndIndex--;
  }

  // Logic: PASS 3 — Middle-Range Reconciliation
  for (let i = startIndex; i <= newEndIndex; i++) {
    const item = items[i];
    if (item === undefined) continue;
    const itemKey = getKey(item, i);

    // A duplicate renders fresh without claiming the key or a previous snapshot.
    let previousIndex: number | undefined;
    if (seenKeys.has(itemKey)) {
      debug.warn('[atom-list]', `Duplicate key "${itemKey}" at index ${i}.`);
    } else {
      seenKeys.add(itemKey);
      previousIndex = oldIndexMap.get(itemKey);
    }

    const previousSnapshot = previousIndex === undefined ? undefined : snapshots[previousIndex];
    if (previousIndex === undefined) {
      const slot: DiffSlot<T> = {
        key: itemKey,
        item,
        state: ItemState.New,
        oldIndex: -1,
        targetIndex: i,
        nodes: undefined,
      };
      slots[i] = slot;
      toRender.push(slot);
    } else {
      if (!previousSnapshot) continue;
      const shouldForceReplace = !update && !isEqualFunction(previousSnapshot.item, item);
      const slot: DiffSlot<T> = {
        key: itemKey,
        item,
        state: shouldForceReplace ? ItemState.ForceReplace : ItemState.Existing,
        oldIndex: previousIndex,
        targetIndex: i,
        nodes: previousSnapshot.node,
      };
      slots[i] = slot;
      if (shouldForceReplace) toRender.push(slot);
    }
  }

  return { slots, toRender };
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
    for (const node of itemNodes) {
      cleanupTree(node);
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

/** Marks an item's nodes as "in transit" and starts the removal lifecycle. */
function removeNode<T>(listContext: ListContext<T>, nodes: Node[]): void {
  for (let i = 0; i < nodes.length; i++) {
    const element = nodes[i];
    if (element instanceof Element) element.removeAttribute('data-atom-key');
  }
  listContext.removingNodes.add(nodes);
  const $element = $(nodes as HTMLElement[]);
  const removalResult = listContext.onRemove?.($element);

  if (isPromise(removalResult)) {
    const commit = () => commitRemoval(listContext, nodes);
    removalResult.then(commit, commit);
  } else {
    commitRemoval(listContext, nodes);
  }
}

/** Finalizes DOM removal and state cleanup. */
function commitRemoval<T>(listContext: ListContext<T>, nodes: Node[]): void {
  try {
    if (listContext.reactiveEffect?.isDisposed) return;

    // Re-bind backstop: if any of these exact nodes was re-bound live while the
    // async removal was pending (re-carrying data-atom-key), do NOT tear it down.
    for (let i = 0; i < nodes.length; i++) {
      const element = nodes[i];
      if (element instanceof Element && element.hasAttribute('data-atom-key')) return;
    }

    const container = listContext.$container[0];
    for (const node of nodes) {
      cleanupTree(node);
      const parent = node.parentNode;
      // A list still owns its children while detached from the document.
      if (parent && (parent === container || node.isConnected)) parent.removeChild(node);
    }
  } finally {
    listContext.removingNodes.delete(nodes);
  }
}

const HTML_OPENING_TAG_REGEXP = /^\s*<([a-zA-Z][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/;
const QUOTED_ATTR_VALUE_REGEXP = /"[^"]*"|'[^']*'/g;
const DATA_ATOM_KEY_ATTR_REGEXP = /(?:\s|"|')data-atom-key(?:\s*=|\s|\/|$)/i;
const HTML_ESCAPE_REGEXP = /[&"'<>]/g;
const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '"': '&quot;',
  "'": '&#39;',
  '<': '&lt;',
  '>': '&gt;',
};

/** Injects 'data-atom-key' attribute directly into an HTML string's root element. */
export function injectKeyToHtml(html: string, key: string): string {
  const match = html.match(HTML_OPENING_TAG_REGEXP);
  if (!match) return html;

  const existingAttrs = (match[2] ?? '').replace(QUOTED_ATTR_VALUE_REGEXP, '""');
  if (DATA_ATOM_KEY_ATTR_REGEXP.test(existingAttrs)) return html;

  const insertIndex = html.indexOf(match[1] ?? '', match.index ?? 0) + (match[1]?.length ?? 0);
  const escapedKey = key.replace(HTML_ESCAPE_REGEXP, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
  return `${html.slice(0, insertIndex)} data-atom-key="${escapedKey}"${html.slice(insertIndex)}`;
}

/** Swaps old DOM nodes with new DOM nodes in place and cleans up reactive resources. */
function replaceDomNodes(oldNodes: Node[], newNodes: Node[]): void {
  for (const node of oldNodes) cleanupTree(node);
  const firstPreviousNode = oldNodes[0];
  if (firstPreviousNode?.parentNode) {
    const parent = firstPreviousNode.parentNode;
    for (let i = 0; i < newNodes.length; i++) {
      const element = newNodes[i];
      if (element) parent.insertBefore(element, firstPreviousNode);
    }
  }
  for (let i = 0; i < oldNodes.length; i++) {
    const element = oldNodes[i];
    if (element?.parentNode) {
      element.parentNode.removeChild(element);
    }
  }
}

/**
 * Extracts raw Nodes from a render result or empty placeholder source.
 * Performance: Bypasses jQuery wrapper allocation.
 */
function getElements(elementSource: unknown, cloneFragments = false): Node[] {
  if (typeof elementSource === 'string') {
    return $.parseHTML(elementSource) || [];
  }
  if (elementSource instanceof DocumentFragment) {
    const source = cloneFragments
      ? (elementSource.cloneNode(true) as DocumentFragment)
      : elementSource;
    return Array.from(source.childNodes);
  }
  if (elementSource instanceof Node) {
    return [elementSource];
  }
  if (typeof elementSource === 'object' && elementSource !== null && 'length' in elementSource) {
    return Array.from(elementSource as ArrayLike<Node>);
  }
  return [];
}

/**
 * Logic: State Transition
 * Resets the container or renders an empty placeholder.
 */
function handleEmpty<T>(
  ctx: ListContext<T>,
  itemCount: number,
  empty: ListOptions<T>['empty']
): void {
  if (ctx.$emptyElement && itemCount > 0) {
    ctx.$emptyElement.remove();
    ctx.$emptyElement = null;
  }
  if (itemCount !== 0) return;
  // Already empty: the placeholder is showing and there are no item nodes to clear.
  if (ctx.$emptyElement) return;

  const { onRemove, snapshots, $container } = ctx;

  if (onRemove) {
    for (const listSnapshot of snapshots) {
      removeNode(ctx, listSnapshot.node);
    }
  } else {
    const container = $container[0];
    for (const listSnapshot of snapshots) {
      for (const node of listSnapshot.node) {
        if (node.parentNode !== container) cleanupTree(node);
      }
    }
    if (container) {
      cleanupDescendants(container);
      container.replaceChildren();
    }
  }

  if (empty) {
    const source = typeof empty === 'string' ? sanitizeHtml(empty) : empty;
    const nodes = getElements(source, true);
    if (nodes.length > 0 || typeof empty !== 'string') {
      ctx.$emptyElement = $(nodes as Element[]).appendTo($container);
    }
  }

  ctx.keyToIndex.clear();
  ctx.snapshots = [];
}

/**
 * Role: Template Processor
 * Transforms data items into DOM nodes or sanitized HTML strings.
 */
function renderItems<T>(diff: PreparedDiff<T>, options: ListOptions<T>, isInitial: boolean): void {
  const { toRender } = diff;
  const renderCount = toRender.length;
  if (renderCount === 0) return;

  const rendered: unknown[] = new Array(renderCount);
  let allStrings = true;
  let allInjected = true;
  for (let i = 0; i < renderCount; i++) {
    const slot = toRender[i];
    if (!slot) continue;
    const res = options.render(slot.item, slot.targetIndex);
    if (typeof res === 'string') {
      const sanitizedResult = sanitizeHtml(res);
      const injected = injectKeyToHtml(sanitizedResult, String(slot.key));
      if (injected === sanitizedResult) allInjected = false;
      rendered[i] = injected;
    } else {
      allStrings = false;
      rendered[i] = res;
    }
  }

  if (isInitial && allStrings && allInjected && !options.events) {
    const template = document.createElement('template');
    template.innerHTML = (rendered as string[]).join('');
    const children = template.content.children;
    if (children.length === renderCount && template.content.childNodes.length === renderCount) {
      for (let i = 0; i < renderCount; i++) {
        const slot = toRender[i];
        const node = children[i];
        if (slot && node) slot.nodes = [node];
      }
      return;
    }
  }

  for (let i = 0; i < renderCount; i++) {
    const slot = toRender[i];
    const elementSource = rendered[i];
    if (!slot || elementSource === undefined) continue;

    const nodes = getElements(elementSource);

    // Fallback: Ensure data-atom-key is set on all Element nodes
    for (const element of nodes) {
      if (element instanceof Element) {
        if (!element.hasAttribute('data-atom-key')) {
          element.setAttribute('data-atom-key', String(slot.key));
        }
      }
    }

    if (slot.state === ItemState.ForceReplace) {
      slot.oldNodes = slot.nodes;
    }
    slot.nodes = nodes;
  }
}

/**
 * Logic: Dual-path Synchronization
 * Positions items in the DOM and executes lifecycle callbacks.
 */
function placeItems<T>(
  ctx: ListContext<T>,
  diff: PreparedDiff<T>,
  options: ListOptions<T>,
  isInitial: boolean
): void {
  const container = ctx.$container[0];
  if (!container) return;
  const { slots } = diff;
  const count = slots.length;

  // Swap ForceReplace nodes before reordering
  for (const slot of slots) {
    if (slot && slot.state === ItemState.ForceReplace && slot.oldNodes && slot.nodes) {
      replaceDomNodes(slot.oldNodes, slot.nodes);
    }
  }

  if (isInitial) {
    const documentFragment = document.createDocumentFragment();
    for (const slot of slots) {
      if (slot?.nodes) {
        for (let j = 0; j < slot.nodes.length; j++) {
          const element = slot.nodes[j];
          if (element) documentFragment.appendChild(element);
        }
      }
    }
    cleanupDescendants(container);
    container.replaceChildren(documentFragment);
  } else {
    let next: Node | null = null;
    let minimumIndex = Infinity;
    for (let i = count - 1; i >= 0; i--) {
      const slot = slots[i];
      if (!slot) continue;
      const oldIndex = slot.oldIndex;
      const node = slot.nodes;
      if (!node) continue;

      const first = node[0];
      if (first) {
        if (oldIndex !== -1 && oldIndex < minimumIndex && first.parentNode === container) {
          minimumIndex = oldIndex;
        } else {
          for (let j = 0; j < node.length; j++) {
            const element = node[j];
            if (element) container.insertBefore(element, next);
          }
        }
        next = first;
      }
    }
  }

  // Commit snapshots and key index before bind/onAdd callbacks so delegated
  // events triggered synchronously inside lifecycle hooks resolve immediately.
  ctx.snapshots = [];
  const snapshotKeyToIndex = new Map<ListKey, number>();
  for (const slot of slots) {
    if (slot?.nodes) {
      if (!snapshotKeyToIndex.has(slot.key)) {
        snapshotKeyToIndex.set(slot.key, ctx.snapshots.length);
      }
      ctx.snapshots.push({ key: slot.key, item: slot.item, node: slot.nodes });
    }
  }
  ctx.keyToIndex = snapshotKeyToIndex;

  const { onAdd, bind, update } = options;

  for (let i = 0; i < count; i++) {
    const slot = slots[i];
    if (!slot) continue;
    const { state, nodes: node, item } = slot;
    if (state === ItemState.Unchanged || !node) continue;

    if (bind || onAdd || (state === ItemState.Existing && update)) {
      const $node = $(node as HTMLElement[]);
      switch (state) {
        case ItemState.Existing:
          if (update) update($node, item, i);
          break;
        case ItemState.New:
        case ItemState.ForceReplace:
          if (bind) bind($node, item, i);
          if (onAdd) {
            onAdd($node);
            debug.domUpdated('[atom-list]', $node, 'list.add', item);
          }
          break;
      }
    }
  }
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
      let index = listContext.keyToIndex.get(rawKey);
      if (index === undefined) {
        const numericKey = Number(rawKey);
        if (rawKey !== '' && String(numericKey) === rawKey) {
          index = listContext.keyToIndex.get(numericKey);
        }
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
export function applyListBinding<T>(
  element: HTMLElement,
  source: ReadonlyAtom<T[]>,
  options: ListOptions<T>
): void {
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

  if (events) {
    setupEvents(ctx, events);
  }
  instances.set(element, ctx);

  ctx.reactiveEffect = effect(() => {
    // Accessing .value establishes the reactive dependency.
    const items = source.value;
    const count = items.length;

    untracked(() => {
      if (items === prevItems) return;

      handleEmpty(ctx, count, empty);
      if (count === 0) {
        prevItems = items;
        return;
      }

      const isInitial = ctx.snapshots.length === 0 && ctx.removingNodes.size === 0;

      // Pipeline: Diff -> Render -> Cleanup -> Place
      const diff = buildIndices(
        ctx.snapshots,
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
      placeItems(ctx, diff, options, isInitial);
      prevItems = items;
    });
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

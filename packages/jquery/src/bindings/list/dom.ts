/**
 * @module List DOM Orchestrator
 *
 * Responsibility:
 * Orchestrates the physical DOM mutations, sanitization, and lifecycle callback
 * execution for the reactive list binding.
 *
 * Design Intent:
 * Minimizes DOM churn and memory pressure by combining "Cold Start" HTML string
 * injection with a multi-pass reconciliation algorithm for updates.
 */

import type { EffectObject } from '@but212/atom-effect';
import $ from 'jquery';
import { SYSTEM_LIST } from '@/constants';
import { registry } from '@/core/registry';
import type { ListKey, ListOptions } from '@/types';
import { debug } from '@/utils/debug';
import { sanitizeHtml } from '@/utils/sanitize';
import { ItemState, type ListSnapshot, type PreparedDiff } from './diff';

export interface ListContext<T> {
  snapshots: ListSnapshot<T>[];
  readonly removingNodes: Set<Node[]>;
  keyToIndex: Map<ListKey, number>;
  $emptyElement: JQuery<Element> | null;
  reactiveEffect: EffectObject | undefined;
  readonly $container: JQuery;
  readonly onRemove: (($element: JQuery) => Promise<void> | void) | undefined;
}

export function cleanupNodes(nodes: Node[]): void {
  for (let i = 0; i < nodes.length; i++) {
    const element = nodes[i];
    if (element) registry.cleanupTree(element);
  }
}

/** Marks an item's nodes as "in transit" and starts the removal lifecycle. */
export function removeNode<T>(listContext: ListContext<T>, nodes: Node[]): void {
  for (let i = 0; i < nodes.length; i++) {
    const element = nodes[i];
    if (element instanceof Element) element.removeAttribute('data-atom-key');
  }
  listContext.removingNodes.add(nodes);
  const $element = $(nodes as HTMLElement[]);
  const removalResult = listContext.onRemove?.($element);

  if (removalResult instanceof Promise) {
    const commit = () => commitRemoval(listContext, nodes);
    removalResult.then(commit, commit);
  } else {
    commitRemoval(listContext, nodes);
  }
}

/** Finalizes DOM removal and state cleanup. */
export function commitRemoval<T>(listContext: ListContext<T>, nodes: Node[]): void {
  try {
    if (listContext.reactiveEffect?.isDisposed) return;

    // Re-bind backstop: if any of these exact nodes was re-bound live while the
    // async removal was pending (re-carrying data-atom-key), do NOT tear it down.
    for (let i = 0; i < nodes.length; i++) {
      const element = nodes[i];
      if (element instanceof Element && element.hasAttribute('data-atom-key')) return;
    }

    cleanupNodes(nodes);

    const container = listContext.$container[0];
    for (const node of nodes) {
      const parent = node.parentNode;
      // A list still owns its children while detached from the document.
      if (parent && (parent === container || node.isConnected)) parent.removeChild(node);
    }
  } finally {
    listContext.removingNodes.delete(nodes);
  }
}

const HTML_TAG_START_REGEXP = /^\s*<([a-zA-Z][^\s/>]*)/;

/** Injects 'data-atom-key' attribute directly into an HTML string's root element. */
export function injectKeyToHtml(html: string, key: string): string {
  const match = html.match(HTML_TAG_START_REGEXP);
  if (!match) return html;

  const insertIndex = match[0].length;
  const escapedKey = key
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `${html.slice(0, insertIndex)} data-atom-key="${escapedKey}"${html.slice(insertIndex)}`;
}

/** Swaps old DOM nodes with new DOM nodes in place and cleans up reactive resources. */
function replaceDomNodes(oldNodes: Node[], newNodes: Node[]): void {
  cleanupNodes(oldNodes);
  const firstPreviousNode = oldNodes[0];
  if (firstPreviousNode?.parentNode) {
    const parent = firstPreviousNode.parentNode;
    for (let i = 0; i < newNodes.length; i++) {
      const element = newNodes[i];
      if (element) parent.insertBefore(element, firstPreviousNode);
    }
    for (let i = 0; i < oldNodes.length; i++) {
      const element = oldNodes[i];
      if (element?.parentNode) {
        element.parentNode.removeChild(element);
      }
    }
  }
}

/**
 * Extracts raw Nodes from a render result.
 * Performance: Bypasses jQuery wrapper allocation.
 */
function getElements(elementSource: unknown): Node[] {
  if (typeof elementSource === 'string') {
    return $.parseHTML(elementSource) || [];
  }
  if (elementSource instanceof $) {
    return (elementSource as JQuery).get();
  }
  if (elementSource instanceof DocumentFragment) {
    return Array.from(elementSource.childNodes);
  }
  if (elementSource instanceof Node) {
    return [elementSource];
  }
  return [];
}

/**
 * Optimization: Zero-allocation
 * Inserts elements before a reference node while avoiding unnecessary array
 * allocations for jQuery collections.
 */
function insertOrAppend(
  nodes: Node[] | undefined,
  nextNode: Node | null,
  container: Element
): void {
  if (!nodes) return;
  for (let i = 0; i < nodes.length; i++) {
    const element = nodes[i];
    if (element) container.insertBefore(element, nextNode);
  }
}

/**
 * Logic: State Transition
 * Resets the container or renders an empty placeholder.
 */
export function handleEmpty<T>(
  ctx: ListContext<T>,
  itemCount: number,
  $container: JQuery,
  empty: ListOptions<T>['empty']
): void {
  if (ctx.$emptyElement && itemCount > 0) {
    ctx.$emptyElement.remove();
    ctx.$emptyElement = null;
  }
  if (itemCount !== 0) return;
  // Already empty: the placeholder is showing and there are no item nodes to clear.
  if (ctx.$emptyElement) return;

  const { onRemove, snapshots } = ctx;

  if (onRemove) {
    for (const listSnapshot of snapshots) {
      removeNode(ctx, listSnapshot.node);
    }
  } else {
    $container.empty();
  }

  if (empty && !ctx.$emptyElement) {
    if (typeof empty === 'string') {
      const parsed = $.parseHTML(sanitizeHtml(empty));
      if (parsed) {
        ctx.$emptyElement = $(parsed as Element | ArrayLike<Element>).appendTo($container);
      }
    } else if (empty instanceof DocumentFragment) {
      const cloned = empty.cloneNode(true) as DocumentFragment;
      const childNodes = Array.from(cloned.childNodes);
      ctx.$emptyElement = $(childNodes as Element[]).appendTo($container);
    } else {
      ctx.$emptyElement = $(empty as Element | ArrayLike<Element> | JQuery<Element>).appendTo(
        $container
      );
    }
  }

  ctx.keyToIndex.clear();
  ctx.snapshots = [];
}

/**
 * Role: Template Processor
 * Transforms data items into DOM nodes or sanitized HTML strings.
 */
export function renderItems<T>(
  diff: PreparedDiff<T>,
  options: ListOptions<T>,
  isInitial: boolean
): Node[] | null {
  const { toRender } = diff;
  const renderCount = toRender.length;
  if (renderCount === 0) return null;

  const results = toRender.map((entry) => options.render(entry.item, entry.targetIndex));

  const hasStrings = results.some((result) => typeof result === 'string');
  const sanitized = hasStrings
    ? results.map((result, i) => {
        const slot = toRender[i];
        const sanitizedResult = typeof result === 'string' ? sanitizeHtml(result) : result;
        if (typeof sanitizedResult === 'string' && slot) {
          return injectKeyToHtml(sanitizedResult, String(slot.key));
        }
        return sanitizedResult;
      })
    : results;

  if (isInitial && sanitized.every((element) => typeof element === 'string') && !options.events) {
    const allNodes = $.parseHTML(sanitized.join(''));
    if (
      allNodes &&
      allNodes.length === renderCount &&
      allNodes.every(
        (node, i) =>
          node.nodeType === 1 &&
          (node as Element).getAttribute('data-atom-key') === String(toRender[i]?.key)
      )
    ) {
      return allNodes;
    }
  }

  for (let i = 0; i < renderCount; i++) {
    const slot = toRender[i];
    const elementSource = sanitized[i];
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

  return null;
}

/** Runs the bind/onAdd lifecycle for a newly mounted item. */
function mountItem<T>($node: JQuery, item: T, index: number, options: ListOptions<T>): void {
  const { bind, onAdd } = options;
  if (bind) bind($node, item, index);
  if (onAdd) {
    onAdd($node);
    debug.domUpdated(SYSTEM_LIST.PREFIX, $node, 'list.add', item);
  }
}

/**
 * Logic: Dual-path Synchronization
 * Positions items in the DOM and executes lifecycle callbacks.
 */
export function placeItems<T>(
  ctx: ListContext<T>,
  diff: PreparedDiff<T>,
  container: Element,
  options: ListOptions<T>,
  coldStartNodes: Node[] | null
): void {
  const { slots } = diff;
  const count = slots.length;

  if (coldStartNodes) {
    // Fragments are pre-sanitized upstream (sanitizeHtml + injectKeyToHtml in
    // renderItems); coldStartNodes were already parsed in renderItems without a second $.parseHTML pass.
    const parsedFragment = document.createDocumentFragment();
    for (const node of coldStartNodes) {
      if (node) parsedFragment.appendChild(node);
    }
    container.replaceChildren(parsedFragment);
    let element = container.firstElementChild;
    const { bind, onAdd } = options;

    for (let i = 0; i < count; i++) {
      if (!element) break;
      const slot = slots[i];
      if (!slot) continue;
      const { item } = slot;

      slot.nodes = [element];
      slot.state = ItemState.Existing;

      // Lazy wrapping: JQuery wrapper only allocated if callback exists
      if (bind || onAdd) mountItem($(element as HTMLElement), item, i, options);
      element = element.nextElementSibling;
    }
    return;
  }

  // Swap ForceReplace nodes before reordering
  for (const slot of slots) {
    if (slot && slot.state === ItemState.ForceReplace && slot.oldNodes && slot.nodes) {
      replaceDomNodes(slot.oldNodes, slot.nodes);
    }
  }

  if (ctx.snapshots.length === 0 && ctx.removingNodes.size === 0) {
    const documentFragment = document.createDocumentFragment();
    for (const slot of slots) {
      if (slot?.nodes) {
        for (let j = 0; j < slot.nodes.length; j++) {
          const element = slot.nodes[j];
          if (element) documentFragment.appendChild(element);
        }
      }
    }
    container.innerHTML = '';
    container.appendChild(documentFragment);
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
          insertOrAppend(node, next, container);
        }
        next = first;
      }
    }
  }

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
          mountItem($node, item, i, options);
          break;
      }
    }
  }
}

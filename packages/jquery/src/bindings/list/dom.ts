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
import { cleanupTree } from '@/core/registry';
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

/** Full cleanup of state and DOM references. */
export function disposeContext<T>(listContext: ListContext<T>): void {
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

const HTML_TAG_START_REGEXP = /^\s*<([a-zA-Z][^\s/>]*)/;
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
  const match = html.match(HTML_TAG_START_REGEXP);
  if (!match) return html;

  const insertIndex = match[0].length;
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
    for (let i = 0; i < oldNodes.length; i++) {
      const element = oldNodes[i];
      if (element?.parentNode) {
        element.parentNode.removeChild(element);
      }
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
export function handleEmpty<T>(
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
    $container.empty();
  }

  if (empty && !ctx.$emptyElement) {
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
export function renderItems<T>(
  diff: PreparedDiff<T>,
  options: ListOptions<T>,
  isInitial: boolean
): void {
  const { toRender } = diff;
  const renderCount = toRender.length;
  if (renderCount === 0) return;

  const results: unknown[] = new Array(renderCount);
  let hasStrings = false;
  for (let i = 0; i < renderCount; i++) {
    const entry = toRender[i];
    if (!entry) continue;
    const res = options.render(entry.item, entry.targetIndex);
    results[i] = res;
    if (!hasStrings && typeof res === 'string') hasStrings = true;
  }

  let allStrings = true;
  let allInjected = true;
  const sanitized: unknown[] = hasStrings ? new Array(renderCount) : results;
  if (hasStrings) {
    for (let i = 0; i < renderCount; i++) {
      const result = results[i];
      if (typeof result === 'string') {
        const sanitizedResult = sanitizeHtml(result);
        const slot = toRender[i];
        if (slot) {
          const injected = injectKeyToHtml(sanitizedResult, String(slot.key));
          if (injected === sanitizedResult) allInjected = false;
          sanitized[i] = injected;
        } else {
          sanitized[i] = sanitizedResult;
          allInjected = false;
        }
      } else {
        allStrings = false;
        sanitized[i] = result;
      }
    }
  } else {
    allStrings = false;
  }

  if (isInitial && allStrings && allInjected && !options.events) {
    const template = document.createElement('template');
    template.innerHTML = (sanitized as string[]).join('');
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
}

/**
 * Logic: Dual-path Synchronization
 * Positions items in the DOM and executes lifecycle callbacks.
 */
export function placeItems<T>(
  ctx: ListContext<T>,
  diff: PreparedDiff<T>,
  options: ListOptions<T>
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

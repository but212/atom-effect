/**
 * @module AEJShadowTraversal
 *
 * Responsibility:
 * Open/Closed Shadow DOM host marking, shadow-chain registration, and
 * marker-guided recursive subtree cleanup.
 */

import { getNodeType, getRootNode, isNodeConnected, nodeContains, queryElement } from '@/utils';
import {
  ensureNodeState,
  getNodeState,
  hasBind,
  MARK_BOUND,
  MARK_SHADOW,
  safeMark,
} from './cleanup-store';

// HTML's built-in attachShadow() hosts; autonomous custom elements are also eligible.
export const SHADOW_HOST_TAGS = new Set([
  'article',
  'aside',
  'blockquote',
  'body',
  'div',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'main',
  'nav',
  'p',
  'section',
  'span',
]);

const pendingShadowMarkers = new Set<Element>();

/** @internal */
export function isShadowRoot(node: Node): node is ShadowRoot {
  return getNodeType(node) === 11 && 'host' in node;
}

/** @internal */
export function containsIncludingShadow(ancestor: Node, node: Node): boolean {
  let current = node;
  while (!nodeContains(ancestor, current)) {
    const root = getRootNode(current);
    if (!isShadowRoot(root)) return false;
    current = root.host;
  }
  return true;
}

/** @internal */
export function getShadow(host: Element): ShadowRoot | null {
  return host.shadowRoot ?? getNodeState(host)?.shadowRoot ?? null;
}

function markHost(host: Element): void {
  if (pendingShadowMarkers.has(host)) return;
  if (isNodeConnected(host)) {
    safeMark(host, MARK_SHADOW, () => hasBind(host) || Boolean(getShadow(host)));
    return;
  }

  // The browser rejects attributes on a newly constructed custom element after its constructor returns.
  pendingShadowMarkers.add(host);
  queueMicrotask(() => {
    pendingShadowMarkers.delete(host);
    safeMark(host, MARK_SHADOW, () => hasBind(host) || Boolean(getShadow(host)));
  });
}

/** @internal */
export function registerShadowChain(initialRoot: Node): void {
  for (let root = initialRoot; isShadowRoot(root); root = getRootNode(root.host)) {
    const host = root.host;
    if (getShadow(host) !== root || !host.classList.contains(MARK_SHADOW)) {
      ensureNodeState(host).shadowRoot = root;
      markHost(host);
    }
  }
}

function hasPendingShadowMarkerDescendant(element: Element): boolean {
  for (const host of pendingShadowMarkers) {
    if (nodeContains(element, host)) return true;
  }
  return false;
}

/** @internal */
export function hasManagedShadowOrDescendant(
  element: Element,
  isObservedRoot: (node: Node) => boolean
): boolean {
  const state = getNodeState(element);
  return Boolean(
    state?.tasks !== undefined ||
      state?.shadowRoot ||
      isObservedRoot(element) ||
      queryElement(element, `.${MARK_BOUND}, .${MARK_SHADOW}`) ||
      hasPendingShadowMarkerDescendant(element)
  );
}

/**
 * Efficiently cleans up reactive bindings within a DOM subtree.
 * @internal
 */
export function cleanupDescendants(
  root: Element | DocumentFragment | ShadowRoot,
  onDisposeNode: (node: Node) => void
): void {
  const isElementRoot = getNodeType(root) === 1;
  let boundNodes: Element[];
  let shadowNodes: Element[];

  if (isElementRoot) {
    const element = root as Element;
    const boundCol = element.getElementsByClassName(MARK_BOUND);
    const shadowCol = element.getElementsByClassName(MARK_SHADOW);
    if (pendingShadowMarkers.size === 0 && boundCol.length === 0 && shadowCol.length === 0) {
      return;
    }
    boundNodes = boundCol.length > 0 ? Array.from(boundCol) : [];
    shadowNodes = shadowCol.length > 0 ? Array.from(shadowCol) : [];
  } else {
    if (pendingShadowMarkers.size === 0 && !root.querySelector(`.${MARK_BOUND}, .${MARK_SHADOW}`)) {
      return;
    }
    boundNodes = Array.from(root.querySelectorAll(`.${MARK_BOUND}`));
    shadowNodes = Array.from(root.querySelectorAll(`.${MARK_SHADOW}`));
  }

  for (let i = 0; i < boundNodes.length; i++) {
    const hostElement = boundNodes[i];
    if (hostElement) {
      onDisposeNode(hostElement);
    }
  }

  // Instead of a full-tree walk, we jump directly to hosts known to possess
  // managed ShadowRoots to perform recursive cleanup.
  let shadowHosts: Iterable<Element> = shadowNodes;
  if (pendingShadowMarkers.size > 0) {
    const hosts = new Set(shadowNodes);
    for (const host of pendingShadowMarkers) {
      if (host !== root && nodeContains(root, host)) hosts.add(host);
    }
    shadowHosts = hosts;
  }
  for (const host of shadowHosts) {
    const shadowRoot = getShadow(host);
    if (shadowRoot) {
      cleanupTree(shadowRoot, onDisposeNode);
    }
  }
}

/**
 * Performs a deep recursive cleanup of a node and all its internal subtrees (including Shadow DOM).
 * @internal
 */
export function cleanupTree(node: Node, onDisposeNode: (node: Node) => void): void {
  const nodeType = getNodeType(node);
  if (nodeType === 1 || nodeType === 11) {
    const root = node as Element | DocumentFragment | ShadowRoot;
    cleanupDescendants(root, onDisposeNode);

    // Shadow DOM trees must be cleaned recursively as they are
    // isolated from standard query selectors.
    if (nodeType === 1) {
      const shadowRoot = getShadow(node as Element);
      if (shadowRoot) {
        cleanupTree(shadowRoot, onDisposeNode);
      }
    }
  }
  onDisposeNode(node);
}

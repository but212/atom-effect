/**
 * @module AEJNodeCleanup
 *
 * Responsibility:
 * WeakMap-backed per-element cleanup task storage, Open/Closed Shadow DOM host
 * tracking, marker-guided subtree cleanup, and shadow-piercing candidate matching.
 */

import {
  getLocalName,
  getNodeType,
  getParentNode,
  getRootNode,
  isNodeConnected,
  nodeContains,
  queryElement,
  safeAddClass,
} from '@/utils';

export type CleanupTask = () => void;

/** Marker class used to identify elements with active reactive bindings. */
const MARK_BOUND = '_aes-bound';
/** Marker class used to identify elements hosting managed ShadowRoots. */
const MARK_SHADOW = '_aes-has-shadow';

// HTML's built-in attachShadow() hosts; autonomous custom elements are also eligible.
const SHADOW_HOST_TAGS = new Set([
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

const nodeTasks = new WeakMap<Element, CleanupTask[]>();
const shadowRoots = new WeakMap<Element, ShadowRoot>();
const pendingShadowMarkers = new Set<Element>();

function clearNodeTasks(element: Element): void {
  nodeTasks.delete(element);
  if (element.classList.contains(MARK_BOUND)) element.classList.remove(MARK_BOUND);
}

/**
 * Registers a cleanup task on an element's WeakMap storage without triggering
 * observer scheduling, shadow-chain registration, or error formatting.
 * @internal
 */
export function registerCleanupTask(
  element: Element,
  task: CleanupTask,
  prepend = false
): () => void {
  let tasks = nodeTasks.get(element);
  const isNew = tasks === undefined;
  if (!tasks) {
    tasks = [];
    nodeTasks.set(element, tasks);
  }
  if (prepend) {
    tasks.unshift(task);
  } else {
    tasks.push(task);
  }
  if (isNew) {
    safeAddClass(element, MARK_BOUND, () => nodeTasks.has(element));
  }
  return () => {
    if (nodeTasks.get(element) !== tasks) return;
    const index = tasks.indexOf(task);
    if (index === -1) return;
    tasks.splice(index, 1);
    if (tasks.length !== 0) return;
    clearNodeTasks(element);
  };
}

/** Determines if an element has any active bindings. */
export function hasBind(element: Element): boolean {
  return nodeTasks.has(element);
}

/**
 * Disposes all cleanup tasks stored on a single node without detaching
 * MutationObserver roots.
 * @internal
 */
export function disposeNodeTasks(node: Node): void {
  if (getNodeType(node) !== 1) return;
  const element = node as Element;
  const tasks = nodeTasks.get(element);

  clearNodeTasks(element);

  if (tasks) {
    for (let i = 0; i < tasks.length; i++) {
      tasks[i]?.();
    }
    tasks.length = 0;
  }
}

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

function getShadow(host: Element): ShadowRoot | null {
  return host.shadowRoot ?? shadowRoots.get(host) ?? null;
}

function markHost(host: Element): void {
  if (pendingShadowMarkers.has(host)) return;
  if (isNodeConnected(host)) {
    safeAddClass(host, MARK_SHADOW, () => hasBind(host) || Boolean(getShadow(host)));
    return;
  }

  // The browser rejects attributes on a newly constructed custom element after its constructor returns.
  pendingShadowMarkers.add(host);
  queueMicrotask(() => {
    pendingShadowMarkers.delete(host);
    safeAddClass(host, MARK_SHADOW, () => hasBind(host) || Boolean(getShadow(host)));
  });
}

/** @internal */
export function registerShadowChain(initialRoot: Node): void {
  for (let root = initialRoot; isShadowRoot(root); root = getRootNode(root.host)) {
    const host = root.host;
    if (getShadow(host) !== root || !host.classList.contains(MARK_SHADOW)) {
      shadowRoots.set(host, root);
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
  return Boolean(
    hasBind(element) ||
      shadowRoots.has(element) ||
      isObservedRoot(element) ||
      queryElement(element, `.${MARK_BOUND}, .${MARK_SHADOW}`) ||
      hasPendingShadowMarkerDescendant(element)
  );
}

/**
 * Visits every descendant of `target` (piercing open and closed Shadow DOM)
 * and invokes `onMatch` for elements that belong to `candidates`.
 * @internal
 */
export function collectSubtreeMatches(
  target: Node,
  candidates: Map<Node, unknown>,
  onMatch: (node: Node) => void
): void {
  let budget = candidates.size;
  let mayHideClosedRoot = false;
  const roots = [target];
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let node: Node | null = root; node; node = walker.nextNode()) {
      if (getNodeType(node) !== 1) continue;
      if (node !== target) {
        if (budget-- === 0) {
          for (const candidate of candidates.keys()) {
            if (containsIncludingShadow(target, candidate)) onMatch(candidate);
          }
          return;
        }
        onMatch(node);
        if (candidates.size === 0) return;
      }
      const element = node as Element;
      const shadow = getShadow(element);
      if (shadow && isShadowRoot(shadow)) {
        roots.push(shadow);
      } else {
        const localName = getLocalName(element);
        if (localName.includes('-') || SHADOW_HOST_TAGS.has(localName)) {
          mayHideClosedRoot = true;
        }
      }
    }
  }

  if (!mayHideClosedRoot) return;
  for (const candidate of candidates.keys()) {
    if (getParentNode(candidate) === null) continue;
    const root = getRootNode(candidate);
    if (isShadowRoot(root) && containsIncludingShadow(target, root.host)) onMatch(candidate);
  }
}

/**
 * Efficiently cleans up reactive bindings within a DOM subtree.
 * @internal
 */
export function cleanupSubtreeDescendants(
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
      cleanupSubtree(shadowRoot, onDisposeNode);
    }
  }
}

/**
 * Performs a deep recursive cleanup of a node and all its internal subtrees (including Shadow DOM).
 * @internal
 */
export function cleanupSubtree(node: Node, onDisposeNode: (node: Node) => void): void {
  const nodeType = getNodeType(node);
  if (nodeType === 1 || nodeType === 11) {
    const root = node as Element | DocumentFragment | ShadowRoot;
    cleanupSubtreeDescendants(root, onDisposeNode);

    // Shadow DOM trees must be cleaned recursively as they are
    // isolated from standard query selectors.
    if (nodeType === 1) {
      const shadowRoot = getShadow(node as Element);
      if (shadowRoot) {
        cleanupSubtree(shadowRoot, onDisposeNode);
      }
    }
  }
  onDisposeNode(node);
}

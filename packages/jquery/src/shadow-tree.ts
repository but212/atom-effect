/**
 * @module AEJShadowTree
 *
 * Responsibility:
 * Open/Closed Shadow DOM host tracking, marker management, and subtree traversal
 * using prototype-safe DOM guards.
 */

import {
  getLocalName,
  getNodeType,
  getParentNode,
  getRootNode,
  hasClass,
  isNodeConnected,
  nodeContains,
  queryElement,
  safeAddClass,
} from '@/dom-guard';
import { hasBind, MARK_BOUND } from '@/task-store';

/** Marker class used to identify elements hosting managed ShadowRoots. @internal */
export const MARK_SHADOW = '_aes-has-shadow';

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

const shadowRoots = new WeakMap<Element, ShadowRoot>();
/** Hosts awaiting deferred shadow marker class attachment. @internal */
export const pendingShadowMarkers = new Set<Element>();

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
    if (getShadow(host) !== root || !hasClass(host, MARK_SHADOW)) {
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

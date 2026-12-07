/**
 * @module AEJUtilities
 *
 * Responsibility:
 * Provides low-level utility primitives for DOM inspection.
 *
 * Design Intent:
 * Provides stateless, high-performance helpers that abstract away browser
 * inconsistencies (e.g. SVG classNames) and normalize data for reactive state access.
 */

/**
 * Generates a concise, human-readable CSS selector for a DOM element.
 *
 * Logic: Element Signature
 * Prioritizes tag names, IDs, and class lists to create a reference string
 * for debugging and diagnostic logging.
 *
 * Caution: SVG Compatibility
 * SVG elements use `SVGAnimatedString` for the `className` property. This
 * method detects and unpacks `baseVal` to ensure consistent selector
 * generation across HTML and SVG namespaces.
 *
 * @internal
 */
export function getSelector(element: Element): string {
  const tag = element.localName;
  const id = element.id;
  const classNameAttribute = element.getAttribute('class');
  const type = (element as HTMLInputElement).type;

  let selectorResult = tag;
  if (id) {
    selectorResult += `#${id}`;
  }

  if (classNameAttribute) {
    const trimmed = classNameAttribute.trim().replace(/\s+/g, '.');
    if (trimmed) {
      selectorResult += `.${trimmed}`;
    }
  }

  if (type && type !== 'text') {
    selectorResult += `.${type}`;
  }

  return selectorResult;
}

const getPrototypeGetter = <T extends object, R>(proto: T | undefined, prop: string) =>
  proto
    ? (Object.getOwnPropertyDescriptor(proto, prop)?.get as ((this: T) => R) | undefined)
    : undefined;

const nodeProto = typeof Node === 'undefined' ? undefined : Node.prototype;
const elementProto = typeof Element === 'undefined' ? undefined : Element.prototype;

const nodeTypeGetter = getPrototypeGetter<Node, number>(nodeProto, 'nodeType');
const parentNodeGetter = getPrototypeGetter<Node, Node | null>(nodeProto, 'parentNode');
const isConnectedGetter = getPrototypeGetter<Node, boolean>(nodeProto, 'isConnected');
const localNameGetter = getPrototypeGetter<Element, string>(elementProto, 'localName');

/** Reads the native node type even when an element shadows the instance property. @internal */
export function getNodeType(node: Node): number {
  try {
    return nodeTypeGetter ? nodeTypeGetter.call(node) : node.nodeType;
  } catch {
    return -1;
  }
}

/** Reads the native parentNode even when an element shadows the instance property. @internal */
export function getParentNode(node: Node): Node | null {
  try {
    return parentNodeGetter ? parentNodeGetter.call(node) : node.parentNode;
  } catch {
    return null;
  }
}

/** Reads the native isConnected even when an element shadows the instance property. @internal */
export function isNodeConnected(node: Node): boolean {
  try {
    return isConnectedGetter ? isConnectedGetter.call(node) : node.isConnected;
  } catch {
    return false;
  }
}

/** Reads the lowercase native localName even when an element shadows the instance property. @internal */
export function getLocalName(element: Element): string {
  try {
    return (
      (localNameGetter ? localNameGetter.call(element) : element.localName) ?? ''
    ).toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Element-only iteration for jQuery collections.
 * @internal
 */
export function atomEachElement(
  jqueryCollection: JQuery,
  callback: (element: HTMLElement) => void
): JQuery {
  for (let i = 0, len = jqueryCollection.length; i < len; i++) {
    const node = jqueryCollection[i];
    if (node && getNodeType(node) === Node.ELEMENT_NODE) callback(node as HTMLElement);
  }
  return jqueryCollection;
}

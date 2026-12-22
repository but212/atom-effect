/**
 * @module AEJDomGuard
 *
 * Responsibility:
 * Single stateless boundary for prototype-captured DOM inspection and mutation,
 * protecting core runtime and sanitization paths from DOM Clobbering
 * (e.g., `<form>` named property shadowing).
 */

const nodeProto = typeof Node === 'undefined' ? undefined : Node.prototype;
const elementProto = typeof Element === 'undefined' ? undefined : Element.prototype;

const domTokenListProto = typeof DOMTokenList === 'undefined' ? undefined : DOMTokenList.prototype;

function createSafeGetter<T extends Node, R>(
  proto: T | undefined,
  prop: keyof T,
  fallback: R
): (node: T) => R {
  const getter = (proto ? Object.getOwnPropertyDescriptor(proto, prop) : undefined)?.get as
    | ((this: T) => R)
    | undefined;
  return (node: T): R => {
    try {
      return getter ? getter.call(node) : (node[prop] as R);
    } catch {
      return fallback;
    }
  };
}

function createSafeMethod<
  T extends Node,
  K extends { [P in keyof T]: T[P] extends (...args: never[]) => unknown ? P : never }[keyof T],
>(
  proto: T | undefined,
  method: K
): T[K] extends (...args: infer A) => infer R ? (target: T, ...args: A) => R : never {
  const fn = proto?.[method] as ((this: T, ...args: unknown[]) => unknown) | undefined;
  return ((target: T, ...args: unknown[]) =>
    fn
      ? fn.apply(target, args)
      : (target[method] as (...a: unknown[]) => unknown)(...args)) as T[K] extends (
    ...args: infer A
  ) => infer R
    ? (target: T, ...args: A) => R
    : never;
}

/** Reads the native node type even when an element shadows the instance property. @internal */
export const getNodeType = createSafeGetter(nodeProto, 'nodeType', -1);

/** Reads the native parentNode even when an element shadows the instance property. @internal */
export const getParentNode = createSafeGetter(nodeProto, 'parentNode', null);

/** Reads the native isConnected even when an element shadows the instance property. @internal */
export const isNodeConnected = createSafeGetter(nodeProto, 'isConnected', false);

/** Reads the lowercase native localName even when an element shadows the instance property. @internal */
export const getLocalName: (element: Element) => string = (() => {
  const getRaw = createSafeGetter(elementProto, 'localName', '');
  return (element: Element): string => (getRaw(element) ?? '').toLowerCase();
})();

const inputProto = typeof HTMLInputElement === 'undefined' ? undefined : HTMLInputElement.prototype;
const buttonProto =
  typeof HTMLButtonElement === 'undefined' ? undefined : HTMLButtonElement.prototype;
const getRawId = createSafeGetter(elementProto, 'id', '');
const getRawInputType = createSafeGetter(inputProto, 'type', '');
const getRawButtonType = createSafeGetter(buttonProto, 'type', '');
const getRawClassList = createSafeGetter<Element, DOMTokenList | null>(
  elementProto,
  'classList',
  null
);
const tokenListContains = domTokenListProto?.contains;
const tokenListAdd = domTokenListProto?.add;
const tokenListRemove = domTokenListProto?.remove;

function createSafeMethodWithFallback<T extends Node, A extends unknown[], R, F>(
  proto: T | undefined,
  method: keyof T,
  fallback: F
): (target: T, ...args: A) => R | F {
  const fn = proto?.[method] as ((this: T, ...args: A) => R) | undefined;
  return (target: T, ...args: A): R | F => {
    try {
      return fn ? fn.apply(target, args) : (target[method] as (...a: A) => R)(...args);
    } catch {
      return fallback;
    }
  };
}

/** Invokes native `Node.prototype.contains` to bypass DOM Clobbering. @internal */
export const nodeContains = createSafeMethod(nodeProto, 'contains');

/** Invokes native `Node.prototype.getRootNode` to bypass DOM Clobbering. @internal */
export const getRootNode = createSafeMethod(nodeProto, 'getRootNode');

/** Invokes native `Node.prototype.hasChildNodes` to bypass DOM Clobbering. @internal */
export const hasChildNodes = createSafeMethodWithFallback<Node, [], boolean, boolean>(
  nodeProto,
  'hasChildNodes',
  false
);

/** Invokes native `Element.prototype.querySelector` to bypass DOM Clobbering. @internal */
export const queryElement = createSafeMethod(elementProto, 'querySelector');

/** Invokes native `Element.prototype.getAttribute` to bypass DOM Clobbering. @internal */
export const getAttribute = createSafeMethodWithFallback<Element, [string], string | null, null>(
  elementProto,
  'getAttribute',
  null
);

/** Invokes native `Element.prototype.getElementsByClassName` to bypass DOM Clobbering. @internal */
export const getElementsByClassName = createSafeMethodWithFallback<
  Element,
  [string],
  HTMLCollectionOf<Element>,
  []
>(elementProto, 'getElementsByClassName', []);

/** Safe `classList.contains` bypassing DOM Clobbering. @internal */
export function hasClass(element: Element, className: string): boolean {
  try {
    const list = getRawClassList(element);
    if (!list) return false;
    return tokenListContains ? tokenListContains.call(list, className) : list.contains(className);
  } catch {
    return false;
  }
}

/** Safe `classList.add` bypassing DOM Clobbering. */
function addClass(element: Element, className: string): void {
  const list = getRawClassList(element);
  if (!list) return;
  if (tokenListAdd) tokenListAdd.call(list, className);
  else list.add(className);
}

/** Safe `classList.remove` bypassing DOM Clobbering. @internal */
export function removeClass(element: Element, className: string): void {
  try {
    const list = getRawClassList(element);
    if (!list) return;
    if (tokenListRemove) tokenListRemove.call(list, className);
    else list.remove(className);
  } catch {
    // Ignore clobbered or immutable classList failures during teardown.
  }
}

/**
 * Adds a CSS marker, retrying in a microtask if the class write throws.
 * @internal
 */
export function safeAddClass(element: Element, className: string, shouldKeep: () => boolean): void {
  try {
    addClass(element, className);
  } catch {
    queueMicrotask(() => {
      if (shouldKeep()) {
        try {
          addClass(element, className);
        } catch {
          // Swallow retry failure (e.g., clobbered or frozen element).
        }
      }
    });
  }
}

/**
 * Generates a concise, human-readable CSS selector for a DOM element using
 * prototype-safe getters so `<form>` named controls cannot throw.
 *
 * @internal
 */
export function getSelector(element: Element): string {
  const tag = getLocalName(element);
  const id = getRawId(element);
  const classNameAttribute = getAttribute(element, 'class');
  const type =
    tag === 'input'
      ? getRawInputType(element as HTMLInputElement)
      : tag === 'button'
        ? getRawButtonType(element as HTMLButtonElement)
        : (getAttribute(element, 'type')?.toLowerCase() ?? '');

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

/** Native prototype operations required by the HTML sanitization engine. @internal */
export interface NativeDom {
  docCreateElement: (this: Document, tagName: string) => HTMLElement;
  docCreateTreeWalker: (this: Document, root: Node, whatToShow: number) => TreeWalker;
  elAttributesGet: (this: Element) => NamedNodeMap;
  elInnerHtmlGet: (this: Element) => string;
  elInnerHtmlSet: (this: Element, html: string) => void;
  elSetAttribute: (this: Element, name: string, value: string) => void;
  elRemoveAttribute: (this: Element, name: string) => void;
  nodeAppendChild: <T extends Node>(this: Node, node: T) => T;
  nodeFirstChildGet: (this: Node) => Node | null;
  nodeReplaceChild: <T extends Node>(this: Node, node: Node, child: T) => T;
  nodeTextContentGet: (this: Node) => string | null;
  nodeTextContentSet: (this: Node, value: string | null) => void;
  templateContentGet: (this: HTMLTemplateElement) => DocumentFragment;
  walkerNextNode: (this: TreeWalker) => Node | null;
}

/** Captures native DOM prototype operations for fail-closed sanitization. @internal */
export function captureNativeDom(): NativeDom | null {
  const docProto = typeof Document === 'undefined' ? undefined : Document.prototype;
  const templateProto =
    typeof HTMLTemplateElement === 'undefined' ? undefined : HTMLTemplateElement.prototype;
  const walkerProto = typeof TreeWalker === 'undefined' ? undefined : TreeWalker.prototype;

  const elInnerHtml = elementProto
    ? Object.getOwnPropertyDescriptor(elementProto, 'innerHTML')
    : undefined;
  const nodeTextContent = nodeProto
    ? Object.getOwnPropertyDescriptor(nodeProto, 'textContent')
    : undefined;
  const elAttributesGet = elementProto
    ? Object.getOwnPropertyDescriptor(elementProto, 'attributes')?.get
    : undefined;
  const nodeFirstChildGet = nodeProto
    ? Object.getOwnPropertyDescriptor(nodeProto, 'firstChild')?.get
    : undefined;
  const templateContentGet = templateProto
    ? Object.getOwnPropertyDescriptor(templateProto, 'content')?.get
    : undefined;

  if (
    docProto?.createElement &&
    docProto.createTreeWalker &&
    elAttributesGet &&
    elInnerHtml?.get &&
    elInnerHtml.set &&
    elementProto?.setAttribute &&
    elementProto.removeAttribute &&
    nodeProto?.appendChild &&
    nodeFirstChildGet &&
    nodeProto.replaceChild &&
    nodeTextContent?.get &&
    nodeTextContent.set &&
    templateContentGet &&
    walkerProto?.nextNode
  ) {
    return {
      docCreateElement: docProto.createElement,
      docCreateTreeWalker: docProto.createTreeWalker,
      elAttributesGet,
      elInnerHtmlGet: elInnerHtml.get,
      elInnerHtmlSet: elInnerHtml.set,
      elSetAttribute: elementProto.setAttribute,
      elRemoveAttribute: elementProto.removeAttribute,
      nodeAppendChild: nodeProto.appendChild,
      nodeFirstChildGet,
      nodeReplaceChild: nodeProto.replaceChild,
      nodeTextContentGet: nodeTextContent.get,
      nodeTextContentSet: nodeTextContent.set,
      templateContentGet,
      walkerNextNode: walkerProto.nextNode,
    };
  }
  return null;
}

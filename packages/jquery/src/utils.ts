/**
 * @module AEJUtilities
 *
 * Responsibility:
 * Provides low-level utility primitives for DOM inspection and console/visual
 * diagnostics for reactive jQuery bindings.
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

/** @internal */
export const nodeProto = typeof Node === 'undefined' ? undefined : Node.prototype;
/** @internal */
export const elementProto = typeof Element === 'undefined' ? undefined : Element.prototype;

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

/** Invokes native `Node.prototype.contains` to bypass DOM Clobbering. @internal */
export const nodeContains = createSafeMethod(nodeProto, 'contains');

/** Invokes native `Node.prototype.getRootNode` to bypass DOM Clobbering. @internal */
export const getRootNode = createSafeMethod(nodeProto, 'getRootNode');

/** Invokes native `Element.prototype.querySelector` to bypass DOM Clobbering. @internal */
export const queryElement = createSafeMethod(elementProto, 'querySelector');

/**
 * Adds a CSS marker, retrying in a microtask if the class write throws.
 * @internal
 */
export function safeAddClass(element: Element, className: string, shouldKeep: () => boolean): void {
  try {
    element.classList.add(className);
  } catch {
    queueMicrotask(() => {
      if (shouldKeep()) {
        element.classList.add(className);
      }
    });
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

const ATTR_MARKER = 'data-atom-debug';
const animations = new WeakMap<Element, Animation>();

function triggerVisualHighlight(element: Element): void {
  if (typeof element.animate !== 'function') return;

  animations.get(element)?.cancel();

  if (!element.hasAttribute(ATTR_MARKER)) {
    element.setAttribute(ATTR_MARKER, '');
  }

  const highlightAnimation = element.animate(
    [
      { outline: '2px solid rgba(255, 68, 68, 0.9)', outlineOffset: '1px' },
      { outline: '0px solid transparent', outlineOffset: '1px' },
    ],
    {
      duration: 500,
      easing: 'ease-out',
    }
  );

  animations.set(element, highlightAnimation);
  highlightAnimation.onfinish = () => animations.delete(element);
}

const globalScope = globalThis as {
  __ATOM_DEBUG__?: boolean;
  process?: { env?: { NODE_ENV?: string } };
};
const env = globalScope.process?.env?.NODE_ENV;
let isEnabled =
  globalScope.__ATOM_DEBUG__ === undefined
    ? env !== 'production' && env !== undefined
    : Boolean(globalScope.__ATOM_DEBUG__);

/**
 * Global diagnostic system for inspecting reactive behavior.
 *
 * @public
 */
export const debug = {
  get enabled(): boolean {
    return isEnabled;
  },
  set enabled(value: boolean) {
    isEnabled = value;
  },

  warn(prefix: string, message: string, ...rest: unknown[]): void {
    console.warn(`${prefix} ${message}`, ...rest);
  },

  error(prefix: string, message: string, cause: unknown): void {
    console.error(`${prefix} ${message}`, cause);
  },

  domUpdated(
    prefix: string,
    target: Element | JQuery | null | undefined,
    type: string,
    value: unknown
  ): void {
    if (!isEnabled || !target) return;

    const element =
      target && typeof target === 'object' && 'jquery' in target
        ? (target as JQuery)[0]
        : (target as Element);

    if (element instanceof Element && element.isConnected) {
      console.log(`${prefix} DOM updated: ${getSelector(element)}.${type} =`, value);
      triggerVisualHighlight(element);
    }
  },
};

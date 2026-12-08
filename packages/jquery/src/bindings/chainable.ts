/**
 * @module Chainable Bindings
 *
 * Responsibility:
 * Extends the jQuery prototype (`$.fn`) with reactive binding methods, enabling
 * a declarative and chainable API for connecting DOM elements to atoms.
 *
 * Design Intent:
 * Provides a familiar jQuery-style interface that abstracts away the complexity
 * of reactive synchronization and automated lifecycle management.
 */

import { batch, untracked } from '@but212/atom-effect';
import $ from 'jquery';
import { bindChecked, createInputBinding } from '@/bindings/input-binding';
import {
  registerMapEffect,
  registerReactiveEffect,
  withBatchedEffects,
} from '@/core/effect-factory';
import { rawOff, rawOn } from '@/core/jquery-patch';
import { cleanupDescendants, cleanupTree, onCleanup, setTeardown } from '@/core/registry';
import type {
  AsyncReactiveValue,
  BindingOptions,
  ComponentFn,
  CssBindings,
  CssValue,
  PrimitiveValue,
  ValOptions,
  WritableAtom,
} from '@/types';
import { atomEachElement } from '@/utils';
import { debug } from '@/utils/debug';
import {
  filterSafeBindingMap,
  isDangerousCssValue,
  isUnsafeBindingValue,
  sanitizeHtml,
} from '@/utils/sanitize';

function bindText<T = unknown>(
  element: HTMLElement,
  value: AsyncReactiveValue<T>,
  formatter?: (value: T) => string
): void {
  registerReactiveEffect(
    element,
    value,
    (rawValue) => {
      const textContent = formatter ? formatter(rawValue) : String(rawValue ?? '');
      if (element.textContent !== textContent) {
        element.textContent = textContent;
      }
    },
    'text'
  );
}

function bindHtml(element: HTMLElement, value: AsyncReactiveValue<string>): void {
  let prevHtml: string | null = null;

  registerReactiveEffect(
    element,
    value,
    (rawHtml) => {
      const sanitized = sanitizeHtml(rawHtml);
      if (prevHtml !== sanitized) {
        cleanupDescendants(element);
        element.innerHTML = sanitized;
        prevHtml = sanitized;
      }
    },
    'html'
  );
}

function bindClass(
  element: HTMLElement,
  classMap: Record<string, AsyncReactiveValue<boolean>>
): void {
  const tokensMap = new Map<string, string[]>();

  for (const key in classMap) {
    if (Object.hasOwn(classMap, key)) {
      tokensMap.set(key, key.trim().split(/\s+/).filter(Boolean));
    }
  }

  registerMapEffect(
    element,
    classMap,
    (states) => {
      const activeTokens = new Set<string>();
      for (const [key, isActive] of states) {
        if (isActive) {
          const tokens = tokensMap.get(key);
          if (tokens) {
            for (let i = 0; i < tokens.length; i++) {
              const token = tokens[i];
              if (token !== undefined) activeTokens.add(token);
            }
          }
        }
      }

      for (const tokens of tokensMap.values()) {
        for (let i = 0, tokensLength = tokens.length; i < tokensLength; i++) {
          const token = tokens[i];
          if (token !== undefined) {
            element.classList.toggle(token, activeTokens.has(token));
          }
        }
      }
    },
    'class'
  );
}

function bindCss(element: HTMLElement, cssMap: CssBindings): void {
  const { style } = element;
  const reactiveMap = new Map<string, AsyncReactiveValue<unknown>>();
  const descriptors: { property: string; kebab: string; unit: string }[] = [];
  const previousStyles = new Map<string, string>();

  for (const [property, value] of Object.entries(cssMap)) {
    const [source, unit] = Array.isArray(value) ? value : [value, ''];
    reactiveMap.set(property, source);
    descriptors.push({
      property,
      kebab: property.replace(/[A-Z]/g, (matchedLetter) => `-${matchedLetter.toLowerCase()}`),
      unit,
    });
  }

  registerMapEffect(
    element,
    reactiveMap,
    (states) => {
      for (const desc of descriptors) {
        const value = states.get(desc.property);
        const cssValueString = desc.unit ? `${value}${desc.unit}` : String(value);

        if (previousStyles.get(desc.property) !== cssValueString) {
          if (!isDangerousCssValue(cssValueString)) {
            style.setProperty(desc.kebab, cssValueString);
          }
          previousStyles.set(desc.property, cssValueString);
        }
      }
    },
    'css'
  );
}

function bindSafeMap<T, V>(
  element: HTMLElement,
  sourceMap: Record<string, AsyncReactiveValue<T>>,
  isProperty: boolean,
  debugType: string,
  normalizeValue: (name: string, value: T) => V,
  applyValue: (name: string, value: V) => void,
  getInitialValue?: (name: string) => V
): void {
  const safeMap = filterSafeBindingMap(sourceMap, isProperty);
  const previousValues = new Map<string, V>();
  if (getInitialValue) {
    for (const name of safeMap.keys()) {
      previousValues.set(name, getInitialValue(name));
    }
  }

  registerMapEffect(
    element,
    safeMap,
    (states) => {
      for (const [name, rawValue] of states) {
        const value = normalizeValue(name, rawValue);
        if (isUnsafeBindingValue(name, value, !isProperty)) continue;
        if (previousValues.has(name) && previousValues.get(name) === value) continue;

        applyValue(name, value);
        previousValues.set(name, value);
      }
    },
    debugType
  );
}

function bindAttr(
  element: HTMLElement,
  attrMap: Record<string, AsyncReactiveValue<PrimitiveValue>>
): void {
  bindSafeMap<PrimitiveValue, string | null>(
    element,
    attrMap,
    false,
    'attr',
    (name, value) => {
      if (value === null || value === undefined) return null;
      if (typeof value === 'boolean') {
        const isAria = name.toLowerCase().startsWith('aria-');
        return value ? (isAria ? 'true' : name) : isAria ? 'false' : null;
      }
      return String(value);
    },
    (name, attributeValue) => {
      if (attributeValue === null) {
        element.removeAttribute(name);
      } else {
        element.setAttribute(name, attributeValue);
      }
    },
    (name) => element.getAttribute(name)
  );
}

function bindProp(
  element: HTMLElement,
  propMap: Record<string, AsyncReactiveValue<unknown>>
): void {
  bindSafeMap(
    element,
    propMap,
    true,
    'prop',
    (_name, value) => value,
    (name, value) => {
      Reflect.set(element, name, value);
    }
  );
}

function bindVisibility(
  element: HTMLElement,
  condition: AsyncReactiveValue<boolean>,
  invert: boolean
): void {
  const $element = $(element);
  registerReactiveEffect(
    element,
    condition,
    (conditionValue) => {
      const isVisible = invert !== !!conditionValue;
      $element.toggle(isVisible);
    },
    invert ? 'hide' : 'show'
  );
}

/**
 * Binds a single event listener or an event map to an element.
 *
 * @internal
 */
export function bindOn(
  element: HTMLElement,
  event: string,
  handler: ((event: JQuery.TriggeredEvent) => void) | false
): void;
export function bindOn(element: HTMLElement, eventMap: NonNullable<BindingOptions['on']>): void;
export function bindOn(
  element: HTMLElement,
  eventOrMap: string | NonNullable<BindingOptions['on']>,
  handler?: ((event: JQuery.TriggeredEvent) => void) | false
): void {
  const $element = $(element);
  if (typeof eventOrMap === 'string') {
    if (!handler && handler !== false) return;
    if (handler === false) {
      const listener = () => false;
      rawOn($element, eventOrMap, listener);
      onCleanup(element, () => rawOff($element, eventOrMap, listener));
    } else {
      $element.on(eventOrMap, handler);
      onCleanup(element, () => $element.off(eventOrMap, handler));
    }
  } else {
    $element.on(eventOrMap);
    onCleanup(element, () => $element.off(eventOrMap));
  }
}

$.fn.atomText = function <T>(
  source: AsyncReactiveValue<T>,
  formatter?: (rawValue: T) => string
): JQuery {
  return atomEachElement(this, (element) => bindText(element, source, formatter));
};

$.fn.atomHtml = function (source: AsyncReactiveValue<string>): JQuery {
  return atomEachElement(this, (element) => bindHtml(element, source));
};

/** Normalizes `(key, value)` or `map` arguments and applies a map binding across a jQuery collection. @internal */
function bindKeyMap<V>(
  $collection: JQuery,
  keyOrMap: string | Record<string, V>,
  value: V | undefined,
  errorMessage: string,
  bind: (element: HTMLElement, map: Record<string, V>) => void
): JQuery {
  const map =
    typeof keyOrMap === 'string'
      ? value === undefined
        ? null
        : { [keyOrMap]: value }
      : keyOrMap || null;
  if (!map) {
    debug.warn('[atom-binding]', errorMessage);
    return $collection;
  }
  return atomEachElement($collection, (element) => bind(element, map));
}

$.fn.atomClass = function (
  this: JQuery,
  classNameOrMap: string | Record<string, AsyncReactiveValue<boolean>>,
  condition?: AsyncReactiveValue<boolean>
): JQuery {
  return bindKeyMap(this, classNameOrMap, condition, '[atomClass] condition required.', bindClass);
};

$.fn.atomAttr = function (
  this: JQuery,
  nameOrMap: string | Record<string, AsyncReactiveValue<PrimitiveValue>>,
  source?: AsyncReactiveValue<PrimitiveValue>
): JQuery {
  return bindKeyMap(this, nameOrMap, source, '[atomAttr] source required.', bindAttr);
};

$.fn.atomProp = function (
  this: JQuery,
  nameOrMap: string | Record<string, AsyncReactiveValue<unknown>>,
  source?: AsyncReactiveValue<unknown>
): JQuery {
  return bindKeyMap(this, nameOrMap, source, '[atomProp] source required.', bindProp);
};

$.fn.atomCss = function (
  this: JQuery,
  propOrMap: string | CssBindings,
  source?: CssValue,
  unit?: string
): JQuery {
  const resolvedValue: CssValue | undefined =
    source !== undefined && unit !== undefined
      ? [source as AsyncReactiveValue<number>, String(unit)]
      : source;
  return bindKeyMap(this, propOrMap, resolvedValue, '[atomCss] source required.', bindCss);
};

$.fn.atomShow = function (condition: AsyncReactiveValue<boolean>): JQuery {
  return atomEachElement(this, (element) => bindVisibility(element, condition, false));
};

$.fn.atomHide = function (condition: AsyncReactiveValue<boolean>): JQuery {
  return atomEachElement(this, (element) => bindVisibility(element, condition, true));
};

$.fn.atomVal = function <T>(atom: WritableAtom<T>, options: ValOptions<T> = {}): JQuery {
  return atomEachElement(this, (element) => createInputBinding(element, atom, options));
};

$.fn.atomChecked = function (atom: WritableAtom<boolean>): JQuery {
  return atomEachElement(this, (element) => bindChecked(element, atom));
};

$.fn.atomOn = function (event: string, handler: ((event: JQuery.Event) => void) | false): JQuery {
  return atomEachElement(this, (element) => bindOn(element, event, handler));
};

$.fn.atomBind = function <T, TText>(this: JQuery, options: BindingOptions<T, TText>): JQuery {
  if (!Object.values(options).some((v) => v !== undefined)) {
    return this;
  }

  return atomEachElement(this, (element) => {
    withBatchedEffects(element, () => {
      if (options.text !== undefined) {
        const [source, formatter] =
          Array.isArray(options.text) &&
          (options.text.length === 1 ||
            (options.text.length === 2 &&
              (options.text[1] == null || typeof options.text[1] === 'function')))
            ? (options.text as [
                AsyncReactiveValue<unknown>,
                (((v: unknown) => string) | null | undefined)?,
              ])
            : [options.text as AsyncReactiveValue<unknown>, undefined];
        bindText(element, source, formatter || undefined);
      }
      if (options.html !== undefined) bindHtml(element, options.html);
      if (options.class !== undefined) bindClass(element, options.class);
      if (options.css !== undefined) bindCss(element, options.css);
      if (options.attr !== undefined) bindAttr(element, options.attr);
      if (options.prop !== undefined) bindProp(element, options.prop);
      if (options.show !== undefined) bindVisibility(element, options.show, false);
      if (options.hide !== undefined) bindVisibility(element, options.hide, true);
    });

    if (options.val !== undefined) {
      const [atom, valueOptions] = Array.isArray(options.val)
        ? [options.val[0], options.val[1] ?? undefined]
        : [options.val, undefined];
      createInputBinding(element, atom, valueOptions);
    }
    if (options.checked !== undefined) bindChecked(element, options.checked);
    if (options.on !== undefined) bindOn(element, options.on);
  });
};

$.fn.atomUnbind = function (this: JQuery): JQuery {
  return atomEachElement(this, (element) => cleanupTree(element));
};

$.fn.atomUnmount = $.fn.atomUnbind;

/** Shared read-only default props to prevent cross-element mutation across collections. */
const EMPTY_PROPS = Object.freeze({});

$.fn.atomMount = function <P>(this: JQuery, component: ComponentFn<P>, props?: P): JQuery {
  const resolvedProps = props ?? (EMPTY_PROPS as P);
  return atomEachElement(this, (element) => {
    cleanupTree(element);

    const mountResult = untracked(() => batch(() => component($(element), resolvedProps)));
    const teardown = typeof mountResult === 'function' ? mountResult : mountResult?.unmount;
    if (teardown) {
      setTeardown(element, teardown);
    }
  });
};

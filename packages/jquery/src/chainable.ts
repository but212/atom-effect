/**
 * @module Chainable Bindings
 *
 * Responsibility:
 * Provides single-element DOM binding adapters connecting reactive sources to
 * DOM mutations, events, form bindings, and component lifecycles.
 * (`$.fn` registration lives in `index.ts`.)
 */

import { batch, untracked } from '@but212/atom-effect';
import $ from 'jquery';
import { debug } from '@/debug';
import { registerMapEffect, registerReactiveEffect, withBatchedEffects } from '@/effect-runner';
import { bindChecked, createInputBinding } from '@/input-binding';
import { rawOff, rawOn } from '@/jquery-patch';
import { cleanupDescendants, cleanupTree, onCleanup, setTeardown } from '@/registry';
import {
  type BlockedBindingReason,
  filterSafeBindingMap,
  isDangerousCssValue,
  isUnsafeBindingValue,
  sanitizeHtml,
} from '@/sanitize';
import type {
  AsyncReactiveValue,
  BindingOptions,
  ComponentFn,
  CssBindings,
  PrimitiveValue,
} from '@/types';

function warnBlockedBinding(reason: BlockedBindingReason, name: string): void {
  debug.warn('[atom-binding]', `Blocked ${reason}: "${name}".`);
}

export function bindText<T = unknown>(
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
        cleanupDescendants(element);
        element.textContent = textContent;
      }
    },
    'text'
  );
}

export function bindHtml(element: HTMLElement, value: AsyncReactiveValue<string>): void {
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

export function bindClass(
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

export function bindCss(element: HTMLElement, cssMap: CssBindings): void {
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
          if (isDangerousCssValue(cssValueString)) {
            warnBlockedBinding('prop', desc.property);
          } else {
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
  const safeMap = filterSafeBindingMap(sourceMap, isProperty, warnBlockedBinding);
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
        if (isUnsafeBindingValue(name, value, !isProperty, warnBlockedBinding)) continue;
        if (previousValues.has(name) && previousValues.get(name) === value) continue;

        applyValue(name, value);
        previousValues.set(name, value);
      }
    },
    debugType
  );
}

export function bindAttr(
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

export function bindProp(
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

export function bindVisibility(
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
      // Capture the off method paired with the on() call so patch toggles cannot leak wrapped listeners.
      const activeOff = $.fn.off as (...args: unknown[]) => JQuery;
      $element.on(eventOrMap, handler);
      onCleanup(element, () => activeOff.call($element, eventOrMap, handler));
    }
  } else {
    // Snapshot the event map so later caller mutations cannot affect unbinding.
    const mapSnapshot = { ...eventOrMap };
    const activeOff = $.fn.off as (...args: unknown[]) => JQuery;
    $element.on(mapSnapshot);
    onCleanup(element, () => activeOff.call($element, mapSnapshot));
  }
}

/** Applies declarative multi-aspect reactive bindings to a single element. @internal */
export function bindElementOptions<T, TText>(
  element: HTMLElement,
  options: BindingOptions<T, TText>
): void {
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
}

/** Shared read-only default props to prevent cross-element mutation across collections. */
const EMPTY_PROPS = Object.freeze({});

/** Mounts a reactive component onto a single element and registers its teardown. @internal */
export function mountComponent<P>(
  element: HTMLElement,
  component: ComponentFn<P>,
  props?: P
): void {
  const resolvedProps = props ?? (EMPTY_PROPS as P);
  cleanupTree(element);

  const mountResult = untracked(() => batch(() => component($(element), resolvedProps)));
  const teardown = typeof mountResult === 'function' ? mountResult : mountResult?.unmount;
  if (teardown) {
    setTeardown(element, teardown);
  }
}

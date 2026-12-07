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

import { batch, effect, untracked } from '@but212/atom-effect';
import $ from 'jquery';
import { createInputBinding } from '@/bindings/input-binding';
import { SYSTEM_BINDING, SYSTEM_SECURITY } from '@/constants';
import {
  registerBatchedEffects,
  registerMapEffect,
  registerReactiveEffect,
  withBatchCollection,
} from '@/core/effect-factory';
import { markInternal } from '@/core/jquery-patch';
import { registry } from '@/core/registry';
import type {
  AsyncReactiveValue,
  BindingOptions,
  ComponentFn,
  CssValue,
  PrimitiveValue,
  ReactiveValue,
  ValOptions,
  WritableAtom,
} from '@/types';
import { atomEachElement } from '@/utils';
import { debug } from '@/utils/debug';
import { isDangerousCssValue, isDangerousUrl, sanitizeHtml } from '@/utils/sanitize';

function toKebab(inputString: string): string {
  return inputString.replace(/[A-Z]/g, (matchedLetter) => `-${matchedLetter.toLowerCase()}`);
}

/**
 * Filters unsafe keys from a binding map, returning a fresh null-prototype snapshot.
 * @internal
 */
function filterSafeMap<T>(map: Record<string, T>, isProperty: boolean): Record<string, T> {
  const safeMap: Record<string, T> = Object.create(null);

  for (const [name, value] of Object.entries(map)) {
    const lowerCaseName = name.toLowerCase();

    if (lowerCaseName.startsWith('on')) {
      debug.warn(SYSTEM_BINDING.PREFIX, SYSTEM_SECURITY.ERRORS.BLOCKED_EVENT_HANDLER(name));
      continue;
    }
    if (
      lowerCaseName === 'srcdoc' ||
      (isProperty && (SYSTEM_SECURITY.DANGEROUS_PROPS as readonly string[]).includes(name))
    ) {
      debug.warn(SYSTEM_BINDING.PREFIX, SYSTEM_SECURITY.ERRORS.BLOCKED_PROP(name));
      continue;
    }

    safeMap[name] = value;
  }

  return safeMap;
}

function toInspectableString(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    typeof value === 'number'
  ) {
    return null;
  }
  try {
    return String(value);
  } catch {
    return null;
  }
}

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
        registry.cleanupDescendants(element);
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
      for (const key in states) {
        if (Object.hasOwn(states, key) && states[key]) {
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

function bindCss(element: HTMLElement, cssMap: Record<string, CssValue>): void {
  const { style } = element;
  const reactiveMap: Record<string, ReactiveValue<unknown>> = {};
  const descriptors: { property: string; kebab: string; unit: string }[] = [];
  const previousStyles = new Map<string, string>();

  for (const [property, value] of Object.entries(cssMap)) {
    const [source, unit] = Array.isArray(value) ? value : [value, ''];
    reactiveMap[property] = source;
    descriptors.push({ property, kebab: toKebab(property), unit });
  }

  registerMapEffect(
    element,
    reactiveMap,
    (states) => {
      for (const desc of descriptors) {
        const value = states[desc.property];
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

function bindAttr(
  element: HTMLElement,
  attrMap: Record<string, AsyncReactiveValue<PrimitiveValue>>
): void {
  const safeMap = filterSafeMap(attrMap, false);
  const previousAttributes: Record<string, string | null> = Object.create(null);
  const descriptors = Object.keys(safeMap).map((name) => {
    previousAttributes[name] = element.getAttribute(name);
    return { name, isAria: name.toLowerCase().startsWith('aria-') };
  });

  registerMapEffect(
    element,
    safeMap,
    (states) => {
      for (const { name, isAria } of descriptors) {
        const value = states[name];
        let attributeValue: string | null = null;
        if (value !== null && value !== undefined) {
          if (typeof value === 'boolean') {
            attributeValue = value ? (isAria ? 'true' : name) : isAria ? 'false' : null;
          } else {
            attributeValue = String(value);
          }
        }

        if (attributeValue !== null) {
          if (isDangerousUrl(name, attributeValue)) {
            debug.warn(SYSTEM_BINDING.PREFIX, SYSTEM_SECURITY.ERRORS.BLOCKED_PROTOCOL(name));
            continue;
          }
          if (name.toLowerCase() === 'style' && isDangerousCssValue(attributeValue)) {
            debug.warn(SYSTEM_BINDING.PREFIX, SYSTEM_SECURITY.ERRORS.BLOCKED_PROP(name));
            continue;
          }
        }

        if (previousAttributes[name] !== attributeValue) {
          if (attributeValue === null) {
            element.removeAttribute(name);
          } else {
            element.setAttribute(name, attributeValue);
          }
          previousAttributes[name] = attributeValue;
        }
      }
    },
    'attr'
  );
}

function bindProp(
  element: HTMLElement,
  propMap: Record<string, AsyncReactiveValue<unknown>>
): void {
  const safeMap = filterSafeMap(propMap, true);
  const previousValues: Record<string, unknown> = Object.create(null);
  const propNames = Object.keys(safeMap);

  registerMapEffect(
    element,
    safeMap,
    (states) => {
      for (const name of propNames) {
        const value = states[name];
        if (previousValues[name] === value) continue;

        const inspectable = toInspectableString(value);
        if (inspectable !== null) {
          if (isDangerousUrl(name, inspectable)) {
            debug.warn(SYSTEM_BINDING.PREFIX, SYSTEM_SECURITY.ERRORS.BLOCKED_PROTOCOL(name));
            continue;
          }
          if (name === 'style' && isDangerousCssValue(inspectable)) {
            debug.warn(SYSTEM_BINDING.PREFIX, SYSTEM_SECURITY.ERRORS.BLOCKED_PROP(name));
            continue;
          }
        }

        Reflect.set(element, name, value);
        previousValues[name] = value;
      }
    },
    'prop'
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

function bindVal<T>(
  element: HTMLElement,
  atom: WritableAtom<T>,
  options: ValOptions<T> = {}
): void {
  const binding = createInputBinding(element, atom, options);
  if (!binding) return;
  const unregister = registry.onCleanup(element, binding.dispose);
  const rollback = () => {
    try {
      unregister();
    } finally {
      binding.dispose();
    }
  };
  try {
    binding.start(rollback);
  } catch (error) {
    rollback();
    throw error;
  }
}

function syncRadios(radioElement: HTMLInputElement): void {
  if (radioElement.type === 'radio' && radioElement.name) {
    const root = radioElement.form || radioElement.getRootNode();
    const safeName = radioElement.name.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    if (root instanceof Document || root instanceof DocumentFragment || root instanceof Element) {
      const group = root.querySelectorAll(`input[type="radio"][name="${safeName}"]`);
      for (let i = 0; i < group.length; i++) {
        const element = group[i];
        if (element && element !== radioElement) {
          $(element).trigger('change.atomRadioSync');
        }
      }
    }
  }
}

function bindChecked(element: HTMLElement, atom: WritableAtom<boolean>): void {
  if (!(element instanceof HTMLInputElement)) {
    debug.warn(SYSTEM_BINDING.PREFIX, 'atomChecked called on non-input element');
    return;
  }

  const $element = $(element);

  const onChange = () => {
    if (atom.peek() !== element.checked) {
      atom.value = element.checked;
      syncRadios(element);
    }
  };
  markInternal(onChange);

  $element.on('change.atomRadioSync', onChange);
  registry.onCleanup(element, () => {
    $element.off('change.atomRadioSync', onChange);
  });

  registry.trackEffect(
    element,
    effect(() => {
      const isChecked = !!atom.value;
      untracked(() => {
        if (element.checked !== isChecked) {
          element.checked = isChecked;
          debug.domUpdated(SYSTEM_BINDING.PREFIX, element, 'checked', isChecked);
          if (isChecked) syncRadios(element);
        }
      });
    })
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
    // Own the false handler's identity and keep it stable if jQuery patches change.
    const listener = handler === false ? () => false : handler;
    if (handler === false) markInternal(listener);
    $element.on(eventOrMap, listener);
    registry.onCleanup(element, () => $element.off(eventOrMap, listener));
  } else {
    $element.on(eventOrMap);
    registry.onCleanup(element, () => $element.off(eventOrMap));
  }
}

/**
 * Binds the text content of elements to a reactive source.
 *
 * When to use:
 * - Recommended for label synchronization, counters, or status messages.
 * - Suitable for displaying formatted strings derived from reactive data.
 *
 * @param source The reactive atom or computed value.
 * @param formatter Optional function to transform the value into a string.
 * @returns The original jQuery collection for chaining.
 *
 * @example
 * ```typescript
 * $('.count-display').atomText(counterAtom, (rawValue) => `Total: ${rawValue}`);
 * ```
 */
$.fn.atomText = function <T>(
  source: AsyncReactiveValue<T>,
  formatter?: (rawValue: T) => string
): JQuery {
  return atomEachElement(this, (element) => bindText(element, source, formatter));
};

/**
 * Binds the HTML content of elements to a reactive source.
 *
 * Security: XSS Prevention
 * Ensure the source data is trusted. Rendering unsanitized HTML from user
 * input can lead to XSS vulnerabilities.
 *
 * When to use:
 * - Recommended for rendering complex markup or rich text with formatting tags.
 *
 * @param source The reactive atom containing the HTML string.
 * @returns The original jQuery collection for chaining.
 *
 * @example
 * ```typescript
 * $('.content').atomHtml(htmlAtom);
 * ```
 */
$.fn.atomHtml = function (source: AsyncReactiveValue<string>): JQuery {
  return atomEachElement(this, (element) => bindHtml(element, source));
};

/**
 * Role: Method Factory
 *
 * Logic: Method HOC
 * Encapsulates argument normalization and element iteration to provide a
 * declarative interface for chainable plugin methods.
 *
 * @param binder The underlying binding function.
 * @param errorMessage Error message to display if arguments are invalid.
 * @internal
 */
function createChainableMethod<V>(
  binder: (element: HTMLElement, map: Record<string, V>) => void,
  errorMessage: string,
  transformValue?: (inputValue: V, extra?: unknown) => V
) {
  return function (
    this: JQuery,
    keyOrMap: string | Record<string, V>,
    value?: V,
    extra?: unknown
  ): JQuery {
    const resolvedValue =
      transformValue && value !== undefined ? transformValue(value, extra) : value;
    const map =
      typeof keyOrMap === 'string'
        ? resolvedValue === undefined
          ? null
          : { [keyOrMap]: resolvedValue }
        : keyOrMap || null;
    if (!map) {
      debug.warn(SYSTEM_BINDING.PREFIX, errorMessage);
      return this;
    }
    return atomEachElement(this, (element) => binder(element, map));
  };
}

/**
 * Binds CSS classes to reactive conditions.
 *
 * When to use:
 * - Recommended for toggling stateful classes (e.g., 'is-active', 'is-loading').
 * - Suitable for managing complex UI states defined by multiple simultaneous flags.
 *
 * Logic: Class Toggling
 * Supports both toggling a single class based on a condition and managing
 * multiple classes through a mapping object.
 *
 * @param classNameOrMap A class name string or a map of `{ className: conditionAtom }`.
 * @param condition The condition for the class (required if `classNameOrMap` is a string).
 * @returns The original jQuery collection for chaining.
 *
 * @example
 * ```typescript
 * $('.tab').atomClass('active', activeAtom);
 * ```
 */
$.fn.atomClass = createChainableMethod(bindClass, '[atomClass] condition required.');

/**
 * Binds HTML attributes to reactive sources.
 *
 * @example
 * ```typescript
 * $('.link').atomAttr('href', urlAtom);
 * ```
 */
$.fn.atomAttr = createChainableMethod(bindAttr, SYSTEM_BINDING.ERRORS.MISSING_SOURCE('atomAttr'));

/**
 * Binds DOM properties directly to reactive sources.
 *
 * @example
 * ```typescript
 * $('.input').atomProp('disabled', disabledAtom);
 * ```
 */
$.fn.atomProp = createChainableMethod(bindProp, SYSTEM_BINDING.ERRORS.MISSING_SOURCE('atomProp'));

/**
 * Binds inline CSS properties to reactive sources.
 *
 * Logic: Unit Support
 * Standardizes property values with optional units (e.g., 'px', 'em')
 * before applying them to the element's style.
 *
 * @param propOrMap A CSS property name or a binding map.
 * @param source The reactive atom providing the value.
 * @param unit Optional unit suffix (e.g., 'px').
 * @returns The original jQuery collection for chaining.
 *
 * @example
 * ```typescript
 * $('.box').atomCss('width', widthAtom, 'px');
 * ```
 */
$.fn.atomCss = createChainableMethod<CssValue>(
  bindCss,
  SYSTEM_BINDING.ERRORS.MISSING_SOURCE('atomCss'),
  (source, unit) =>
    unit === undefined ? source : [source as AsyncReactiveValue<number>, String(unit)]
);

/**
 * Controls the visibility of elements based on a reactive condition.
 *
 * When to use:
 * - Recommended for conditional rendering where the element should be
 *   visible when the condition is truthy.
 *
 * @param condition The reactive condition governing visibility.
 * @returns The original jQuery collection for chaining.
 *
 * @example
 * ```typescript
 * $('.modal').atomShow(isOpenAtom);
 * ```
 */
$.fn.atomShow = function (condition: AsyncReactiveValue<boolean>): JQuery {
  return atomEachElement(this, (element) => bindVisibility(element, condition, false));
};

/**
 * Controls the invisibility of elements based on a reactive condition.
 *
 * When to use:
 * - Recommended for conditional rendering where the element should be
 *   hidden when the condition is truthy.
 *
 * @param condition The reactive condition governing invisibility.
 * @returns The original jQuery collection for chaining.
 *
 * @example
 * ```typescript
 * $('.overlay').atomHide(isLoadedAtom);
 * ```
 */
$.fn.atomHide = function (condition: AsyncReactiveValue<boolean>): JQuery {
  return atomEachElement(this, (element) => bindVisibility(element, condition, true));
};

/**
 * Performs two-way binding for form input values.
 *
 * When to use:
 * - Recommended for text inputs, textareas, and select menus.
 *
 * Logic: Two-Way Sync
 * Synchronizes the input's `value` with a writable atom, handling both
 * atom-to-DOM updates and DOM-to-atom changes (via `input` or `change` events).
 *
 * @param atom The writable atom to synchronize with the input value.
 * @param options Configuration for debouncing or event triggers.
 * @returns The original jQuery collection for chaining.
 *
 * @example
 * ```typescript
 * $('.search-input').atomVal(queryAtom, { debounce: 300 });
 * ```
 */
$.fn.atomVal = function <T>(atom: WritableAtom<T>, options: ValOptions<T> = {}): JQuery {
  return atomEachElement(this, (element) => bindVal(element, atom, options));
};

/**
 * Performs two-way binding for checkbox and radio button checked states.
 *
 * @param atom The writable atom to synchronize with the checked state.
 * @returns The original jQuery collection for chaining.
 */
$.fn.atomChecked = function (atom: WritableAtom<boolean>): JQuery {
  return atomEachElement(this, (element) => bindChecked(element, atom));
};

/**
 * Binds a reactive event listener to elements.
 *
 * @param event The name of the DOM event.
 * @param handler The event handler, or `false` to prevent default and stop propagation.
 * @returns The original jQuery collection for chaining.
 */
$.fn.atomOn = function (event: string, handler: ((event: JQuery.Event) => void) | false): JQuery {
  return atomEachElement(this, (element) => bindOn(element, event, handler));
};

function unpack<T, O>(unpackedValue: T | [T, O]): [T, O?] {
  if (Array.isArray(unpackedValue) && unpackedValue.length === 2) {
    const second = unpackedValue[1];
    if (second == null) return [unpackedValue[0] as T];
    if (
      typeof second === 'function' ||
      (typeof second === 'object' && !('value' in second) && !('then' in second))
    ) {
      return unpackedValue as [T, O];
    }
  }
  return [unpackedValue as T];
}

type BinderEntry = readonly [
  keyof BindingOptions,
  (element: HTMLElement, options: BindingOptions) => void,
];

/**
 * Logic: Binding Order
 * Single source of truth for which `atomBind` option keys exist and the deterministic order in
 * which they are applied. Effect-based binders flush before imperative binders so two-way controls
 * observe rendered DOM state and reentrant teardown cleans up all bindings cleanly.
 *
 * @internal
 */
const EFFECT_BINDERS: readonly BinderEntry[] = [
  [
    'text',
    (element, options) => {
      const [source, formatter] = unpack(options.text as unknown) as [
        AsyncReactiveValue<unknown>,
        (((v: unknown) => string) | null)?,
      ];
      bindText(element, source, formatter || undefined);
    },
  ],
  ['html', (element, options) => bindHtml(element, options.html as never)],
  ['class', (element, options) => bindClass(element, options.class as never)],
  ['css', (element, options) => bindCss(element, options.css as never)],
  ['attr', (element, options) => bindAttr(element, options.attr as never)],
  ['prop', (element, options) => bindProp(element, options.prop as never)],
  ['show', (element, options) => bindVisibility(element, options.show as never, false)],
  ['hide', (element, options) => bindVisibility(element, options.hide as never, true)],
];

const IMPERATIVE_BINDERS: readonly BinderEntry[] = [
  [
    'val',
    (element, options) => {
      const [atom, valueOptions] = unpack(options.val as unknown) as [
        WritableAtom<unknown>,
        ValOptions<unknown>?,
      ];
      bindVal(element, atom, valueOptions);
    },
  ],
  ['checked', (element, options) => bindChecked(element, options.checked as never)],
  ['on', (element, options) => bindOn(element, options.on as never)],
];

const BINDERS: readonly BinderEntry[] = [...EFFECT_BINDERS, ...IMPERATIVE_BINDERS];

/**
 * A unified entry point for declaring multiple reactive bindings in a single call.
 *
 * When to use:
 * - Recommended for efficiently initializing multiple bindings on an element.
 * - Suitable for maintaining organized declarations in complex UIs.
 *
 * Logic: Task Orchestration
 * Executes the corresponding binding tasks in a predefined, deterministic order.
 *
 * @param options A configuration object defining multiple bindings.
 * @returns The original jQuery collection for chaining.
 *
 * @example
 * ```typescript
 * $('.submit-btn').atomBind({
 *   text: labelAtom,
 *   class: { 'is-loading': loadingAtom },
 *   on: { click: handleSubmit }
 * });
 * ```
 */
$.fn.atomBind = function <T, TText>(this: JQuery, options: BindingOptions<T, TText>): JQuery {
  const bindingOptions = options as BindingOptions<unknown, unknown>;

  if (!BINDERS.some(([key]) => bindingOptions[key] !== undefined)) return this;

  return atomEachElement(this, (element) => {
    const tasks = withBatchCollection(element, () => {
      for (const [key, bind] of EFFECT_BINDERS) {
        if (bindingOptions[key] !== undefined) bind(element, bindingOptions);
      }
    });

    if (tasks.length > 0) {
      registerBatchedEffects(element, tasks);
    }

    for (const [key, bind] of IMPERATIVE_BINDERS) {
      if (bindingOptions[key] !== undefined) bind(element, bindingOptions);
    }
  });
};

/**
 * Removes all reactive bindings and cleans up resources.
 *
 * Caution: Teardown Order
 * This method should be called when elements are permanently removed from
 * the DOM to prevent memory leaks from active effects.
 *
 * @returns The original jQuery collection for chaining.
 *
 * @example
 * ```typescript
 * $('.list-item').atomUnbind().remove();
 * ```
 */
$.fn.atomUnbind = function (this: JQuery): JQuery {
  return atomEachElement(this, (element) => registry.cleanupTree(element));
};

/** Shared read-only default props to prevent cross-element mutation across collections. */
const EMPTY_PROPS = Object.freeze({});

/**
 * Initializes and mounts a reactive UI component onto a jQuery collection.
 */
$.fn.atomMount = function <P>(this: JQuery, component: ComponentFn<P>, props?: P): JQuery {
  const resolvedProps = props ?? (EMPTY_PROPS as P);
  return atomEachElement(this, (element) => {
    registry.cleanupTree(element);

    const mountResult = untracked(() => batch(() => component($(element), resolvedProps)));
    const teardown = typeof mountResult === 'function' ? mountResult : mountResult?.unmount;
    if (teardown) {
      registry.setTeardown(element, teardown);
    }
  });
};

/**
 * Explicitly triggers unmounting and resource cleanup for elements in the collection.
 */
$.fn.atomUnmount = function (this: JQuery): JQuery {
  return atomEachElement(this, (element) => registry.cleanupTree(element));
};

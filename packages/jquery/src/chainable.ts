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

import { batch, effect, isAtom, isPromise, untracked } from '@but212/atom-effect';
import $ from 'jquery';
import { bindChecked, createInputBinding } from '@/input-binding';
import { rawOff, rawOn } from '@/jquery-patch';
import { cleanupDescendants, cleanupTree, onCleanup, setTeardown } from '@/registry';
import {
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
import { debug } from '@/utils';

interface BatchedTask {
  isReactive: boolean;
  run: () => void;
}

let activeCollector: BatchedTask[] | null = null;

/**
 * Resolves the current value of a source (atom, function, or static value).
 * @internal
 */
const getSourceValue = <T>(source: AsyncReactiveValue<T>): T | Promise<T> => {
  if (isAtom(source)) return source.value;
  if (typeof source === 'function') return (source as () => T | Promise<T>)();
  return source;
};

/**
 * Logic: Monotonic Async Race Protection
 *
 * Strategy:
 * Assigns an incrementing ID to each update. If a promise resolves after a
 * newer update has started, the stale result is discarded to prevent UI flicker.
 *
 * @internal
 */
function createAsyncRunner<T>(element: Element, debugType: string, updater: (value: T) => void) {
  let activeVersion = 0;
  let isDisposed = false;
  let isCleanupRegistered = false;

  const runUpdate = (targetValue: T, isAsync: boolean) => {
    if (isDisposed) return;
    untracked(() => {
      try {
        updater(targetValue);
        debug.domUpdated(
          '[atom-binding]',
          element,
          isAsync ? `${debugType} (async)` : debugType,
          targetValue
        );
      } catch (error) {
        debug.error(
          '[atom-binding]',
          `Updater failed: "${debugType}"${isAsync ? '' : ' (static)'}`,
          error
        );
      }
    });
  };

  return (value: T | Promise<T>) => {
    const version = ++activeVersion;

    if (!isPromise(value)) {
      runUpdate(value, false);
      return;
    }

    if (!isCleanupRegistered) {
      onCleanup(element, () => {
        isDisposed = true;
      });
      isCleanupRegistered = true;
    }

    value.then(
      (resolved) => {
        if (version === activeVersion) {
          runUpdate(resolved, true);
        }
      },
      (error) => {
        if (version === activeVersion && !isDisposed) {
          debug.error('[atom-binding]', `Updater failed: "${debugType}"`, error);
        }
      }
    );
  };
}

const isReactiveSource = (source: unknown): boolean =>
  isAtom(source) || typeof source === 'function';

function scheduleEffect(
  element: Element,
  hasReactive: boolean,
  name: string,
  run: () => void
): void {
  if (activeCollector) {
    activeCollector.push({ isReactive: hasReactive, run });
    return;
  }
  if (hasReactive) {
    const fx = effect(run, { name });
    onCleanup(element, () => fx.dispose());
  } else {
    run();
  }
}

function registerEffect<T>(
  element: Element,
  hasReactive: boolean,
  collect: () => T | Promise<T>,
  updater: (value: T) => void,
  debugType: string
): void {
  const runner = createAsyncRunner(element, debugType, updater);
  scheduleEffect(element, hasReactive, debugType, () => runner(collect()));
}

/**
 * Logic: Reactive Value Binding
 * Establishes a reactive effect between a single source and a DOM element.
 *
 * Lifecycle: Resource Linking
 * The created effect is automatically registered with the global `registry`
 * and bound to the element's lifecycle for synchronous disposal.
 *
 * @internal
 */
export function registerReactiveEffect<T>(
  element: Element,
  source: AsyncReactiveValue<T>,
  updater: (value: T) => void,
  debugType: string
): void {
  registerEffect(
    element,
    isReactiveSource(source),
    () => getSourceValue(source),
    updater,
    debugType
  );
}

/**
 * Optimization: Multi-Source Reactive Binding
 * Establishes a reactive effect between a map of sources and a DOM element.
 *
 * Optimization: Single-pass Collection
 * Replaces multiple array methods (map/filter/forEach) with a single for-loop
 * to reduce memory allocation and GC pressure during state changes.
 *
 * @internal
 */
export function registerMapEffect<T>(
  element: Element,
  sourceMap: Record<string, AsyncReactiveValue<T>> | Map<string, AsyncReactiveValue<T>>,
  updater: (map: Map<string, T>) => void,
  debugType: string
): void {
  const entries =
    sourceMap instanceof Map ? Array.from(sourceMap.entries()) : Object.entries(sourceMap);

  const hasReactive = entries.some(([, source]) => isReactiveSource(source));

  const collect = () => {
    const resolvedMap = new Map<string, T>();
    const promises: Promise<void>[] = [];

    for (const [key, source] of entries) {
      const value = getSourceValue(source);

      if (isPromise(value)) {
        promises.push(
          (value as Promise<T>).then((resolvedValue) => {
            resolvedMap.set(key, resolvedValue);
          })
        );
      } else {
        resolvedMap.set(key, value as T);
      }
    }

    if (promises.length > 0) {
      return Promise.all(promises).then(() => resolvedMap);
    }
    return resolvedMap;
  };

  registerEffect(element, hasReactive, collect, updater, debugType);
}

export function withBatchedEffects(element: Element, collect: () => void): void {
  const tasks: BatchedTask[] = [];
  const previousCollector = activeCollector;
  activeCollector = tasks;
  try {
    collect();
  } finally {
    activeCollector = previousCollector;
  }

  if (tasks.length === 0) return;

  const hasReactive = tasks.some((task) => task.isReactive);

  // Constraint: Binding Isolation
  // A source that throws while being read must not stop its siblings, matching
  // the behavior of chained bindings that each own a separate effect.
  const runAll = () => {
    for (let i = 0; i < tasks.length; i++) {
      try {
        tasks[i]?.run();
      } catch (error) {
        debug.error('[atom-binding]', 'Updater failed: "batch"', error);
      }
    }
  };

  scheduleEffect(element, hasReactive, 'batch', runAll);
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
      $element.on(eventOrMap, handler);
      onCleanup(element, () => $element.off(eventOrMap, handler));
    }
  } else {
    $element.on(eventOrMap);
    onCleanup(element, () => $element.off(eventOrMap));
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

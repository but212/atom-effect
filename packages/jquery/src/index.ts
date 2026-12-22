/**
 * @module AEJEntry
 *
 * Responsibility:
 * Main entry point for the `atom-effect-jquery` package. Orchestrates library
 * initialization, global JQuery patches, and reactive registry lifecycles.
 *
 * Design Intent:
 * Provides a low-friction "drop-in" experience for existing JQuery projects
 * while maintaining strict memory safety through MutationObserver-based
 * automatic cleanup.
 */
import {
  atom,
  batch,
  computed,
  effect,
  isAtom,
  isPromise,
  aeNextTick as nextTick,
} from '@but212/atom-effect';
import $ from 'jquery';

import {
  bindAttr,
  bindClass,
  bindCss,
  bindElementOptions,
  bindHtml,
  bindOn,
  bindProp,
  bindText,
  bindVisibility,
  mountComponent,
} from '@/chainable';
import { debug } from '@/debug';
import { getNodeType } from '@/dom-guard';
import { bindChecked, createInputBinding } from '@/input-binding';
import { disablejQueryOverrides, enablejQueryOverrides } from '@/jquery-patch';
import { applyListBinding } from '@/list';
import {
  cleanupTree,
  configureAutoCleanup,
  disableAutoCleanup,
  enableAutoCleanup,
} from '@/registry';
import type {
  AEJConfig,
  AsyncReactiveValue,
  BindingOptions,
  ComponentFn,
  CssBindings,
  CssValue,
  ListOptions,
  PrimitiveValue,
  ReadonlyAtom,
  ValOptions,
  WritableAtom,
} from '@/types';

function atomEachElement(
  jqueryCollection: JQuery,
  callback: (element: HTMLElement) => void
): JQuery {
  for (let i = 0, len = jqueryCollection.length; i < len; i++) {
    const node = jqueryCollection[i];
    if (node && getNodeType(node) === Node.ELEMENT_NODE) callback(node as HTMLElement);
  }
  return jqueryCollection;
}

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

// Register all `$.fn.atom*` methods on jQuery's prototype.
$.fn.atomText = function <T>(
  source: AsyncReactiveValue<T>,
  formatter?: (rawValue: T) => string
): JQuery {
  return atomEachElement(this, (element) => bindText(element, source, formatter));
};

$.fn.atomHtml = function (source: AsyncReactiveValue<string>): JQuery {
  return atomEachElement(this, (element) => bindHtml(element, source));
};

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
  return atomEachElement(this, (element) => bindElementOptions(element, options));
};

$.fn.atomUnbind = function (this: JQuery): JQuery {
  return atomEachElement(this, (element) => cleanupTree(element));
};

$.fn.atomUnmount = $.fn.atomUnbind;

$.fn.atomMount = function <P>(this: JQuery, component: ComponentFn<P>, props?: P): JQuery {
  return atomEachElement(this, (element) => mountComponent(element, component, props));
};

$.fn.atomList = function <T>(
  this: JQuery,
  source: ReadonlyAtom<T[]>,
  options: ListOptions<T>
): JQuery {
  return atomEachElement(this, (element) => applyListBinding(element, source, options));
};

export function initAEJ(config: AEJConfig = {}): void {
  const { patch = true, autoCleanup = true } = config;

  // Reason: Disable existing overrides first to ensure a clean state and prevent
  // double-patching if the library is re-initialized with different settings.
  disablejQueryOverrides();
  if (patch !== false) {
    const patchOptions = typeof patch === 'object' ? patch : {};
    enablejQueryOverrides(patchOptions);
  }

  // Security: The MutationObserver safety net is the primary defense against memory
  // leaks in long-running Single Page Applications (SPAs).
  configureAutoCleanup(autoCleanup);
}

// Logic: Legacy Auto-Initialization
// Automatically initializes the library on DOM ready to support traditional
// JQuery script tag usage. Can be disabled via global configuration.
$(() => {
  const currentWindow = window as { AEJ_NO_AUTO_INIT?: boolean };
  if (!currentWindow.AEJ_NO_AUTO_INIT) initAEJ();
});

export { disablejQueryOverrides, enablejQueryOverrides } from '@/jquery-patch';
export { disableAutoCleanup, enableAutoCleanup };

/**
 * Role: Manual Memory Management
 * Performs a deep recursive cleanup on a node and its entire Shadow DOM subtrees.
 *
 * When to use:
 * - If `autoCleanup` is disabled and you are removing elements from the DOM.
 * - To immediately release reactive resources before a large container removal.
 *
 * @param element The element or JQuery collection to clean up.
 *
 * @example
 * ```typescript
 * import { cleanup } from '@but212/atom-effect-jquery';
 *
 * // Cleanup a specific container after manual removal
 * $('.old-widget').remove();
 * cleanup($('.old-widget'));
 * ```
 */
export function cleanup(element: Element | JQuery): void {
  if (element instanceof Element) {
    cleanupTree(element);
  } else {
    element.each((_, currentElement) => cleanupTree(currentElement));
  }
}

$.extend({
  atom,
  computed,
  effect,
  batch,
  isAtom,
  isPromise,
  nextTick,
  debug,
  initAEJ,
});

export type {
  ComputedAtom,
  ReadonlyAtom,
  WritableAtom,
} from '@but212/atom-effect';

export type {
  BindingOptions,
  ComponentFn,
  CssBindings,
  CssValue,
  EffectCleanup,
  EffectResult,
  EqualFn,
  ListOptions,
  PrimitiveValue,
  ReactiveValue,
  ValOptions,
} from '@/types';

export default $;

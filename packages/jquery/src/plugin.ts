/**
 * @module AEJPlugin
 *
 * Responsibility:
 * Single jQuery prototype (`$.fn`) adapter entry. Attaches all reactive
 * `atom*` methods to `$.fn` without polluting pure DOM binding modules
 * with import-time side effects.
 */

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
} from '@/bindings/chainable';
import { bindChecked, createInputBinding } from '@/bindings/input-binding';
import { applyListBinding } from '@/bindings/list';
import { cleanupTree } from '@/core/registry';
import type {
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
import { atomEachElement } from '@/utils';
import { debug } from '@/utils/debug';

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

/** Registers all `$.fn.atom*` methods on jQuery's prototype. @internal */
export function registerJQueryPlugin(): void {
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
    return bindKeyMap(
      this,
      classNameOrMap,
      condition,
      '[atomClass] condition required.',
      bindClass
    );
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
}

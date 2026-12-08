/**
 * @module AEJPatch
 *
 * Responsibility:
 * Patches jQuery prototype methods to integrate AEJ's auto-batching
 * and automated lifecycle management (hydration/cleanup).
 */

import { batch } from '@but212/atom-effect';
import $ from 'jquery';
import {
  cleanupDescendants,
  cleanupTree,
  preserveDetached,
  preserveDuringRemoval,
  withRemovalBatch,
} from '@/core/registry';
import type { PatchOptions } from '@/types';
import { getParentNode } from '@/utils';

/** Calls the original unpatched `$.fn.on`, bypassing event auto-batching. @internal */
export function rawOn($element: JQuery, ...args: unknown[]): JQuery {
  return (originals?.on ?? $.fn.on).apply($element, args as Parameters<typeof $.fn.on>);
}

/** Calls the original unpatched `$.fn.off`. @internal */
export function rawOff($element: JQuery, ...args: unknown[]): JQuery {
  return (originals?.off ?? $.fn.off).apply($element, args as Parameters<typeof $.fn.off>);
}

/** Alias for common jQuery event handler types. @internal */
type EventHandler = JQuery.EventHandlerBase<unknown, JQuery.TriggeredEvent>;

/** A mapping of original user-defined handlers to their batch-wrapped counterparts. */
const handlerMap = new WeakMap<EventHandler, EventHandler>();

/** Internal union type for various jQuery event map values. @internal */
type JQueryEventHandler = EventHandler | boolean;

/** Metadata storing references to native jQuery methods before patching. */
type OriginalMethods = {
  on: typeof $.fn.on;
  one: typeof $.fn.one;
  off: typeof $.fn.off;
  remove: typeof $.fn.remove;
  empty: typeof $.fn.empty;
  detach: typeof $.fn.detach;
};

/** Global storage for native jQuery methods to allow restoration. */
let originals: OriginalMethods | null = null;

/**
 * Logic: Event Auto-Batching
 * Wraps a standard event handler function in a reactive batch.
 *
 * Optimization: Hot-Path Performance
 * Removed Option utility to minimize overhead in event hot-paths.
 * @internal
 */
const wrapHandler = (eventHandler: EventHandler): EventHandler => {
  const cached = handlerMap.get(eventHandler);
  if (cached) return cached;

  const wrapped: EventHandler = function (this: unknown, ...args: unknown[]) {
    return batch(() => eventHandler.apply(this, args as Parameters<EventHandler>));
  };

  handlerMap.set(eventHandler, wrapped);
  return wrapped;
};

function wrapEventMethod<TMethod extends (...args: never[]) => JQuery>(
  original: TMethod,
  processor: (eventHandler: EventHandler) => EventHandler
): TMethod {
  return function (this: JQuery, ...args: unknown[]) {
    const firstArgument = args[0];
    if (firstArgument && typeof firstArgument === 'object') {
      const map = firstArgument as Record<string, JQueryEventHandler | undefined>;
      const resultMap: Record<string, JQueryEventHandler | undefined> = {};
      for (const key in map) {
        if (Object.hasOwn(map, key)) {
          const eventHandler = map[key];
          resultMap[key] =
            typeof eventHandler === 'function' ? processor(eventHandler) : eventHandler;
        }
      }
      args[0] = resultMap;
    } else {
      // Standard jQuery signature: .on( types [, selector ] [, data ], handler )
      // We scan for function arguments to wrap/unwrap them.
      for (let i = 1; i < args.length; i++) {
        if (typeof args[i] === 'function') {
          args[i] = processor(args[i] as EventHandler);
        }
      }
    }
    return original.apply(this, args as Parameters<TMethod>);
  } as unknown as TMethod;
}

function removeWithLifecycle(
  collection: JQuery,
  targets: JQuery,
  original: OriginalMethods['detach'],
  cleanup: boolean
): JQuery {
  // Account for pending removals before any teardown or disconnected callback can
  // remove a later target. An earlier removal must not dispose a replacement binding.
  for (let i = 0; ; i++) {
    const target = targets[i];
    if (target == null) break;
    if (!getParentNode(target)) preserveDetached(target, !cleanup);
  }
  if (cleanup && targets[1] != null) {
    // Tear down every target before a disconnected callback can reach a later target.
    for (let i = 0; ; i++) {
      const target = targets[i];
      if (target == null) break;
      cleanupTree(target);
    }
  }

  const remove = () => {
    // Match jQuery's indexed iteration: callbacks can change length during removal.
    for (let i = 0; ; i++) {
      const target = targets[i];
      if (target == null) break;
      // A callback may have installed new bindings since the initial pass.
      if (cleanup) cleanupTree(target);
      // Keep the item as-is, including nested jQuery collections.
      preserveDuringRemoval(target, () => original.call($([target])), !cleanup);
    }
  };
  if (targets.length > 1) withRemovalBatch(remove);
  else remove();
  return collection;
}

/**
 * Logic: Core jQuery Patch Orchestration
 * Enables global patches for jQuery to integrate reactive state management.
 *
 * Logic: Strategy
 * - Events: Wraps handlers in `batch()` to coalesce state updates.
 * - Lifecycle: Hooks into DOM removal to trigger reactive resource cleanup.
 *
 * @internal
 */
export function enablejQueryOverrides(options: PatchOptions = {}): void {
  if (originals !== null) return;

  const { events = true, lifecycle = true } = options;

  originals = {
    on: $.fn.on,
    one: $.fn.one,
    off: $.fn.off,
    remove: $.fn.remove,
    empty: $.fn.empty,
    detach: $.fn.detach,
  };
  const originalMethods = originals;

  if (lifecycle) {
    $.fn.remove = function (this: JQuery, selector?: string) {
      return removeWithLifecycle(
        this,
        selector ? this.filter(selector) : this,
        originalMethods.remove,
        true
      );
    };

    $.fn.empty = function (this: JQuery) {
      for (const element of this) {
        if (element?.hasChildNodes()) {
          cleanupDescendants(element);
        }
      }
      return originalMethods.empty.call(this);
    };

    $.fn.detach = function (this: JQuery, selector?: string) {
      return removeWithLifecycle(
        this,
        selector ? this.filter(selector) : this,
        originalMethods.detach,
        false
      );
    };
  }

  if (events) {
    $.fn.on = wrapEventMethod(originalMethods.on, wrapHandler);
    $.fn.one = wrapEventMethod(originalMethods.one, wrapHandler);
    $.fn.off = wrapEventMethod(
      originalMethods.off,
      (eventHandler) => handlerMap.get(eventHandler) ?? eventHandler
    );
  }
}

/**
 * Logic: Patch Restoration
 * Restores jQuery prototype methods to their original native state.
 * @internal
 */
export function disablejQueryOverrides(): void {
  if (originals === null) return;

  $.fn.on = originals.on;
  $.fn.one = originals.one;
  $.fn.off = originals.off;
  $.fn.remove = originals.remove;
  $.fn.empty = originals.empty;
  $.fn.detach = originals.detach;

  originals = null;
}

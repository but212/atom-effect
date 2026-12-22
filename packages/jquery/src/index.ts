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

import { disablejQueryOverrides, enablejQueryOverrides } from '@/core/jquery-patch';
import { registerJQueryPlugin } from '@/plugin';
import type { AEJConfig } from '@/types';
import { debug } from '@/utils/debug';

registerJQueryPlugin();

// Ships the `JQuery`/`JQueryStatic` augmentations in the emitted declarations.
export type {} from './global';

import {
  cleanupTree,
  configureAutoCleanup,
  disableAutoCleanup,
  enableAutoCleanup,
} from './core/registry';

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

export { disablejQueryOverrides, enablejQueryOverrides } from '@/core/jquery-patch';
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

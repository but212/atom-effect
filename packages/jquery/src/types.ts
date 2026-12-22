/**
 * @module AEJReactiveTypes
 *
 * Responsibility:
 * Defines the core type system for reactive JQuery bindings, including lifecycle
 * hooks, polymorphic inputs, and component specifications.
 *
 * Design Intent:
 * Provides a type-safe interface for declarative DOM manipulation while
 * ensuring compatibility with the underlying atom-effect core.
 */

import type {
  aeNextTick,
  atom,
  batch,
  computed,
  EffectCleanup,
  effect,
  isAtom,
  isPromise,
  ReadonlyAtom,
  WritableAtom,
} from '@but212/atom-effect';
import type { debug } from '@/debug';
import type { CleanupRoot } from '@/registry';

/**
 * Role: Lifecycle Teardown
 * Encapsulates cleanup logic executed during the unmount phase.
 */
export interface ComponentLifecycle {
  /** Task to release resources, observers, or listeners. */
  unmount: EffectCleanup;
}

/** The result of a reactive effect function, which may include cleanup logic. */
export type EffectResult = undefined | EffectCleanup | ComponentLifecycle;

/**
 * Logic: Equality Comparison
 * Used to optimize reactivity by preventing updates when values are
 * logically equivalent, even if object references have changed.
 */
export type EqualFn<T> = (first: T, second: T) => boolean;

/**
 * Supports raw values, reactive atoms, or functional getters.
 *
 * @public
 */
export type ReactiveValue<T> = T | ReadonlyAtom<T> | (() => T);

/**
 * A value that can be a static literal, a reactive atom, a promise, or a getter
 * function that returns any of these.
 *
 * When to use:
 * - CSS or Attribute bindings that require data from an asynchronous source.
 * - Integration with fetch-based reactive atoms where values resolve over time.
 *
 * @public
 */
export type AsyncReactiveValue<T> =
  | T
  | ReadonlyAtom<T | Promise<T>>
  | Promise<T>
  | (() => T | Promise<T>);

/** Supported primitive types for attribute and property bindings. */
export type PrimitiveValue = string | number | boolean | null | undefined;

/**
 * Reason: Unit Standardization
 * Tuples allow for reactive numeric values to be automatically suffixed
 * with a unit string (e.g., 'px', '%') during DOM synchronization.
 */
export type CssValue =
  | AsyncReactiveValue<string | number>
  | [source: AsyncReactiveValue<number>, unit: string];

/** A mapping of CSS property names to their reactive values. */
export type CssBindings = Record<string, CssValue>;

/**
 * Declaration of reactive bindings for a DOM element.
 *
 * Logic: Binding Strategy Map
 * Maps reactive sources to specific DOM manipulation strategies (text, class,
 * val, etc.). This declarative structure allows the engine to batch updates
 * and optimize resource cleanup automatically.
 *
 * @public
 * @example
 * // Single element binding
 * $('#user-card').bind({
 *   text: [nameAtom, (v) => `Hello, ${v}`],
 *   class: { 'is-active': isActiveAtom },
 *   css: { color: themeColorAtom },
 *   on: { click: () => console.log('Clicked!') }
 * });
 */
/** @internal */
export type UnwrapAsyncReactiveValue<T> = Awaited<
  T extends ReadonlyAtom<infer U> ? U : T extends () => infer U ? U : T
>;

export interface BindingOptions<T = unknown, TText = unknown> {
  /** Binds the element's text content. Can include an optional formatter. */
  text?:
    | TText
    | [
        source: TText,
        formatter?: ((v: UnwrapAsyncReactiveValue<TText>) => string) | null | undefined,
      ];
  /** Binds the element's inner HTML. Use with caution for untrusted content. */
  html?: AsyncReactiveValue<string>;
  /** Toggles CSS classes based on reactive conditions. */
  class?: Record<string, AsyncReactiveValue<boolean>>;
  /** Binds CSS styles reactively. */
  css?: CssBindings;
  /** Binds HTML attributes reactively. */
  attr?: Record<string, AsyncReactiveValue<PrimitiveValue>>;
  /** Binds DOM properties reactively. */
  prop?: Record<string, AsyncReactiveValue<unknown>>;
  /** Toggles element visibility (`display: block/none`) based on a condition. */
  show?: AsyncReactiveValue<boolean>;
  /** Hides the element (`display: none`) when the condition is true. */
  hide?: AsyncReactiveValue<boolean>;
  /** Two-way binding for form input values. */
  val?: WritableAtom<T> | [atom: WritableAtom<T>, options?: ValOptions<T> | null | undefined];
  /** Two-way binding for checkbox and radio checked states. */
  checked?: WritableAtom<boolean>;
  /** Registers event listeners with automatic lifecycle management. */
  on?: Record<string, (event: JQuery.Event) => void>;
}

/** Supported key types for identifying items in a reactive list. */
export type ListKey = string | number;

/** Valid return types for a list item render function. */
export type ListRenderResult = string | Element | DocumentFragment | JQuery;

/** A function that extracts a unique identity key from a list item. */
export type ListKeyFn<T> = (item: T, index: number) => ListKey;

/**
 * Configuration options for reactive list rendering.
 *
 * Optimization: DOM Reconciliation
 * Uses unique keys for identity tracking to minimize DOM churn by reordering
 * existing elements instead of re-rendering the entire list when data changes.
 *
 * @public
 * @example
 * const items = atom([{ id: 1, text: 'A' }, { id: 2, text: 'B' }]);
 *
 * $('#list').list(items, {
 *   key: 'id',
 *   render: (item) => `<li>${item.text}</li>`,
 *   onAdd: ($element) => $element.fadeIn()
 * });
 */
export interface ListOptions<T> {
  /** The property name or function used to extract unique keys. */
  key: keyof T | ListKeyFn<T>;
  /** Function to generate the DOM representation for an item. */
  render: (item: T, index: number) => ListRenderResult;
  /** Optional callback to apply bindings to the rendered element. */
  bind?: ($element: JQuery, item: T, index: number) => void;
  /** Optional callback triggered when an item's data is updated. */
  update?: ($element: JQuery, item: T, index: number) => void;
  /** Callback triggered when a new element is added to the list. */
  onAdd?: ($element: JQuery) => void;
  /** Callback triggered when an element is removed (can be used for transitions). */
  onRemove?: ($element: JQuery) => Promise<void> | void;
  /** Content to display when the list is empty. */
  empty?: ListRenderResult;
  /** Event handlers bound to individual list items. */
  events?: Record<string, (item: T, index: number, e: JQuery.TriggeredEvent) => void>;
  /** Optional function for custom item equality checks. */
  isEqual?: EqualFn<T>;
}

/** Options for customizing two-way value bindings. */
export interface ValOptions<T> {
  /** Time in milliseconds to delay atom synchronization after user input. */
  debounce?: number;
  /** The DOM event used to trigger synchronization (e.g., 'change'). */
  event?: string;
  /** Function to parse the DOM string value into the atom's type. */
  parse?: (rawValue: string) => T;
  /** Function to format the atom's value for DOM display. */
  format?: (v: T) => string;
  /** Function for custom value equality checks. */
  equal?: EqualFn<T>;
}

/** Definition for a mountable component that manages its own reactive lifecycle. */
export type ComponentFn<P = Record<string, unknown>> = ($element: JQuery, props: P) => EffectResult;

/**
 * Options for customizing jQuery core method overrides.
 *
 * @public
 */
export interface PatchOptions {
  /**
   * Automatically wraps .on()/.one() callbacks in $.batch() for reactivity.
   * @default true
   */
  events?: boolean;
  /**
   * Hooks .remove()/.empty()/.detach() for automatic resource cleanup.
   * @default true
   */
  lifecycle?: boolean;
}

/**
 * Global configuration settings for the library.
 *
 * @public
 */
export interface AEJConfig {
  /**
   * Configuration for jQuery prototype patches.
   * Set to false to disable all automated overrides.
   */
  patch?: boolean | PatchOptions;
  /**
   * Configuration for the automated MutationObserver cleanup system.
   * Set to false to manage reactive resource disposal manually.
   */
  autoCleanup?: boolean | { root: CleanupRoot };
}

export type { EffectCleanup, ReadonlyAtom, WritableAtom };

declare global {
  var __ATOM_DEBUG__: boolean | undefined;

  interface Window {
    $: JQueryStatic;
    jQuery: JQueryStatic;
    AEJ_NO_AUTO_INIT?: boolean;
  }

  /**
   * Extensions to the global jQuery object ($).
   *
   * @public
   */
  interface JQueryStatic {
    atom: typeof atom;
    computed: typeof computed;
    effect: typeof effect;
    batch: typeof batch;
    isAtom: typeof isAtom;
    isPromise: typeof isPromise;
    nextTick: typeof aeNextTick;
    debug: typeof debug;

    /**
     * Role: Library Orchestrator
     * Initializes Atom-Effect jQuery with the specified configuration.
     *
     * When to use:
     * - At the application entry point to configure global reactive behavior.
     * - During runtime to toggle debugging or change auto-cleanup roots.
     *
     * Caution: Memory Leaks
     * If both `patch` and `autoCleanup` are disabled, the engine cannot track
     * DOM removal. You MUST call `cleanup(element)` manually to prevent
     * memory leaks.
     *
     * @param config Configuration options for patches and cleanup safety nets.
     *
     * @example
     * ```typescript
     * import { initAEJ } from '@but212/atom-effect-jquery';
     *
     * initAEJ({
     *   patch: true,
     *   autoCleanup: { root: document.getElementById('app') }
     * });
     * ```
     */
    initAEJ(config?: AEJConfig): void;
  }

  /**
   * Extensions to the jQuery instance object (fn).
   *
   * @public
   */
  interface JQuery<TElement = HTMLElement> {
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
     * $('.count-display').atomText(counterAtom, (value) => `Total: ${value}`);
     * ```
     */
    atomText<T>(source: AsyncReactiveValue<T>, format?: (value: T) => string): this;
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
    atomHtml(source: AsyncReactiveValue<string>): this;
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
    atomClass(classNameOrMap: string, condition: AsyncReactiveValue<boolean>): this;
    atomClass(classNameOrMap: Record<string, AsyncReactiveValue<boolean>>): this;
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
    atomCss(propOrMap: string, source: CssValue, unit?: string): this;
    atomCss(propOrMap: CssBindings): this;
    /**
     * Binds HTML attributes to reactive sources.
     *
     * @example
     * ```typescript
     * $('.link').atomAttr('href', urlAtom);
     * ```
     */
    atomAttr(nameOrMap: string, source: AsyncReactiveValue<PrimitiveValue>): this;
    atomAttr(nameOrMap: Record<string, AsyncReactiveValue<PrimitiveValue>>): this;
    /**
     * Binds DOM properties directly to reactive sources.
     *
     * @example
     * ```typescript
     * $('.input').atomProp('disabled', disabledAtom);
     * ```
     */
    atomProp<T>(nameOrMap: string, source: AsyncReactiveValue<T>): this;
    atomProp(nameOrMap: Record<string, AsyncReactiveValue<unknown>>): this;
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
    atomShow(condition: AsyncReactiveValue<boolean>): this;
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
    atomHide(condition: AsyncReactiveValue<boolean>): this;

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
    atomVal<T>(atom: WritableAtom<T>, options?: ValOptions<T>): this;

    /**
     * Performs two-way binding for checkbox and radio button checked states.
     *
     * @param atom The writable atom to synchronize with the checked state.
     * @returns The original jQuery collection for chaining.
     */
    atomChecked(atom: WritableAtom<boolean>): this;

    /**
     * Binds a reactive event listener to elements.
     *
     * @param event The name of the DOM event.
     * @param handler The event handler, or `false` to prevent default and stop propagation.
     * @returns The original jQuery collection for chaining.
     */
    atomOn(event: string, handler: ((event: JQuery.Event) => void) | false): this;

    /**
     * A unified entry point for declaring multiple reactive bindings in a single call.
     *
     * When to use:
     * - Recommended for efficiently initializing multiple bindings on an element.
     * - Suitable for maintaining organized declarations in complex UIs.
     *
     * Logic: Task Orchestration
     * Iterates through the provided configuration and executes the corresponding
     * binding tasks in a predefined, deterministic order.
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
    atomBind<T = unknown, TText = unknown>(options: BindingOptions<T, TText>): this;

    /**
     * Synchronizes an element's children with a reactive list source.
     *
     * When to use:
     * - Recommended for rendering dynamic collections with high-performance O(N) updates.
     * - Suitable for lists requiring complex item templates or delegated event handling.
     *
     * @param source The reactive atom containing the array of items.
     * @param options Configuration for rendering, identification, and lifecycle hooks.
     * @returns The original jQuery collection for chaining.
     *
     * @example
     * ```typescript
     * $('#todo-list').atomList(todosAtom, {
     *   key: 'id',
     *   render: (todo) => `<li class="item">${todo.text}</li>`,
     *   events: {
     *     'click .remove': (todo, index, e) => removeTodo(todo.id)
     *   }
     * });
     * ```
     */
    atomList<T>(source: ReadonlyAtom<T[]>, options: ListOptions<T>): this;

    /**
     * Logic: Component Lifecycle Orchestration
     * Initializes and mounts a reactive UI component onto a jQuery collection.
     *
     * When to use:
     * - Initialize complex UI modules with internal reactive effects or listeners.
     * - Build reusable "Logic Units" that require dedicated cleanup phases.
     *
     * Lifecycle: Execution Pipeline
     * 1. Cleanup: Existing reactive bindings on the target are destroyed to prevent conflicts.
     * 2. Isolation: Component executes within `untracked` and `batch` scopes to prevent
     *    dependency leaks to/from the parent context.
     * 3. Registration: Teardown hooks are registered for automatic execution on DOM removal.
     *
     * @example
     * ```typescript
     * // 1. Define a component
     * const MyCounter = ($element, props) => {
     *   const count = $.atom(0);
     *   const fx = $.effect(() => $element.text(`${props.title}: ${count.value}`));
     *   return () => fx.dispose(); // Teardown hook
     * };
     *
     * // 2. Mount onto a collection
     * $('.counter-host').atomMount(MyCounter, { title: 'Click Count' });
     * ```
     */
    atomMount<P>(comp: ComponentFn<P>, props?: P): this;

    /**
     * Unmounts reactive components and cleans up resources.
     */
    atomUnmount(): this;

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
    atomUnbind(): this;
  }
}

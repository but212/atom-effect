/**
 * @module AEJInputBinding
 *
 * Responsibility:
 * Orchestrates two-way reactive synchronization for form controls (input,
 * textarea, select). Handles IME composition, cursor stability,
 * and recursion prevention via closure-scoped bitmask flags.
 *
 * Design Intent:
 * Prefers closure-scoped bindings over class instances to eliminate class boilerplate,
 * ensure static context lookup optimization, and prevent dynamic hidden class polymorphism in V8.
 */

import { type EffectObject, effect, untracked } from '@but212/atom-effect';
import $ from 'jquery';
import { SYSTEM_BINDING } from '@/constants';
import { markInternal } from '@/core/jquery-patch';
import type { ValOptions, WritableAtom } from '@/types';
import { debug } from '@/utils/debug';

type FormElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

function isFocused(element: HTMLElement): boolean {
  const root = element.getRootNode();
  return 'activeElement' in root && root.activeElement === element;
}

/**
 * Checks if the element type supports selection API.
 * Accessing selection properties on unsupported types (e.g. input[type=number]) throws.
 * @internal
 */
function supportsSelection(
  element: HTMLElement
): element is HTMLInputElement | HTMLTextAreaElement {
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement) {
    const type = element.type;
    return !type || /^(?:text|search|url|tel|password)$/.test(type);
  }
  return false;
}

let instanceCounter = 0;

type EventQueue = readonly { namespace: string | false }[];
type EventBuckets = Record<string, EventQueue | undefined>;
const eventData = $ as typeof $ & {
  _data?: {
    (element: HTMLElement, key: 'events'): EventBuckets | undefined;
    (element: HTMLElement, key: 'handle'): EventListener | undefined;
  };
};

type SetupHook = (
  this: EventTarget,
  data: unknown,
  namespaces: string[],
  dispatch: EventListener
) => boolean | undefined;

interface EventHooks {
  bindType?: string;
  setup?: SetupHook;
  remove?(this: EventTarget, handler: { namespace: string | false }): void;
  teardown?(this: EventTarget, namespaces: string[], dispatch?: EventListener): boolean | undefined;
}

interface EventAdd {
  type: string;
  dispatch?: EventListener | undefined;
  // Nested bindings can join a queue before its setup completes.
  setup?: { queue: EventQueue | undefined; dependents: Set<() => void> } | undefined;
}

interface EventTurn {
  adding: EventAdd[];
  removing: boolean;
  pending: (() => void)[];
  pendingRemovals: Set<string>;
  draining: boolean;
}
const eventTurns = new WeakMap<HTMLElement, EventTurn>();
const failedSetups = new WeakSet<EventQueue>();

function eventHooks() {
  return $.event.special as Record<string, EventHooks | undefined>;
}

function overrideHooks(type: string, original: EventHooks, overrides: Partial<EventHooks>) {
  const table = eventHooks();
  const overrideDescriptors = Object.getOwnPropertyDescriptors(overrides);
  const installed: EventHooks = Object.create(original, overrideDescriptors);
  table[type] = installed;
  return () => {
    for (const key of Reflect.ownKeys(installed)) {
      const current = Object.getOwnPropertyDescriptor(installed, key);
      if (!current) continue;
      const installedDesc = (overrideDescriptors as Record<PropertyKey, PropertyDescriptor>)[key];
      if (
        !installedDesc ||
        current.value !== installedDesc.value ||
        current.get !== installedDesc.get ||
        current.set !== installedDesc.set
      ) {
        Object.defineProperty(original, key, current);
      }
    }
    if (table[type] === installed) table[type] = original;
  };
}

function warnEventFailure(message: string, error: unknown): void {
  try {
    debug.warn(SYSTEM_BINDING.PREFIX, message, error);
  } catch {
    // A diagnostic failure must not interrupt cleanup or mask a registration error.
  }
}

function rollbackDependents(dependents: Iterable<() => void> | undefined): void {
  if (!dependents) return;
  for (const rollbackDependent of dependents) {
    try {
      rollbackDependent();
    } catch (cleanupError) {
      warnEventFailure('Reentrant input registration rollback failed:', cleanupError);
    }
  }
}

function hasLiveHandlers(queue: EventQueue, pendingRemovals: ReadonlySet<string>): boolean {
  for (const { namespace } of queue) {
    if (namespace === false || !namespace.split('.').some((name) => pendingRemovals.has(name))) {
      return true;
    }
  }
  return false;
}

function discardEmptyQueue(element: HTMLElement, events: EventBuckets, type: string): void {
  if (events[type]?.length !== 0 || eventData._data?.(element, 'events') !== events) return;
  const dispatch = eventData._data?.(element, 'handle');
  if (dispatch) EventTarget.prototype.removeEventListener.call(element, type, dispatch);
  delete events[type];
}

function retrySetup(
  element: HTMLElement,
  type: string,
  namespaces: string[],
  queue: EventQueue,
  dispatch: EventListener
): void {
  const hooks = eventHooks()[type];
  try {
    if (!hooks?.setup || hooks.setup.call(element, undefined, namespaces, dispatch) === false) {
      if (eventData._data?.(element, 'events')?.[type] === queue) {
        element.addEventListener(type, dispatch);
      }
    }
    failedSetups.delete(queue);
  } catch (error) {
    try {
      hooks?.teardown?.call(element, namespaces, dispatch);
    } catch (cleanupError) {
      warnEventFailure('Input event setup rollback failed:', cleanupError);
    }
    throw error;
  }
}

function addEvent(
  element: HTMLElement,
  event: string,
  handler: () => void,
  turn: EventTurn,
  rollback: () => void
): void {
  const originalType = event.split('.', 1)[0] ?? '';
  const type = eventHooks()[originalType]?.bindType || originalType;
  const hooks = eventHooks()[type];
  const previous = eventData._data?.(element, 'events')?.[type];
  const frame: EventAdd = { type, dispatch: eventData._data?.(element, 'handle') };
  const namespaces = () => event.split('.').slice(1).sort();
  for (const add of turn.adding) {
    if (add.type === type && add.setup?.queue === previous) add.setup?.dependents.add(rollback);
  }

  let setupFailed = false;
  const setup = hooks?.setup;
  const restore =
    hooks && setup && !previous
      ? overrideHooks(type, hooks, {
          setup(data, names, dispatch) {
            if (this !== element || frame.setup) return setup.call(this, data, names, dispatch);
            frame.dispatch = dispatch;
            frame.setup = {
              queue: eventData._data?.(element, 'events')?.[type],
              dependents: new Set(),
            };
            try {
              return setup.call(this, data, names, dispatch);
            } catch (error) {
              setupFailed = true;
              throw error;
            }
          },
        })
      : undefined;
  turn.adding.push(frame);
  try {
    if (previous && frame.dispatch && failedSetups.delete(previous)) {
      frame.setup = { queue: previous, dependents: new Set() };
      try {
        retrySetup(element, type, namespaces(), previous, frame.dispatch);
      } catch (error) {
        failedSetups.add(previous);
        rollbackDependents(frame.setup.dependents);
        throw error;
      }
    }
    $(element).on(event, handler);
  } catch (error) {
    const events = eventData._data?.(element, 'events');
    const queue = events?.[type];
    if (
      events &&
      queue &&
      queue !== previous &&
      (setupFailed ? queue === frame.setup?.queue : queue.length === 0)
    ) {
      const names = namespaces();
      const dispatch = eventData._data?.(element, 'handle');
      try {
        (eventHooks()[type] ?? hooks)?.teardown?.call(element, names, dispatch);
      } catch (cleanupError) {
        warnEventFailure('Input event setup rollback failed:', cleanupError);
      }
      if (events[type] === queue) {
        if (queue.length === 0) discardEmptyQueue(element, events, type);
        // An in-flight setup can already have handlers from reentrant .on() calls.
        // Finish setup in place rather than dropping those handlers with the queue.
        else if (setupFailed && dispatch) {
          if (hasLiveHandlers(queue, turn.pendingRemovals)) {
            try {
              retrySetup(element, type, names, queue, dispatch);
            } catch (retryError) {
              failedSetups.add(queue);
              rollbackDependents(frame.setup?.dependents);
              warnEventFailure('Input event setup recovery failed:', retryError);
            }
          } else {
            failedSetups.add(queue);
          }
        }
      }
    }
    throw error;
  } finally {
    restore?.();
    turn.adding.pop();
    // .remove() can replace jQuery's event cache while .on() still holds the old dispatcher.
    if (frame.dispatch && frame.dispatch !== eventData._data?.(element, 'handle')) {
      EventTarget.prototype.removeEventListener.call(element, type, frame.dispatch);
    }
  }
}

function ownsHandler(names: string | false, namespace: string): boolean {
  return names !== false && names.split('.').includes(namespace);
}

function guardRemoval(type: string, element: HTMLElement, namespace: string, queue: EventQueue) {
  const hooks = eventHooks()[type];
  if (!hooks?.remove && !hooks?.teardown) return;
  return overrideHooks(type, hooks, {
    remove(handler) {
      if (this !== element || !ownsHandler(handler.namespace, namespace)) {
        return hooks.remove?.call(this, handler);
      }
      try {
        hooks.remove?.call(this, handler);
      } catch (error) {
        // jQuery must reach teardown even if the last handler's remove hook throws.
        warnEventFailure('Input handler cleanup failed:', error);
      }
    },
    teardown(namespaces, dispatch) {
      if (!hooks.teardown) return false;
      if (this !== element || !namespaces.includes(namespace)) {
        return hooks.teardown.call(this, namespaces, dispatch);
      }
      if (failedSetups.has(queue)) return false; // Recovery already ran teardown.
      try {
        return hooks.teardown.call(this, namespaces, dispatch);
      } catch (error) {
        warnEventFailure('Input event teardown failed:', error);
        return false;
      }
    },
  });
}

/**
 * Prepares a two-way input binding so its owner can register disposal before `start()`.
 */
export function createInputBinding<T>(
  target: HTMLElement,
  atom: Pick<WritableAtom<T>, 'value' | 'peek'>,
  options: ValOptions<T>
): { start(rollback: () => void): void; dispose(): void } | undefined {
  const tagName = target.tagName.toLowerCase();
  if (
    !(SYSTEM_BINDING.VALID_INPUT_TAGS as readonly string[]).includes(tagName) &&
    !tagName.includes('-')
  ) {
    debug.warn(SYSTEM_BINDING.PREFIX, `Invalid element <${tagName}> for val.`);
    return;
  }
  const element = target as FormElement;
  const eventNamespace = `.atomBind-${++instanceCounter}`;

  const isMultipleSelect = element.tagName === 'SELECT' && (element as HTMLSelectElement).multiple;

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let reactiveEffect: EffectObject | undefined;
  let isInternalWrite = false;
  let disposed = false;

  const baseEqual = options.equal ?? Object.is;

  const readValue = (): T => {
    if (isMultipleSelect) {
      return Array.from(
        (element as HTMLSelectElement).selectedOptions,
        (opt) => opt.value
      ) as unknown as T;
    }
    return options.parse ? options.parse(element.value) : (element.value as unknown as T);
  };

  const writeToDom = (value: T, formatted: string): void => {
    if (isMultipleSelect) {
      $(element).val(value as string[]);
      return;
    }
    if (supportsSelection(element) && isFocused(element)) {
      try {
        const { selectionStart, selectionEnd } = element;
        element.value = formatted;
        if (selectionStart !== null && selectionEnd !== null) {
          const formattedLength = formatted.length;
          element.setSelectionRange(
            Math.min(selectionStart, formattedLength),
            Math.min(selectionEnd, formattedLength)
          );
        }
      } catch {
        // Retry the write without preserving the selection.
        element.value = formatted;
      }
      return;
    }
    element.value = formatted;
  };

  const areEqual = (first: T, second: T): boolean => {
    if (baseEqual(first, second)) return true;
    if (
      !isMultipleSelect ||
      !Array.isArray(first) ||
      !Array.isArray(second) ||
      first.length !== second.length
    ) {
      return false;
    }
    return first.every((val, i) => Object.is(val, second[i]));
  };

  const formatValue = (value: T): string => {
    if (options.format) return options.format(value);
    if (isMultipleSelect && Array.isArray(value)) return value.join(',');
    return String(value ?? '');
  };

  const isDomUpToDate = (atomValue: T) => {
    if (!areEqual(readValue(), atomValue)) return false;

    // Logic: While the input is focused, we allow minor discrepancies (e.g.,
    // "1.0" in DOM vs 1 in Atom) to avoid disruptive formatting while the user is typing.
    if (isFocused(element)) return true;

    // Multiple Select doesn't use formatting for DOM writes, so matching parsed values is sufficient.
    if (isMultipleSelect) return true;

    return formatValue(atomValue) === element.value;
  };

  const syncToAtom = () => {
    if (disposed || isInternalWrite) return;
    try {
      const domValue = readValue();
      if (!areEqual(atom.peek(), domValue) && !disposed) {
        atom.value = domValue;
      }
    } catch (error) {
      debug.warn(SYSTEM_BINDING.PREFIX, 'syncToAtom failed:', error);
    }
  };

  const syncToDom = () => {
    if (disposed) return;
    const atomValue = atom.value;
    if (disposed) return;
    untracked(() => {
      if (isDomUpToDate(atomValue) || disposed) return;
      isInternalWrite = true;
      try {
        const formatted = formatValue(atomValue);
        if (disposed) return;
        writeToDom(atomValue, formatted);
        debug.domUpdated(SYSTEM_BINDING.PREFIX, $(element), 'val', formatted);
      } catch (error) {
        debug.warn(SYSTEM_BINDING.PREFIX, 'syncToDom failed:', error);
      } finally {
        isInternalWrite = false;
      }
    });
  };

  const handleBlur = () => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    syncToAtom();

    try {
      if (disposed) return;
      const atomValue = atom.peek();
      if (!isDomUpToDate(atomValue) && !disposed) {
        isInternalWrite = true;
        const formatted = formatValue(atomValue);
        if (!disposed) writeToDom(atomValue, formatted);
      }
    } catch (error) {
      debug.warn(SYSTEM_BINDING.PREFIX, 'syncToDom (blur format) failed:', error);
    } finally {
      isInternalWrite = false;
    }
  };

  const debounce = options.debounce ?? SYSTEM_BINDING.INPUT_DEFAULTS.debounce;

  const handleInput = (event?: Event | JQuery.TriggeredEvent) => {
    if (disposed || isInternalWrite) return;

    const native = (event && 'originalEvent' in event ? event.originalEvent : event) as InputEvent;
    // Logic: Synchronization is deferred while an IME composition is active (Standard InputEvent).
    if (native?.isComposing) return;

    if (debounce > 0) {
      clearTimeout(debounceTimer);
      try {
        debounceTimer = setTimeout(syncToAtom, debounce);
      } catch (error) {
        debug.warn(SYSTEM_BINDING.PREFIX, 'syncToAtom failed:', error);
      }
    } else {
      syncToAtom();
    }
  };

  markInternal(handleBlur);
  markInternal(handleInput);

  const rawEventNames = options.event ?? SYSTEM_BINDING.INPUT_DEFAULTS.event;
  // jQuery registers a space-separated event list from right to left.
  const events = rawEventNames
    .trim()
    .split(/\s+/)
    .reverse()
    .map((name) => name + eventNamespace);
  const blurEvent = `blur${eventNamespace}`;
  const namespace = eventNamespace.slice(1);
  const $element = $(element);
  const turn = eventTurns.get(element) ?? {
    adding: [],
    removing: false,
    pending: [],
    pendingRemovals: new Set(),
    draining: false,
  };
  eventTurns.set(element, turn);
  let registration: 'idle' | 'registering' | 'registered' = 'idle';

  const flushPending = () => {
    if (turn.adding.length || turn.removing || turn.draining || !turn.pending.length) return;
    turn.draining = true;
    try {
      for (const start of turn.pending) start();
    } finally {
      turn.pending.length = 0;
      turn.draining = false;
    }
  };

  const removeHandlers = () => {
    if (registration !== 'registered') return;
    if (turn.adding.length || turn.removing) {
      turn.pendingRemovals.add(namespace);
      turn.pending.push(removeHandlers);
      return;
    }
    turn.pendingRemovals.delete(namespace);
    registration = 'idle';
    turn.removing = true;
    const restore: (() => void)[] = [];
    try {
      const buckets = eventData._data?.(element, 'events');
      for (const type of Object.keys(buckets ?? {})) {
        const queue = buckets?.[type];
        if (!queue?.some(({ namespace: names }) => ownsHandler(names, namespace))) continue;
        const unguard = guardRemoval(type, element, namespace, queue);
        if (unguard) restore.push(unguard);
      }
      // Namespace removal lets jQuery find the stored types even if an alias was deleted.
      $element.off(eventNamespace);
    } finally {
      for (const unguard of restore) unguard();
      turn.removing = false;
      flushPending();
    }
  };

  const start = (rollback: () => void) => {
    if (disposed) return;
    registration = 'registering';
    try {
      addEvent(element, blurEvent, handleBlur, turn, rollback);
      for (const event of events) {
        if (disposed) break;
        addEvent(element, event, handleInput, turn, rollback);
      }
    } finally {
      // Even a failed setup may leave earlier handlers to remove.
      registration = 'registered';
      if (disposed) removeHandlers();
      flushPending();
    }
    if (disposed) return;
    // The initial evaluation can synchronously dispose the binding.
    const runningEffect = effect(syncToDom);
    if (disposed) runningEffect.dispose();
    else reactiveEffect = runningEffect;
  };

  return {
    start(rollback) {
      if (turn.removing) {
        turn.pending.push(() => {
          try {
            start(rollback);
          } catch (error) {
            try {
              rollback();
            } catch (cleanupError) {
              warnEventFailure('Deferred input registration rollback failed:', cleanupError);
            }
            warnEventFailure('Deferred input event registration failed:', error);
          }
        });
      } else {
        start(rollback);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const frame of turn.adding) {
        frame.dispatch ??= eventData._data?.(element, 'handle');
      }
      try {
        reactiveEffect?.dispose();
      } finally {
        clearTimeout(debounceTimer);
        removeHandlers();
      }
    },
  };
}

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
import { debug } from '@/debug';
import { rawOff, rawOn } from '@/jquery-patch';
import { onCleanup } from '@/registry';
import type { ValOptions, WritableAtom } from '@/types';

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

/**
 * Creates and activates a two-way input binding, registering its disposal with the element registry.
 */
export function createInputBinding<T>(
  target: HTMLElement,
  atom: Pick<WritableAtom<T>, 'value' | 'peek'>,
  options: ValOptions<T> = {}
): void {
  const tagName = target.tagName.toLowerCase();
  if (
    !(
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    ) &&
    !tagName.includes('-')
  ) {
    debug.warn('[atom-binding]', `Invalid element <${tagName}> for val.`);
    return;
  }
  const element = target as FormElement;
  const $element = $(element);
  const eventNamespace = `.atomBind-${++instanceCounter}`;

  const isMultipleSelect = element.tagName === 'SELECT' && (element as HTMLSelectElement).multiple;
  const canSelect = supportsSelection(element);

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

  const writeToDom = (value: T, formatted: string, focused: boolean): void => {
    if (isMultipleSelect) {
      $element.val(value as string[]);
      return;
    }
    if (canSelect && focused) {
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

  const syncToAtom = () => {
    if (disposed || isInternalWrite) return;
    try {
      const domValue = readValue();
      if (!areEqual(atom.peek(), domValue) && !disposed) {
        atom.value = domValue;
      }
    } catch (error) {
      debug.warn('[atom-binding]', 'syncToAtom failed:', error);
    }
  };

  const writeFormattedToDom = (atomValue: T, debugLabel: string, logUpdate: boolean): void => {
    if (disposed) return;
    let wrote = false;
    try {
      const focused = isFocused(element);
      let formatted: string | undefined;

      if (!isMultipleSelect && !options.parse) {
        formatted = formatValue(atomValue);
        if (element.value === formatted) return;
        if (focused && baseEqual(element.value as unknown as T, atomValue)) return;
      } else if (!areEqual(readValue(), atomValue)) {
        // Proceed to write
      } else if (focused || isMultipleSelect) {
        return;
      } else {
        formatted = formatValue(atomValue);
        if (formatted === element.value) return;
      }

      isInternalWrite = true;
      wrote = true;
      const output = formatted ?? formatValue(atomValue);
      if (disposed) return;
      writeToDom(atomValue, output, focused);
      if (logUpdate) debug.domUpdated('[atom-binding]', element, 'val', output);
    } catch (error) {
      debug.warn('[atom-binding]', debugLabel, error);
    } finally {
      if (wrote) isInternalWrite = false;
    }
  };

  const syncToDom = () => {
    if (disposed) return;
    const atomValue = atom.value;
    if (disposed) return;
    untracked(() => writeFormattedToDom(atomValue, 'syncToDom failed:', true));
  };

  const handleBlur = () => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    syncToAtom();
    writeFormattedToDom(atom.peek(), 'syncToDom (blur format) failed:', false);
  };

  const debounce = options.debounce ?? 0;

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
        debug.warn('[atom-binding]', 'syncToAtom failed:', error);
      }
    } else {
      syncToAtom();
    }
  };

  const rawEventNames = options.event ?? 'input change';
  const events = rawEventNames
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((name) => `${name}${eventNamespace}`)
    .join(' ');
  const blurEvent = `blur${eventNamespace}`;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    try {
      reactiveEffect?.dispose();
    } finally {
      clearTimeout(debounceTimer);
      rawOff($element, eventNamespace);
    }
  };

  onCleanup(element, dispose);

  rawOn($element, blurEvent, handleBlur);
  if (events) {
    rawOn($element, events, handleInput);
  }

  // The initial evaluation can synchronously dispose the binding.
  const runningEffect = effect(syncToDom);
  if (disposed) runningEffect.dispose();
  else reactiveEffect = runningEffect;
}

function syncRadios(radioElement: HTMLInputElement): void {
  if (radioElement.type === 'radio' && radioElement.name) {
    const root = radioElement.form || radioElement.getRootNode();
    const safeName = CSS.escape(radioElement.name);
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

/**
 * Establishes a two-way reactive binding for checkbox and radio checked states.
 */
export function bindChecked(element: HTMLElement, atom: WritableAtom<boolean>): void {
  if (!(element instanceof HTMLInputElement)) {
    debug.warn('[atom-binding]', 'atomChecked called on non-input element');
    return;
  }

  const $element = $(element);
  let disposed = false;
  let reactiveEffect: EffectObject | undefined;

  const onChange = () => {
    if (disposed) return;
    try {
      if (atom.peek() !== element.checked) {
        atom.value = element.checked;
        syncRadios(element);
      }
    } catch (error) {
      debug.warn('[atom-binding]', 'checked syncToAtom failed:', error);
    }
  };

  rawOn($element, 'change.atomRadioSync', onChange);
  onCleanup(element, () => {
    if (disposed) return;
    disposed = true;
    try {
      reactiveEffect?.dispose();
    } finally {
      rawOff($element, 'change.atomRadioSync', onChange);
    }
  });

  // The initial evaluation can synchronously dispose the binding.
  const runningEffect = effect(() => {
    if (disposed) return;
    const isChecked = !!atom.value;
    if (disposed) return;
    untracked(() => {
      try {
        if (element.checked !== isChecked) {
          element.checked = isChecked;
          debug.domUpdated('[atom-binding]', element, 'checked', isChecked);
          if (isChecked) syncRadios(element);
        }
      } catch (error) {
        debug.warn('[atom-binding]', 'checked syncToDom failed:', error);
      }
    });
  });
  if (disposed) runningEffect.dispose();
  else reactiveEffect = runningEffect;
}

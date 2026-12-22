import $ from 'jquery';
import { afterEach, vi } from 'vitest';
import { debug } from '@/utils/debug';

export const silenceConsoleError = () => vi.spyOn(console, 'error').mockImplementation(() => {});

export const silenceConsoleWarn = () => vi.spyOn(console, 'warn').mockImplementation(() => {});

export const silenceDebugError = () => vi.spyOn(debug, 'error').mockImplementation(() => {});

/**
 * Creates a deferred promise with an exposed `resolve` callback.
 */
export function createDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * Set up automatic DOM node cleanup and mock restoration for tests.
 * Returns an `appendToBody` function to register elements.
 */
export function setupDOMCleanup(): {
  appendToBody: (htmlOrEl: string | JQuery | Element) => JQuery;
} {
  const activeElements: JQuery[] = [];

  function appendToBody(htmlOrEl: string | JQuery | Element): JQuery {
    if (htmlOrEl instanceof $) {
      const $element = htmlOrEl as JQuery;
      $element.appendTo(document.body);
      activeElements.push($element);
      return $element;
    }
    const $element = (
      typeof htmlOrEl === 'string' ? $(htmlOrEl) : $(htmlOrEl as Element)
    ) as JQuery;
    $element.appendTo(document.body);
    activeElements.push($element);
    return $element;
  }

  afterEach(() => {
    for (const $element of activeElements) {
      $element.remove();
    }
    activeElements.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  return { appendToBody };
}

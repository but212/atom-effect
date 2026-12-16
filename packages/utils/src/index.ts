export {
  type Err,
  type Ok,
  Result,
} from '@/result';
export { SlotBuffer } from '@/slot-buffer';
export * from '@/types';

/**
 * Determines whether a value is a Promise or a Thenable.
 *
 * When to use:
 * - When you need to handle potentially asynchronous values from third-party
 *   libraries that might not use native Promises.
 *
 * Logic:
 * - Implements a tiered detection strategy. It prioritizes native `Promise`
 *   performance via `instanceof` before falling back to duck-typed thenable
 *   identification for Promises/A+ compatibility.
 *
 * @example
 * if (isPromise(value)) {
 *   value.then(result => console.log(result));
 * }
 */
export function isPromise<T = unknown>(value: unknown): value is PromiseLike<T> {
  return (
    value instanceof Promise ||
    (value !== null &&
      (typeof value === 'object' || typeof value === 'function') &&
      typeof (value as { then?: unknown }).then === 'function')
  );
}

/**
 * Performs a shallow equality comparison between two values.
 *
 * Logic: Strict Comparison
 * Uses `Object.is` for value comparisons to correctly handle `NaN` equality
 * and signed zero distinctions (`+0` vs `-0`).
 *
 * Optimization: Performance
 * Implements early exits for identity matches and counts keys on `b` directly
 * without allocating a second keys array.
 */
export function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;

  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) {
    return false;
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);

  let keysBCount = 0;
  for (const key in objB) {
    if (Object.hasOwn(objB, key) && ++keysBCount > keysA.length) {
      return false;
    }
  }
  if (keysBCount !== keysA.length) {
    return false;
  }

  for (const key of keysA) {
    if (!Object.hasOwn(objB, key) || !Object.is(objA[key], objB[key])) {
      return false;
    }
  }
  return true;
}

/**
 * Aggregates values read from a list of sources into a single shallow object.
 * Object values are merged via `Object.assign`; non-null primitives fall back
 * to index-keyed properties.
 */
export function mergeValues<S, R = Record<string, unknown>>(
  sources: readonly S[],
  read: (source: S) => unknown
): R {
  const mergedResult = {} as R;

  for (let i = 0; i < sources.length; i++) {
    const value = read(sources[i] as S);
    if (value != null && typeof value === 'object') {
      Object.assign(mergedResult as object, value);
    } else if (value != null) {
      (mergedResult as Record<string, unknown>)[i] = value;
    }
  }

  return mergedResult;
}

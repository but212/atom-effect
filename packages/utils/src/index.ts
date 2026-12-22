/**
 * Logic: Strict Equality
 * Checks if two types are exactly identical, distinguish between `any`, `unknown`,
 * and handling `readonly` modifiers which standard `extends` might fail to isolate.
 *
 * When to use:
 * - In type-level unit tests to ensure exact type matches.
 * - When you need to protect against `any` leaking into generic logic.
 *
 * @example
 * type Case1 = Equal<any, unknown>; // false
 * type Case2 = Equal<{ readonly a: 1 }, { a: 1 }>; // false
 */
export type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

/**
 * Utility type that merges a union of object types into a single flattened object type.
 * It combines {@link UnionToIntersection} and {@link Prettify} for a clean, readable result.
 *
 * When to use:
 * - When an API accepts a union of configurations but returns a single merged state.
 *
 * @example
 * type Merged = Merge<{ a: string } | { b: number }>;
 * // result: { a: string; b: number }
 */
export type Merge<U> = Prettify<UnionToIntersection<U>>;

/**
 * Logic: Tooltip Optimization
 * Expands complex types (like intersections) into a single object type mapping.
 *
 * Why:
 * - Standard intersections (`A & B`) appear as-is in IDE tooltips, which is hard to read.
 * - This "identity mapping" forces TS to resolve the intersection into a flat object.
 *
 * @example
 * type Pretty = Prettify<{ a: string } & { b: number }>;
 * // result: { a: string; b: number }
 */
export type Prettify<T> = {
  [K in keyof T]: T[K];
} & {};

/**
 * Logic: Contravariant Inference
 * Converts a union of types into an intersection using the "contravariant position" trick.
 *
 * Reason:
 * - Functions are contravariant in their parameter positions. When multiple functions
 *   are inferred against a single signature, the candidate types must be intersected
 *   to satisfy all possible inputs.
 *
 * @example
 * type Intersected = UnionToIntersection<{ a: string } | { b: number }>;
 * // result: { a: string } & { b: number }
 */
export type UnionToIntersection<U> = (U extends unknown ? (k: U) => void : never) extends (
  k: infer I
) => void
  ? I
  : never;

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

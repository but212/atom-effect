/**
 * @module Optics
 *
 * Responsibility:
 * Pure type-level path algebra (`Paths`, `PathValue`) and immutable deep
 * read/write helpers (`getPathValue`, `setDeepValue`) with prototype pollution
 * protection and `LENS_CLONE` protocol support.
 *
 * Design Intent:
 * Isolates pure value/path optics from reactive node state and scheduling so
 * path operations carry zero reactive engine coupling.
 */

import type { Equal } from '@but212/atom-effect-utils';

/**
 * Logic: Numeric Key Conversion
 * Casts numeric string literals to numbers to ensure correct array index typing.
 */
type StringKeyToNumber<S extends string> = S extends `${infer N extends number}` ? N : S;

/** Symbol protocol for cloning class instances updated through a lens. */
export const LENS_CLONE: unique symbol = Symbol.for('atom-effect/lens-clone') as never;

/** Implement this protocol when lens updates need to preserve private state or internal slots. */
export interface LensCloneable<T extends object = object> {
  [LENS_CLONE](): T;
}

/**
 * Logic: Broad Index Detection
 * Detects if a type contains a broad string indexer (e.g., Record<string, any>).
 */
type HasBroadStringKey<T> = string extends keyof T ? true : false;

/** @public */
type StringIndexValue<T> = T extends Record<string, infer V> ? V : never;

/** @public */
type ArrayElement<T> = T extends readonly (infer U)[] ? U : never;

/**
 * Logic: Recursion Termination
 * Defines primitive and built-in types that terminate recursive path exploration.
 */
type TerminalTypes =
  | Date
  | RegExp
  | Set<unknown>
  | Promise<unknown>
  | ((...args: never[]) => unknown);

/**
 * Logic: Path Generation
 * Computes a union of all valid dot-separated paths for type T.
 *
 * Constraint: Depth Limit
 * Recursion is capped at depth 16 to prevent infinite
 * type instantiation for circular or deeply nested structures.
 */
export type Paths<T, D extends unknown[] = []> =
  // biome-ignore lint/suspicious/noExplicitAny: 'any' check is required to prevent infinite recursion in paths
  Equal<T, any> extends true
    ? string
    : D['length'] extends 16
      ? never
      : T extends TerminalTypes
        ? never
        : T extends Map<string, unknown>
          ? string
          : T extends readonly unknown[]
            ? NonNullable<ArrayElement<T>> extends object
              ? `${number}` | `${number}.${Paths<NonNullable<ArrayElement<T>>, [...D, 1]>}`
              : `${number}`
            : T extends object
              ? HasBroadStringKey<T> extends true
                ? string
                : {
                    [K in keyof T & (string | number)]: T[K] extends (...args: never[]) => unknown
                      ? never
                      : NonNullable<T[K]> extends object
                        ? `${K}` | `${K}.${Paths<NonNullable<T[K]>, [...D, 1]>}`
                        : `${K}`;
                  }[keyof T & (string | number)]
              : never;

/**
 * Logic: Path Resolution
 * Resolves the type of the value located at a specific dot-path string.
 * Supports array indices, record keys, and nested objects.
 */
export type PathValue<T, P extends string> =
  // biome-ignore lint/suspicious/noExplicitAny: 'any' check is required for correct path resolution
  Equal<T, any> extends true
    ? // biome-ignore lint/suspicious/noExplicitAny: 'any' check is required for correct path resolution
      any
    : P extends `${infer K}.${infer Rest}`
      ? NonNullable<T> extends Map<string, infer V>
        ? PathValue<NonNullable<V>, Rest>
        : NonNullable<T> extends readonly unknown[]
          ? K extends `${number}`
            ? PathValue<NonNullable<ArrayElement<NonNullable<T>>>, Rest>
            : never
          : HasBroadStringKey<NonNullable<T>> extends true
            ? PathValue<NonNullable<StringIndexValue<NonNullable<T>>>, Rest>
            : StringKeyToNumber<K> extends keyof NonNullable<T>
              ? PathValue<
                  NonNullable<NonNullable<T>[StringKeyToNumber<K> & keyof NonNullable<T>]>,
                  Rest
                >
              : never
      : NonNullable<T> extends Map<string, infer V>
        ? NonNullable<V>
        : NonNullable<T> extends readonly unknown[]
          ? P extends `${number}`
            ? NonNullable<ArrayElement<NonNullable<T>>>
            : never
          : HasBroadStringKey<NonNullable<T>> extends true
            ? NonNullable<StringIndexValue<NonNullable<T>>>
            : StringKeyToNumber<P> extends keyof NonNullable<T>
              ? NonNullable<T>[StringKeyToNumber<P> & keyof NonNullable<T>]
              : never;

/**
 * Security: Prototype Pollution Guard
 * Blacklists keys that could be exploited to modify object prototypes.
 */
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Returns true if any segment in `parts` is a forbidden prototype-pollution key.
 * @internal
 */
export function hasForbiddenPathKey(parts: readonly string[]): boolean {
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part !== undefined && FORBIDDEN_KEYS.has(part)) return true;
  }
  return false;
}

/**
 * Optimization: Structural Sharing
 * Creates a shallow copy of the container and applies the update.
 * Supports Arrays, Maps, and plain Objects while preserving prototypes.
 * @internal
 */
type CloneContainer = Record<string, unknown> | unknown[] | Map<string, unknown>;

function cloneAndSet(container: CloneContainer, key: string, value: unknown): object {
  const objectPrototype = Object.getPrototypeOf(container);
  if (objectPrototype === Object.prototype) {
    const clone = { ...container } as Record<string, unknown>;
    clone[key] = value;
    return clone;
  }
  if (Array.isArray(container)) {
    const clonedArray = container.slice();
    (clonedArray as unknown as Record<string, unknown>)[key] = value;
    return clonedArray;
  }
  if (container instanceof Map) {
    return new Map(container).set(key, value);
  }
  if (objectPrototype === null) {
    const clone = Object.assign(Object.create(null), container) as Record<string, unknown>;
    clone[key] = value;
    return clone;
  }
  const cloneMethod = Reflect.get(container, LENS_CLONE);
  let clonedObject: Record<string, unknown>;
  if (typeof cloneMethod === 'function') {
    const cloneResult: unknown = Reflect.apply(cloneMethod, container, []);
    if (
      cloneResult === container ||
      cloneResult === null ||
      typeof cloneResult !== 'object' ||
      Object.getPrototypeOf(cloneResult) !== objectPrototype
    ) {
      throw new TypeError('Lens clone hook must return a fresh object with the same prototype.');
    }
    clonedObject = cloneResult as Record<string, unknown>;
  } else {
    clonedObject = Object.assign(Object.create(objectPrototype), container);
  }
  clonedObject[key] = value;
  return clonedObject;
}

/**
 * Logic: Immutable Deep Update (fast iterative path for pre-validated keys)
 * @internal
 */
export function setDeepValueTrusted(
  targetObject: unknown,
  keys: readonly string[],
  value: unknown,
  guardNonMap = false
  // biome-ignore lint/suspicious/noExplicitAny: returns type-erased dynamic value
): any {
  const len = keys.length;
  if (len === 0) return value;
  if (targetObject == null || typeof targetObject !== 'object') return targetObject;

  // Iterative descent to check equality before allocating any clones
  const containers: unknown[] = new Array(len);
  let curr: unknown = targetObject;
  for (let i = 0; i < len; i++) {
    if (curr == null || typeof curr !== 'object') return targetObject;
    const k = keys[i];
    if (k === undefined) return targetObject;
    if (curr instanceof Map) {
      containers[i] = curr;
      curr = curr.get(k);
    } else {
      if (guardNonMap && FORBIDDEN_KEYS.has(k)) return targetObject;
      containers[i] = curr;
      curr = (curr as Record<string, unknown>)[k];
    }
  }

  if (Object.is(curr, value)) return targetObject;

  let nextVal: unknown = value;
  for (let i = len - 1; i >= 0; i--) {
    const k = keys[i] as string;
    nextVal = cloneAndSet(containers[i] as CloneContainer, k, nextVal);
  }
  return nextVal;
}

/**
 * Logic: Immutable Deep Update
 * @internal
 */
export function setDeepValue(
  targetObject: unknown,
  keys: string[],
  index: number,
  value: unknown
  // biome-ignore lint/suspicious/noExplicitAny: returns type-erased dynamic value
): any {
  const slice = index === 0 ? keys : keys.slice(index);
  return setDeepValueTrusted(targetObject, slice, value, true);
}

/**
 * Logic: Deep Read (fast path for pre-validated keys)
 * @internal
 */
export function getPathValueTrusted(
  sourceObject: unknown,
  parts: readonly string[],
  guardNonMap = false
  // biome-ignore lint/suspicious/noExplicitAny: returns type-erased dynamic path value
): any {
  let resolvedValue = sourceObject;
  for (let i = 0; i < parts.length; i++) {
    if (resolvedValue == null) return undefined;
    const part = parts[i] as string;
    if (resolvedValue instanceof Map) {
      resolvedValue = resolvedValue.get(part);
    } else {
      if (guardNonMap && FORBIDDEN_KEYS.has(part)) return undefined;
      resolvedValue =
        typeof resolvedValue === 'object' || typeof resolvedValue === 'function'
          ? (resolvedValue as Record<string, unknown>)[part]
          : Object(resolvedValue)[part as keyof object];
    }
  }
  return resolvedValue;
}

/**
 * Logic: Deep Read
 * @internal
 */
// biome-ignore lint/suspicious/noExplicitAny: returns type-erased dynamic path value
export function getPathValue(sourceObject: unknown, parts: string[]): any {
  return getPathValueTrusted(sourceObject, parts, true);
}

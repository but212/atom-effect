/**
 * @module Guards
 *
 * Responsibility:
 * Public bitwise brand type guards for reactive primitives.
 */

import { BRAND, BrandFlags } from '@/internal/constants';
import type { ComputedAtom, EffectObject, ReadonlyAtom, WritableAtom } from '@/types';

/**
 * Logic: Bitwise Branding
 * Validates whether an object or function possesses a specific reactive flag.
 * @internal
 */
function isBranded<T>(targetValue: unknown, flag: number): targetValue is T {
  if (targetValue && (typeof targetValue === 'object' || typeof targetValue === 'function')) {
    const brand = (targetValue as Record<symbol, unknown>)[BRAND];
    return typeof brand === 'number' && (brand & flag) !== 0;
  }
  return false;
}

/**
 * Determines whether a value is a ReadonlyAtom.
 */
export function isAtom(targetValue: unknown): targetValue is ReadonlyAtom {
  return isBranded(targetValue, BrandFlags.Atom);
}

/**
 * Determines whether a value is a WritableAtom.
 */
export function isWritable(targetValue: unknown): targetValue is WritableAtom {
  return isBranded(targetValue, BrandFlags.Writable);
}

/**
 * Determines whether a value is a ComputedAtom.
 */
export function isComputed(targetValue: unknown): targetValue is ComputedAtom {
  return isBranded(targetValue, BrandFlags.Computed);
}

/**
 * Determines whether a value is an EffectObject.
 */
export function isEffect(targetValue: unknown): targetValue is EffectObject {
  return isBranded(targetValue, BrandFlags.Effect);
}

/**
 * Determines whether a value is a Promise or a Thenable.
 */
export function isPromise<T = unknown>(value: unknown): value is PromiseLike<T> {
  return (
    value instanceof Promise ||
    (value !== null &&
      (typeof value === 'object' || typeof value === 'function') &&
      typeof (value as { then?: unknown }).then === 'function')
  );
}

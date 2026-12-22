/**
 * @module RuntimeUtils
 *
 * Responsibility:
 * Provides lightweight runtime primitives (monotonic node ID generation and
 * cyclic 31-bit SMI arithmetic) and bitwise brand type-narrowing guards for
 * reactive nodes.
 */

import { BRAND, BrandFlags, SMI_MAX } from '@/constants';
import type { ComputedAtom, DependencyId, EffectObject, ReadonlyAtom, WritableAtom } from '@/types';

let nextNodeId = 0;

/**
 * Generates a process-local monotonic numeric ID for each reactive node.
 * @internal
 */
export const generateId = (): DependencyId => ++nextNodeId;

/**
 * Wraps integers within V8's 31-bit signed range (SMI) as a cyclic successor
 * in Z / 2^30 Z.
 * @internal
 */
export const nextSmi = (value: number): number => (value + 1) & SMI_MAX;

/**
 * Logic: Bitwise Branding
 * Validates whether an object or function possesses a specific reactive flag.
 *
 * Optimization:
 * Bitwise checks on a consolidated symbol are significantly faster than
 * multiple property lookups, making them ideal for high-frequency execution loops.
 *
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
 *
 * When to use:
 * - To validate user input in APIs that expect reactive atoms.
 * - To differentiate between raw values and reactive containers.
 *
 * @example
 * ```typescript
 * import { isAtom } from '@but212/atom-effect';
 *
 * if (isAtom(maybeAtom)) {
 *   console.log(maybeAtom.value);
 * }
 * ```
 */
export function isAtom(targetValue: unknown): targetValue is ReadonlyAtom {
  return isBranded(targetValue, BrandFlags.Atom);
}

/**
 * Determines whether a value is a WritableAtom.
 *
 * When to use:
 * - To verify if an atom can be modified before attempting a write operation.
 *
 * @example
 * ```typescript
 * import { isWritable } from '@but212/atom-effect';
 *
 * if (isWritable(maybeAtom)) {
 *   maybeAtom.value = 123;
 * }
 * ```
 */
export function isWritable(targetValue: unknown): targetValue is WritableAtom {
  return isBranded(targetValue, BrandFlags.Writable);
}

/**
 * Determines whether a value is a ComputedAtom.
 *
 * When to use:
 * - To identify derived state containers in debug or optimization logic.
 *
 * @example
 * ```typescript
 * import { isComputed } from '@but212/atom-effect';
 *
 * if (isComputed(maybeAtom)) {
 *   console.log('This node is a derived computation.');
 * }
 * ```
 */
export function isComputed(targetValue: unknown): targetValue is ComputedAtom {
  return isBranded(targetValue, BrandFlags.Computed);
}

/**
 * Determines whether a value is an EffectObject.
 *
 * When to use:
 * - To validate handles that manage reactive side-effects.
 *
 * @example
 * ```typescript
 * import { isEffect } from '@but212/atom-effect';
 *
 * if (isEffect(maybeEffect)) {
 *   maybeEffect.dispose();
 * }
 * ```
 */
export function isEffect(targetValue: unknown): targetValue is EffectObject {
  return isBranded(targetValue, BrandFlags.Effect);
}

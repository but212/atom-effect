/**
 * @module AtomEffect
 *
 * Responsibility:
 * Primary public entry point for the atom-effect reactive state management
 * library. Flattens the internal package structure into a cohesive public API.
 *
 * Design Intent:
 * Provides consumers with a single point of access to all core primitives
 * including Atoms, Computeds, Effects, Lenses, and utility type guards.
 */

export { isPromise } from '@but212/atom-effect-utils';
export { atom } from '@/atom';
export { computed } from '@/computed';
export { effect } from '@/effect';
export type { AtomErrorJSON } from '@/errors';
export {
  AtomError,
  ComputedError,
  EffectError,
  getErrorChain,
  SchedulerError,
  serializeError,
} from '@/errors';
export { isAtom, isComputed, isEffect, isWritable } from '@/guards';
export {
  AsyncState,
  BRAND,
  BrandFlags,
  IS_DEV,
  SCHEDULER_CONFIG,
} from '@/internal/constants';
export { debug as runtimeDebug } from '@/internal/debug';
export { getPathValue, setDeepValue } from '@/internal/optics';
export { aeNextTick, batch, scheduler as globalScheduler } from '@/internal/scheduler';
export { untracked } from '@/internal/tracking';
export type { LensCloneable, Paths, PathValue } from '@/lens';
export { atomLens, LENS_CLONE, mergeLenses } from '@/lens';
export type {
  AsyncStateType,
  AtomOptions,
  ComputedAtom,
  ComputedOptions,
  Dependency,
  Disposable,
  EffectCleanup,
  EffectFunction,
  EffectObject,
  EffectOptions,
  Executable,
  MergedDependencyValue,
  ReadonlyAtom,
  Subscriber,
  SubscriberTarget,
  WritableAtom,
} from '@/types';

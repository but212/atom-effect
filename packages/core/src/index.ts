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
export {
  AsyncState,
  BRAND,
  BrandFlags,
  IS_DEV,
  SCHEDULER_CONFIG,
} from '@/constants';
export { atom } from '@/core/atom';
export { untracked } from '@/core/base';
export { computed, mergeAtoms } from '@/core/computed';
export { effect } from '@/core/effect';
export { atomLens, lensFor, mergeLenses } from '@/core/lens';
export { aeNextTick, batch, scheduler as globalScheduler } from '@/core/scheduler';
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
export type { AtomErrorJSON, LensCloneable, Paths, PathValue } from '@/utils';
export {
  AtomError,
  ComputedError,
  debug as runtimeDebug,
  EffectError,
  getErrorChain,
  getPathValue,
  isAtom,
  isComputed,
  isEffect,
  isWritable,
  LENS_CLONE,
  SchedulerError,
  serializeError,
  setDeepValue,
} from '@/utils';

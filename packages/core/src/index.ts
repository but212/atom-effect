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
export { untracked } from '@/base';
export { computed } from '@/computed';
export {
  AsyncState,
  BRAND,
  BrandFlags,
  IS_DEV,
  SCHEDULER_CONFIG,
} from '@/constants';
export { debug as runtimeDebug } from '@/debug';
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
export type { LensCloneable, Paths, PathValue } from '@/lens';
export {
  atomLens,
  getPathValue,
  LENS_CLONE,
  mergeLenses,
  setDeepValue,
} from '@/lens';
export { isAtom, isComputed, isEffect, isWritable } from '@/runtime';
export { aeNextTick, batch, scheduler as globalScheduler } from '@/scheduler';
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

/**
 * @module Utils
 *
 * Responsibility:
 * Barrel module re-exporting diagnostic, error-handling, optics,
 * type-guard, and internal primitive utilities.
 */

export { type DebugConfig, debug, type NodeMetadata } from './debug';
export {
  AtomError,
  type AtomErrorConstructor,
  type AtomErrorJSON,
  type AtomErrorOptions,
  ComputedError,
  EffectError,
  type ErrorMetadata,
  getErrorChain,
  getErrorMetadata,
  invokeErrorHandler,
  isError,
  isSystemError,
  SchedulerError,
  serializeError,
  wrapError,
} from './errors';
export {
  getPathValue,
  getPathValueTrusted,
  hasForbiddenPathKey,
  LENS_CLONE,
  type LensCloneable,
  type Paths,
  type PathValue,
  setDeepValue,
  setDeepValueTrusted,
} from './optics';
export { generateId, nextSmi } from './primitives';
export { SlotBuffer } from './slot-buffer';
export { isAtom, isComputed, isEffect, isWritable } from './type-guards';

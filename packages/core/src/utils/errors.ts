/**
 * @module Errors
 *
 * Responsibility:
 * Defines the unified error hierarchy and normalization utilities for the
 * reactive engine. Orchestrates causal chain tracking and safe serialization.
 *
 * Design Intent:
 * Provides a structured way to trace failures across asynchronous boundaries
 * while ensuring that errors remain serializable for cross-context logging
 * and persistent diagnostics.
 */

import { ERROR_MESSAGES } from '@/constants';

/**
 * Provides a structured JSON representation of an `AtomError` for cross-context
 * transport or persistence.
 */
export interface AtomErrorJSON {
  /** The specific name of the error class. */
  name: string;
  /** The human-readable error message. */
  message: string;
  /** Machine-readable error identifier for programmatic filtering. */
  code?: string | undefined;
  /**
   * When true, the reactive engine interprets the error as transient and may
   * attempt to re-execute the failed node during the next flush.
   */
  recoverable: boolean;
  /** Trace information. */
  stack?: string | undefined;
  /** The underlying cause resolved into a serializable plain object. */
  cause?: unknown | undefined;
}

/**
 * Configuration for Error Instantiation
 */
export interface AtomErrorOptions {
  /** The underlying cause of the error. */
  cause?: unknown;
  /**
   * If true, signals to the scheduler that the error is not terminal.
   */
  recoverable?: boolean | undefined;
  /** Unique category identifier for programmatic handling. */
  code?: string | undefined;
}

/**
 * Constructor signature for system-branded error classes.
 * @internal
 */
export type AtomErrorConstructor = new (message: string, options?: AtomErrorOptions) => AtomError;

/**
 * Determines whether a value is a standard Error object, including cross-realm instances.
 */
export function isError(error: unknown): error is Error {
  return (
    error instanceof Error ||
    (typeof error === 'object' &&
      error !== null &&
      Object.prototype.toString.call(error) === '[object Error]')
  );
}

/**
 * Role: Base Reactive Error
 * The foundational error class for the reactive system, supporting causal chains
 * and serializable metadata.
 *
 * When to use:
 * - To define custom error categories within the engine.
 * - To wrap third-party errors with system-specific reactive metadata.
 *
 * @example
 * ```typescript
 * import { AtomError } from '@but212/atom-effect';
 *
 * throw new AtomError('Operation failed', {
 *   cause: new Error('Network timeout'),
 *   recoverable: true,
 *   code: 'ERR_NET_001'
 * });
 * ```
 */
export class AtomError extends Error {
  override readonly name: string = 'AtomError';

  public readonly cause: unknown;
  public readonly recoverable: boolean;
  public readonly code?: string | undefined;

  constructor(message: string, options: AtomErrorOptions = {}) {
    /**
     * Why: ES2022 Options Passing
     * Automatically sets the standard `.cause` property on the Error instance
     * for native platform compatibility.
     */
    super(message, options);

    this.cause = options.cause ?? null;
    this.recoverable = options.recoverable ?? true;
    this.code = options.code;

    /**
     * Optimization: V8 Fast Path
     * Captures stack traces while maintaining a stable hidden class shape
     * to ensure high-performance object creation during high-frequency errors.
     */
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    }
  }
}

/**
 * Role: Evaluation Failure
 * Specific error thrown during the evaluation phase of a computed atom.
 */
export class ComputedError extends AtomError {
  override readonly name = 'ComputedError';
}

/**
 * Role: Side-Effect Failure
 * Error thrown during the execution or cleanup phase of a reactive effect.
 * Defaults to non-recoverable status to prevent infinite retry loops.
 */
export class EffectError extends AtomError {
  override readonly name = 'EffectError';

  constructor(message: string, options: AtomErrorOptions = {}) {
    super(message, { ...options, recoverable: options.recoverable ?? false });
  }
}

/**
 * Role: System Level Failure
 * Engine error thrown when scheduling constraints or flush limits are violated.
 */
export class SchedulerError extends AtomError {
  override readonly name = 'SchedulerError';

  constructor(message: string, options: AtomErrorOptions = {}) {
    super(message, { ...options, recoverable: options.recoverable ?? false });
  }
}

/**
 * Logic: Trace Reconstruction
 * Recursively traverses the `.cause` property to reconstruct the error chain.
 *
 * Constraint: Circular Reference Protection
 * Uses a `Set` to track visited errors and prevent infinite loops during
 * chain traversal.
 *
 * @param error The root error to trace.
 * @returns Sequential array of errors, starting from the input.
 */
export function getErrorChain(error: unknown): Array<unknown> {
  const chain: Array<unknown> = [];
  const seen = new Set<unknown>();
  for (
    let currentError = error;
    currentError != null && !seen.has(currentError);
    currentError =
      currentError && typeof currentError === 'object' && 'cause' in currentError
        ? Reflect.get(currentError, 'cause')
        : undefined
  ) {
    chain.push(currentError);
    seen.add(currentError);
  }
  return chain;
}

/**
 * Logic: Safe Serialization
 * Converts any error or value into a plain JSON-serializable object.
 *
 * Caution: Circular Dependency Detection
 * Replaces circular references with a sentinel message (`[Circular Reference]`)
 * to prevent serialization crashes in logging or storage pipelines.
 *
 * @param error The error or object to serialize.
 * @param seen @internal Internal set for circular tracking.
 */
export function serializeError(error: Error, seen?: Set<unknown>): AtomErrorJSON;
export function serializeError(error: null | undefined, seen?: Set<unknown>): null | undefined;
export function serializeError(error: unknown, seen?: Set<unknown>): AtomErrorJSON | unknown;
export function serializeError(
  error: unknown,
  seen: Set<unknown> = new Set()
): AtomErrorJSON | unknown {
  return serializeCause(error, seen);
}

function extractOptionalErrorFlags(target: object): {
  recoverable: boolean | undefined;
  code: string | undefined;
} {
  const recoverable = 'recoverable' in target ? Reflect.get(target, 'recoverable') : undefined;
  const code = 'code' in target ? Reflect.get(target, 'code') : undefined;
  return {
    recoverable: typeof recoverable === 'boolean' ? recoverable : undefined,
    code: typeof code === 'string' ? code : undefined,
  };
}

function extractErrorFlags(target: object): {
  recoverable: boolean;
  code: string | undefined;
} {
  const { recoverable, code } = extractOptionalErrorFlags(target);
  return {
    recoverable: recoverable ?? true,
    code,
  };
}

function serializeCause(value: unknown, seen: Set<unknown>): unknown {
  if (value == null || typeof value !== 'object') return value;
  if (seen.has(value)) {
    const name = 'name' in value ? Reflect.get(value, 'name') : undefined;
    return {
      name: typeof name === 'string' ? name : 'Object',
      message: '[Circular Reference]',
      ...extractErrorFlags(value),
    };
  }

  seen.add(value);
  try {
    if (isError(value)) {
      const cause = 'cause' in value ? Reflect.get(value, 'cause') : undefined;
      return {
        name: value.name,
        message: value.message,
        stack: value.stack,
        cause: serializeCause(cause, seen),
        ...extractErrorFlags(value),
      };
    }

    if (Array.isArray(value)) return value.map((item) => serializeCause(item, seen));

    const serialized: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      serialized[key] = serializeCause(Reflect.get(value, key), seen);
    }
    return serialized;
  } finally {
    seen.delete(value);
  }
}

/**
 * Normalizes an unknown error into the system's error hierarchy.
 *
 * When to use:
 * - To catch and re-throw external exceptions (DOM, Fetch) with system metadata.
 * - To unify error reporting formats across different engine modules.
 *
 * @param error The raw error to wrap.
 * @param errorConstructor The system error class to instantiate.
 * @param context Human-readable context (e.g., 'Computed: userId').
 * @returns A structured `AtomError` instance.
 */
export function wrapError(
  error: unknown,
  errorConstructor: AtomErrorConstructor,
  context: string
): AtomError {
  const meta = getErrorMetadata(error);
  const explicitRecoverable = isError(error)
    ? extractOptionalErrorFlags(error).recoverable
    : undefined;

  return new errorConstructor(`${meta.name} (${context}): ${meta.message}`, {
    cause: error,
    ...(explicitRecoverable === undefined ? {} : { recoverable: explicitRecoverable }),
    code: meta.code,
  });
}

/**
 * Checks whether an error is a non-recoverable JavaScript language/syntax error
 * that must be rethrown rather than swallowed by reactive error boundaries.
 * @internal
 */
export function isSystemError(error: unknown): boolean {
  return (
    isError(error) &&
    (error.name === 'RangeError' || error.name === 'ReferenceError' || error.name === 'SyntaxError')
  );
}

/**
 * Safely invokes a user-provided `onError` callback, logging any handler failure
 * without propagating it into the reactive graph.
 * @internal
 */
export function invokeErrorHandler(
  onError: ((error: unknown) => void) | null,
  error: unknown
): void {
  if (!onError) return;
  try {
    onError(error);
  } catch (handlerError) {
    console.error(ERROR_MESSAGES.CALLBACK_ERROR_IN_ERROR_HANDLER, handlerError);
  }
}

/**
 * @internal
 * Optimization: Converts a value to its string representation safely.
 * Gracefully catches exceptions thrown by null-prototype or custom toString methods.
 */
const toSafeString = (value: unknown): string => {
  if (value == null) return '';
  try {
    return String(value);
  } catch {
    return '';
  }
};

/**
 * @internal
 * Logic: Normalization sequence for converting foreign exceptions into system errors.
 * Handles standard JavaScript errors and cross-context exceptions gracefully.
 */
export interface ErrorMetadata {
  name: string;
  message: string;
  recoverable: boolean;
  code: string | undefined;
}

/**
 * Logic: Heuristic Metadata Extraction
 * Extracts meaningful data from non-standard error objects or primitives.
 * @internal
 */
export function getErrorMetadata(error: unknown): ErrorMetadata {
  // Case A: Standard or custom Error objects
  if (isError(error)) {
    return {
      name: error.name,
      message: error.message,
      ...extractErrorFlags(error),
    };
  }

  // Case B: Non-Error object or primitive fallback
  return {
    name: 'Unexpected error',
    message: toSafeString(error),
    recoverable: true,
    code: undefined,
  };
}

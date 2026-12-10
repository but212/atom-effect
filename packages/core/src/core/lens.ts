/**
 * @module LensEngine
 *
 * Responsibility:
 * Provides unified two-way reactive lenses (`atomLens`, `mergeLenses`, `lensFor`),
 * type-level path computation (`Paths`, `PathValue`), and immutable deep read/write
 * helpers with prototype pollution protection.
 *
 * Design Intent:
 * Both single-path lenses and merged lenses share the exact same reactive
 * read/write/filter morphism while projecting zero-overhead fast paths:
 * - Untracked, unsubscribed `value` reads bypass caching/tracking via `peek()`.
 * - Static upstream sources bind directly without `runTracked` slot allocation.
 * - Push-only listeners defer evaluation to the microtask flush; Pull consumers
 *   promote synchronous dirty propagation for `equals`-based early cutoff.
 *
 * Security: Prototype Pollution Guard
 * Prevents unauthorized modifications to object prototypes during deep updates
 * by blacklisting sensitive keys like `__proto__`.
 */

import { type Equal, type SlotBuffer, shallowEqual } from '@but212/atom-effect-utils';
import { BRAND, BrandFlags, ERROR_MESSAGES, FLAGS, IS_DEV, UNINITIALIZED_EPOCH } from '@/constants';
import { nodeNotifySubscribers, nodeSubscribe, trackingContext, untracked } from '@/core/base';
import type {
  DependencyId,
  MergedDependencyValue,
  SubscribableNode,
  Subscriber,
  SubscriberTarget,
  WritableAtom,
} from '@/types';
import { debug, generateId, mergeAtomValues, nextSmi } from '@/utils';
import { batch } from './scheduler';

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
  | Map<unknown, unknown>
  | Set<unknown>
  | Promise<unknown>
  | ((...args: never[]) => unknown);

/**
 * Logic: Path Generation
 * Computes a union of all valid dot-separated paths for type T.
 *
 * Constraint: Depth Limit
 * Recursion is capped at depth 8 to prevent infinite
 * type instantiation for circular or deeply nested structures.
 */
export type Paths<T, D extends unknown[] = []> =
  // biome-ignore lint/suspicious/noExplicitAny: 'any' check is required to prevent infinite recursion in paths
  Equal<T, any> extends true
    ? string
    : D['length'] extends 8
      ? never
      : T extends TerminalTypes
        ? never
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
      ? NonNullable<T> extends readonly unknown[]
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
function hasForbiddenPathKey(parts: readonly string[]): boolean {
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
function setDeepValueTrusted(
  targetObject: unknown,
  keys: readonly string[],
  value: unknown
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
    containers[i] = curr;
    curr = curr instanceof Map ? curr.get(k) : (curr as Record<string, unknown>)[k];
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
  if (hasForbiddenPathKey(slice)) return targetObject;
  return setDeepValueTrusted(targetObject, slice, value);
}

/**
 * Logic: Deep Read (fast path for pre-validated keys)
 * @internal
 */
// biome-ignore lint/suspicious/noExplicitAny: returns type-erased dynamic path value
function getPathValueTrusted(sourceObject: unknown, parts: readonly string[]): any {
  let resolvedValue = sourceObject;
  for (let i = 0; i < parts.length; i++) {
    if (resolvedValue == null) return undefined;
    const part = parts[i] as string;
    resolvedValue =
      resolvedValue instanceof Map
        ? resolvedValue.get(part)
        : typeof resolvedValue === 'object' || typeof resolvedValue === 'function'
          ? (resolvedValue as Record<string, unknown>)[part]
          : Object(resolvedValue)[part as keyof object];
  }
  return resolvedValue;
}

/**
 * Logic: Deep Read
 * @internal
 */
// biome-ignore lint/suspicious/noExplicitAny: returns type-erased dynamic path value
export function getPathValue(sourceObject: unknown, parts: string[]): any {
  if (hasForbiddenPathKey(parts)) return undefined;
  return getPathValueTrusted(sourceObject, parts);
}

interface DerivedWritableStrategy<T> {
  read(): T;
  peek(): T;
  write(newValue: T): void;
  equals(nextValue: T, previousValue: T | undefined): boolean;
  attach(subscriber: Subscriber): () => void;
  promoteSync(): void;
}

interface UpstreamSubscriber extends Subscriber {
  isComputed: boolean;
}

interface DerivedWritableRecord<T>
  extends WritableAtom<T>,
    Omit<Subscriber, 'isComputed'>,
    SubscribableNode<T> {
  flags: number;
  readonly id: DependencyId;
  version: number;
  _lastSeenEpoch: number;
  _subscriberSlots: SlotBuffer<SubscriberTarget<T>> | null;
  readonly [BRAND]: number;

  _value: T;
  _lastNotifiedValue: T | undefined;
  _strategy: DerivedWritableStrategy<T>;
  _upstreamSub: UpstreamSubscriber | null;
  _detachUpstream: (() => void) | null;
  _root?: WritableAtom<object> | undefined;
  _path?: string | undefined;
}

function attachUpstream<T>(node: DerivedWritableRecord<T>, forPull: boolean): void {
  if (node._detachUpstream !== null) {
    if (forPull && node._upstreamSub && !node._upstreamSub.isComputed) {
      node._upstreamSub.isComputed = true;
      node._strategy.promoteSync();
      node.flags |= FLAGS.DIRTY;
    }
    return;
  }

  const sub: UpstreamSubscriber = {
    isComputed: forPull,
    execute: () => markDerivedDirty(node),
    onNotify: () => {
      markDerivedDirty(node);
      flushDerivedNotifications(node);
    },
  };
  node._upstreamSub = sub;
  node._detachUpstream = node._strategy.attach(sub);
}

function detachUpstream<T>(node: DerivedWritableRecord<T>): void {
  const detach = node._detachUpstream;
  node._detachUpstream = null;
  node._upstreamSub = null;
  detach?.();
}

function evaluateDerived<T>(node: DerivedWritableRecord<T>): T {
  const strategy = node._strategy;
  const nextValue = untracked(() => strategy.read());
  if ((node.flags & FLAGS.ASYNC_MASK) === FLAGS.IDLE || !strategy.equals(nextValue, node._value)) {
    node.version = nextSmi(node.version);
    node._value = nextValue;
  }
  node.flags = (node.flags & ~(FLAGS.DIRTY | FLAGS.IDLE)) | FLAGS.RESOLVED;
  return node._value;
}

function markDerivedDirty<T>(node: DerivedWritableRecord<T>): void {
  const flags = node.flags;
  if ((flags & FLAGS.DISPOSED) !== 0) return;

  // Push-only lenses with no downstream Computed/Effect pullers defer evaluation
  // to the microtask flush, avoiding synchronous work on every upstream write.
  if ((flags & FLAGS.HAS_COMPUTED_SUB) === 0) {
    node.flags = flags | FLAGS.DIRTY;
    return;
  }

  const prevVersion = node.version;
  evaluateDerived(node);
  if (node.version !== prevVersion) {
    if (IS_DEV) debug.trackUpdate(node.id, debug.getDebugName(node));
    nodeNotifySubscribers(node, undefined, undefined, true);
  }
}

function flushDerivedNotifications<T>(node: DerivedWritableRecord<T>): void {
  if ((node.flags & FLAGS.DISPOSED) !== 0) return;
  if ((node._subscriberSlots?.size ?? 0) === 0) return;

  const nextValue =
    (node.flags & (FLAGS.DIRTY | FLAGS.IDLE)) === 0 ? node._value : evaluateDerived(node);

  if (!node._strategy.equals(nextValue, node._lastNotifiedValue)) {
    const oldValue = node._lastNotifiedValue;
    node._lastNotifiedValue = nextValue;
    nodeNotifySubscribers(node, nextValue, oldValue);
  }
}

function disposeDerived<T>(node: DerivedWritableRecord<T>): void {
  if ((node.flags & FLAGS.DISPOSED) !== 0) return;

  node.flags |= FLAGS.DISPOSED;
  detachUpstream(node);
  node._subscriberSlots?.clear();
  node._lastNotifiedValue = undefined;
}

const derivedWritablePrototype = {
  isComputed: true,
  isRejected: false,
  hasError: false,

  get isDisposed(): boolean {
    return ((this as unknown as DerivedWritableRecord<unknown>).flags & FLAGS.DISPOSED) !== 0;
  },
  subscriberCount(this: DerivedWritableRecord<unknown>): number {
    return this._subscriberSlots?.size ?? 0;
  },
  get value(): unknown {
    const node = this as unknown as DerivedWritableRecord<unknown>;
    const ctx = trackingContext.current;
    if ((node.flags & FLAGS.DISPOSED) !== 0) {
      return node._strategy.peek();
    }

    if (!ctx && !node._upstreamSub?.isComputed) {
      return node._strategy.peek();
    }

    if (ctx) {
      attachUpstream(node, true);
      ctx.addDependency(node);
    }

    if ((node.flags & (FLAGS.DIRTY | FLAGS.IDLE)) !== 0) {
      return evaluateDerived(node);
    }
    return node._value;
  },
  set value(newValue: unknown) {
    const node = this as unknown as DerivedWritableRecord<unknown>;
    if ((node.flags & FLAGS.DISPOSED) !== 0) return;
    node._strategy.write(newValue);
  },
  peek<T>(this: DerivedWritableRecord<T>): T {
    return this._strategy.peek();
  },
  subscribe<T>(this: DerivedWritableRecord<T>, listener: SubscriberTarget<T>): () => void {
    const wasEmpty = (this._subscriberSlots?.size ?? 0) === 0;
    const innerUnsubscribe = nodeSubscribe(this, listener);
    if ((this.flags & FLAGS.DISPOSED) !== 0) {
      return innerUnsubscribe;
    }

    if (wasEmpty && (this._subscriberSlots?.size ?? 0) === 1) {
      const forPull = typeof listener !== 'function' && Boolean(listener.isComputed);
      attachUpstream(this, forPull);
      this._lastNotifiedValue = evaluateDerived(this);
    }

    return () => {
      innerUnsubscribe();
      if ((this._subscriberSlots?.size ?? 0) === 0) {
        detachUpstream(this);
        this.flags = (this.flags & ~FLAGS.ASYNC_MASK) | FLAGS.DIRTY | FLAGS.IDLE;
      }
    };
  },
  dispose(this: DerivedWritableRecord<unknown>): void {
    disposeDerived(this);
  },
  execute(this: DerivedWritableRecord<unknown>): void {
    markDerivedDirty(this);
  },
  onNotify(this: DerivedWritableRecord<unknown>): void {
    markDerivedDirty(this);
    flushDerivedNotifications(this);
  },
};

function createDerivedWritable<T>(
  brand: number,
  debugType: string,
  strategy: DerivedWritableStrategy<T>,
  debugName?: string,
  root?: WritableAtom<object>,
  path?: string
): DerivedWritableRecord<T> {
  const node = Object.create(derivedWritablePrototype) as DerivedWritableRecord<T>;
  node.flags = FLAGS.DIRTY | FLAGS.IDLE;
  (node as { id: DependencyId }).id = generateId();
  node.version = 0;
  node._lastSeenEpoch = UNINITIALIZED_EPOCH;
  node._subscriberSlots = null;
  (node as { [BRAND]: number })[BRAND] = brand;

  node._value = undefined as T;
  node._lastNotifiedValue = undefined;
  node._strategy = strategy;
  node._upstreamSub = null;
  node._detachUpstream = null;
  node._root = root;
  node._path = path;

  if (IS_DEV) debug.attachDebugInfo(node, debugType, node.id, debugName);
  return node;
}

/**
 * Creates a reactive, two-way Lens into a nested property of an atom.
 *
 * Logic: Path Flattening
 * If the source atom is already a lens, flattens the path (`lens(lens(a, 'b'), 'c') -> lens(a, 'b.c')`).
 */
export function atomLens<T extends object, P extends Paths<T>>(
  atom: WritableAtom<T>,
  path: P
): WritableAtom<PathValue<T, P>> {
  let root: WritableAtom<object> = atom as unknown as WritableAtom<object>;
  let fullPath = path as string;

  if (((atom[BRAND] ?? 0) & BrandFlags.Lens) !== 0) {
    const parentLens = atom as unknown as DerivedWritableRecord<T>;
    if (parentLens._root && parentLens._path !== undefined) {
      root = parentLens._root;
      fullPath = `${parentLens._path}.${path}`;
    }
  }

  const parts = fullPath.split('.');
  const hasForbiddenKey = hasForbiddenPathKey(parts);

  return createDerivedWritable<PathValue<T, P>>(
    BrandFlags.Atom | BrandFlags.Writable | BrandFlags.Lens,
    'lens',
    {
      read: () => {
        if (hasForbiddenKey) return undefined as PathValue<T, P>;
        return getPathValueTrusted(root.value, parts);
      },
      peek: () => {
        if (hasForbiddenKey) return undefined as PathValue<T, P>;
        return getPathValueTrusted(root.peek(), parts);
      },
      write: (newValue: PathValue<T, P>) => {
        if (hasForbiddenKey) return;
        if (((root[BRAND] || 0) & BrandFlags.Merged) !== 0) {
          throw new Error(ERROR_MESSAGES.LENS_WRITE_THROUGH_MERGED_ROOT(fullPath));
        }
        const currentValue = root.peek();
        const updatedValue = setDeepValueTrusted(currentValue, parts, newValue);
        if (updatedValue !== currentValue) root.value = updatedValue;
      },
      equals: (nextValue, previousValue) => Object.is(nextValue, previousValue),
      attach: (sub) => root.subscribe(sub),
      promoteSync: () => {
        root.flags |= FLAGS.HAS_COMPUTED_SUB;
        if (((root[BRAND] ?? 0) & (BrandFlags.Lens | BrandFlags.Merged)) !== 0) {
          attachUpstream(root as unknown as DerivedWritableRecord<unknown>, true);
        }
      },
    },
    fullPath,
    root,
    fullPath
  );
}

/**
 * Merges multiple writable lenses into a single unified derived writable node.
 */
export function mergeLenses<L extends WritableAtom<unknown>[]>(
  ...lenses: L
): WritableAtom<MergedDependencyValue<L>> {
  return createDerivedWritable<MergedDependencyValue<L>>(
    BrandFlags.Atom | BrandFlags.Writable | BrandFlags.Merged,
    'merged-lens',
    {
      read: () => mergeAtomValues(lenses),
      peek: () => mergeAtomValues(lenses, true),
      write: (newValue: MergedDependencyValue<L>) => {
        batch(() => {
          for (const lens of lenses) lens.value = newValue;
        });
      },
      equals: (nextValue, previousValue) => shallowEqual(nextValue, previousValue),
      attach: (sub) => {
        const unsubs: (() => void)[] = [];
        for (const lens of lenses) unsubs.push(lens.subscribe(sub));
        return () => {
          for (const unsub of unsubs) unsub();
        };
      },
      promoteSync: () => {
        for (const lens of lenses) {
          lens.flags |= FLAGS.HAS_COMPUTED_SUB;
          if (((lens[BRAND] ?? 0) & (BrandFlags.Lens | BrandFlags.Merged)) !== 0) {
            attachUpstream(lens as unknown as DerivedWritableRecord<unknown>, true);
          }
        }
      },
    }
  );
}

/**
 * Creates a lens factory for a specific atom.
 */
export const lensFor =
  <T extends object>(atom: WritableAtom<T>) =>
  <P extends Paths<T>>(path: P) =>
    atomLens(atom, path);

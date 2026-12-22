/**
 * @module LensEngine
 *
 * Responsibility:
 * Provides unified two-way reactive lenses (`atomLens`, `mergeLenses`),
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

import { BRAND, BrandFlags, FLAGS, IS_DEV, LOG_PREFIX } from '@/internal/constants';
import { debug } from '@/internal/debug';
import {
  getPathValueTrusted,
  hasForbiddenPathKey,
  LENS_CLONE,
  type LensCloneable,
  setDeepValueTrusted,
} from '@/internal/optics';
import { bumpVersion, generateId } from '@/internal/primitives';
import { batch, scheduler } from '@/internal/scheduler';
import type { SlotBuffer } from '@/internal/slot-buffer';
import {
  isComputedSubscriber,
  nodeNotifySubscribers,
  nodeSubscribe,
} from '@/internal/subscription';
import { trackingContext, untracked } from '@/internal/tracking';
import type {
  DependencyId,
  MergedDependencyValue,
  ReactiveRecord,
  SubscribableNode,
  Subscriber,
  SubscriberTarget,
  WritableAtom,
} from '@/types';

/**
 * Logic: Numeric Key Conversion
 * Casts numeric string literals to numbers to ensure correct array index typing.
 */
type StringKeyToNumber<S extends string> = S extends `${infer N extends number}` ? N : S;

export { LENS_CLONE, type LensCloneable };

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

type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

/**
 * Performs a shallow equality comparison between two values using `Object.is`.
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

function mergeValues<R>(
  sources: readonly WritableAtom<unknown>[],
  read: (source: WritableAtom<unknown>) => unknown
): R {
  const mergedResult = {} as R;

  for (let i = 0; i < sources.length; i++) {
    const value = read(sources[i] as WritableAtom<unknown>);
    if (value != null && typeof value === 'object') {
      Object.assign(mergedResult as object, value);
    } else if (value != null) {
      (mergedResult as Record<string, unknown>)[i] = value;
    }
  }

  return mergedResult;
}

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

interface DerivedWritableStrategy<T> {
  read(): T;
  peek(): T;
  write(newValue: T): void;
  equals(nextValue: T, previousValue: T | undefined): boolean;
  attach(subscriber: Subscriber): () => void;
  promoteSync(): void;
  demoteSync(): void;
}

interface UpstreamSubscriber extends Subscriber {
  readonly isComputed: boolean;
}

interface DerivedWritableRecord<T>
  extends WritableAtom<T>,
    Omit<ReactiveRecord<T>, 'value'>,
    Omit<Subscriber, 'isComputed'>,
    SubscribableNode<T> {
  _subscriberSlots: SlotBuffer<SubscriberTarget<T>> | null;
  readonly [BRAND]: number;

  _value: T;
  _lastNotifiedValue: T | undefined;
  _strategy: DerivedWritableStrategy<T>;
  _upstreamSub: UpstreamSubscriber | null;
  _detachUpstream: (() => void) | null;
  _pullSubCount: number;
  _root?: WritableAtom<object> | undefined;
  _path?: string | undefined;
  _parts?: readonly string[] | undefined;
  _sources?: readonly WritableAtom<unknown>[] | undefined;
}

function createUpstreamSubscriber<T>(
  node: DerivedWritableRecord<T>,
  isComputed: boolean
): UpstreamSubscriber {
  return {
    isComputed,
    execute: () => markDerivedDirty(node),
    onNotify: () => {
      markDerivedDirty(node);
      flushDerivedNotifications(node);
    },
  };
}

function attachUpstream<T>(node: DerivedWritableRecord<T>, forPull: boolean): void {
  if (node._detachUpstream !== null) {
    if (forPull && node._upstreamSub && !node._upstreamSub.isComputed) {
      const prevDetach = node._detachUpstream;
      const sub = createUpstreamSubscriber(node, true);
      const nextDetach = node._strategy.attach(sub);
      node._upstreamSub = sub;
      node._detachUpstream = nextDetach;
      prevDetach();
      node._strategy.promoteSync();
      node.flags |= FLAGS.DIRTY;
    }
    return;
  }

  const sub = createUpstreamSubscriber(node, forPull);
  const detach = node._strategy.attach(sub);
  node._upstreamSub = sub;
  node._detachUpstream = detach;
  if (forPull) {
    node._strategy.promoteSync();
  }
}

function detachUpstream<T>(node: DerivedWritableRecord<T>): void {
  const detach = node._detachUpstream;
  const wasPromoted = node._upstreamSub?.isComputed === true;
  node._detachUpstream = null;
  node._upstreamSub = null;
  node.flags &= ~FLAGS.HAS_COMPUTED_SUB;
  if (wasPromoted) node._strategy.demoteSync();
  detach?.();
}

function demoteUpstream<T>(node: DerivedWritableRecord<T>): void {
  if (node._pullSubCount === 0 && node._upstreamSub?.isComputed) {
    const prevDetach = node._detachUpstream;
    const sub = createUpstreamSubscriber(node, false);
    const nextDetach = node._strategy.attach(sub);
    node._upstreamSub = sub;
    node._detachUpstream = nextDetach;
    node.flags &= ~FLAGS.HAS_COMPUTED_SUB;
    node._strategy.demoteSync();
    prevDetach?.();
  }
}

function promoteDerivedChild(target: unknown): void {
  const node = target as SubscribableNode<unknown>;
  if ((node.flags & FLAGS.DISPOSED) !== 0) return;
  node.flags |= FLAGS.HAS_COMPUTED_SUB;
  if ((getBrand(target) & (BrandFlags.Lens | BrandFlags.Merged)) !== 0) {
    const record = target as DerivedWritableRecord<unknown>;
    attachUpstream(record, true);
    record._pullSubCount++;
  }
}

function demoteDerivedChild(target: unknown): void {
  if ((getBrand(target) & (BrandFlags.Lens | BrandFlags.Merged)) !== 0) {
    const record = target as DerivedWritableRecord<unknown>;
    record._pullSubCount = Math.max(0, record._pullSubCount - 1);
    demoteUpstream(record);
  }
}

function recordDerivedRollback<T>(node: DerivedWritableRecord<T>): void {
  if (!scheduler.isBatching || scheduler.hasRollback(node)) return;
  const prevValue = node._value;
  const prevFlags = node.flags & (FLAGS.ASYNC_MASK | FLAGS.DIRTY);
  scheduler.recordRollback(
    node,
    () => {
      if ((node.flags & FLAGS.DISPOSED) !== 0) return;
      node._value = prevValue;
      // Keep version monotonic so unrolled-back effects created inside the batch cannot hit version ABA.
      bumpVersion(node);
      node.flags = (node.flags & ~(FLAGS.ASYNC_MASK | FLAGS.DIRTY)) | prevFlags;
    },
    'derived',
    node.version
  );
}

function evaluateDerived<T>(node: DerivedWritableRecord<T>): T {
  recordDerivedRollback(node);
  const strategy = node._strategy;
  const nextValue = untracked(() => strategy.read());
  if ((node.flags & FLAGS.ASYNC_MASK) === FLAGS.IDLE || !strategy.equals(nextValue, node._value)) {
    bumpVersion(node);
    node._value = nextValue;
  }
  node.flags = (node.flags & ~(FLAGS.DIRTY | FLAGS.IDLE)) | FLAGS.RESOLVED;
  return node._value;
}

function markDerivedDirty<T>(node: DerivedWritableRecord<T>): void {
  const flags = node.flags;
  if ((flags & FLAGS.DISPOSED) !== 0) return;

  recordDerivedRollback(node);

  // Push-only lenses with no downstream Computed/Effect pullers defer evaluation
  // to the microtask flush, avoiding synchronous work on every upstream write.
  if ((flags & FLAGS.HAS_COMPUTED_SUB) === 0) {
    node.flags = flags | FLAGS.DIRTY;
    return;
  }

  const prevVersion = node.version;
  evaluateDerived(node);
  if (node.version !== prevVersion) {
    if (IS_DEV) debug.trackUpdate(node.id);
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
  node._subscriberSlots = null;
  node._value = undefined as T;
  node._lastNotifiedValue = undefined;
}

const derivedWritablePrototype = {
  isComputed: true,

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
      return node._value;
    }

    if (!ctx && !node._upstreamSub?.isComputed) {
      return node._strategy.peek();
    }

    if (ctx) {
      if (ctx.isComputed) {
        attachUpstream(node, true);
      } else {
        if (node._detachUpstream !== null && !node._upstreamSub?.isComputed) {
          node.flags |= FLAGS.DIRTY;
        }
        attachUpstream(node, false);
      }
    }

    let succeeded = false;
    try {
      const value =
        (node.flags & (FLAGS.DIRTY | FLAGS.IDLE)) === 0 ? node._value : evaluateDerived(node);
      succeeded = true;
      return value;
    } finally {
      if (succeeded && ctx && (node.flags & FLAGS.DISPOSED) === 0) {
        ctx.addDependency(node);
      }
      if ((node._subscriberSlots?.size ?? 0) === 0) {
        detachUpstream(node);
      } else if (node._pullSubCount === 0) {
        demoteUpstream(node);
      }
    }
  },
  set value(newValue: unknown) {
    const node = this as unknown as DerivedWritableRecord<unknown>;
    if ((node.flags & FLAGS.DISPOSED) !== 0) return;
    node._strategy.write(newValue);
  },
  peek<T>(this: DerivedWritableRecord<T>): T {
    if ((this.flags & FLAGS.DISPOSED) !== 0) {
      return this._value;
    }
    return this._strategy.peek();
  },
  subscribe<T>(this: DerivedWritableRecord<T>, listener: SubscriberTarget<T>): () => void {
    const prevSize = this._subscriberSlots?.size ?? 0;
    const innerUnsubscribe = nodeSubscribe(this, listener);
    if ((this.flags & FLAGS.DISPOSED) !== 0) {
      return innerUnsubscribe;
    }

    const nextSize = this._subscriberSlots?.size ?? 0;
    const added = nextSize > prevSize;
    const forPull = isComputedSubscriber(listener);

    if (added && forPull) {
      this._pullSubCount++;
    }

    let active = true;
    const unsubscribe = () => {
      if (!active) return;
      active = false;
      innerUnsubscribe();
      if (added && forPull) {
        this._pullSubCount = Math.max(0, this._pullSubCount - 1);
      }
      if ((this._subscriberSlots?.size ?? 0) === 0) {
        detachUpstream(this);
        this.flags = (this.flags & ~FLAGS.ASYNC_MASK) | FLAGS.DIRTY | FLAGS.IDLE;
      } else if (added && forPull && this._pullSubCount === 0) {
        demoteUpstream(this);
      }
    };

    try {
      if (prevSize === 0 && nextSize === 1) {
        attachUpstream(this, forPull);
        this._lastNotifiedValue =
          (this.flags & (FLAGS.DIRTY | FLAGS.IDLE)) === 0 ? this._value : evaluateDerived(this);
      } else if (added && forPull) {
        attachUpstream(this, true);
      }
    } catch (error) {
      unsubscribe();
      throw error;
    }

    return unsubscribe;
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
  path?: string,
  parts?: readonly string[],
  sources?: readonly WritableAtom<unknown>[]
): DerivedWritableRecord<T> {
  const node = Object.create(derivedWritablePrototype) as DerivedWritableRecord<T>;
  node.flags = FLAGS.DIRTY | FLAGS.IDLE;
  (node as { id: DependencyId }).id = generateId();
  node.version = 0;
  node._subscriberSlots = null;
  (node as { [BRAND]: number })[BRAND] = brand;

  node._value = undefined as T;
  node._lastNotifiedValue = undefined;
  node._strategy = strategy;
  node._upstreamSub = null;
  node._detachUpstream = null;
  node._pullSubCount = 0;
  node._root = root;
  node._path = path;
  node._parts = parts;
  node._sources = sources;

  if (IS_DEV) debug.attachDebugInfo(node, debugType, debugName);
  return node;
}

function getBrand(node: unknown): number {
  return ((node as Partial<ReactiveRecord> | null)?.[BRAND] as number | undefined) ?? 0;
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
  let parts = fullPath.split('.');

  if ((getBrand(atom) & BrandFlags.Lens) !== 0) {
    const parentLens = atom as unknown as DerivedWritableRecord<T>;
    if (parentLens._root && parentLens._path !== undefined) {
      root = parentLens._root;
      fullPath = `${parentLens._path}.${path}`;
      parts = parentLens._parts ? [...parentLens._parts, ...parts] : fullPath.split('.');
    }
  }

  const hasForbiddenKey = hasForbiddenPathKey(parts);

  return createDerivedWritable<PathValue<T, P>>(
    BrandFlags.Atom | BrandFlags.Writable | BrandFlags.Lens,
    'lens',
    {
      read: () => getPathValueTrusted(root.value, parts, hasForbiddenKey),
      peek: () => getPathValueTrusted(root.peek(), parts, hasForbiddenKey),
      write: (newValue: PathValue<T, P>) => {
        const currentValue = root.peek();
        const updatedValue = setDeepValueTrusted(currentValue, parts, newValue, hasForbiddenKey);
        if (updatedValue !== currentValue) root.value = updatedValue;
      },
      equals: (nextValue, previousValue) => Object.is(nextValue, previousValue),
      attach: (sub) => root.subscribe(sub),
      promoteSync: () => promoteDerivedChild(root),
      demoteSync: () => demoteDerivedChild(root),
    },
    fullPath,
    root,
    fullPath,
    parts
  );
}

/**
 * Pure core of merged writes: partitions `incoming` by key ownership (last object wins per key,
 * source index for primitives) and returns, per source, `[next]` or `undefined` if unchanged.
 */
function partitionMergedWrite(
  sourceValues: readonly unknown[],
  incoming: Record<string, unknown>
): (readonly [next: unknown] | undefined)[] {
  const keyOwner = new Map<string, number>();
  for (let i = 0; i < sourceValues.length; i++) {
    const srcVal = sourceValues[i];
    if (srcVal != null && typeof srcVal === 'object') {
      for (const key of Object.keys(srcVal)) keyOwner.set(key, i);
    } else if (srcVal != null) {
      keyOwner.set(String(i), i);
    }
  }

  if (IS_DEV) {
    const unknownKeys = Object.keys(incoming).filter((key) => !keyOwner.has(key));
    if (unknownKeys.length > 0) {
      console.warn(
        `${LOG_PREFIX} Ignoring unowned key(s) in merged lens write: ${unknownKeys.join(', ')}.`
      );
    }
  }

  return sourceValues.map((srcVal, i) => {
    if (srcVal != null && typeof srcVal === 'object') {
      const srcObj = srcVal as Record<string, unknown>;
      let updates: Record<string, unknown> | undefined;
      for (const [key, owner] of keyOwner) {
        if (owner !== i || !Object.hasOwn(incoming, key)) continue;
        if (!Object.is(srcObj[key], incoming[key])) {
          updates ??= (
            Array.isArray(srcObj)
              ? srcObj.slice()
              : Object.create(
                  Object.getPrototypeOf(srcObj),
                  Object.getOwnPropertyDescriptors(srcObj)
                )
          ) as Record<string, unknown>;
          Object.defineProperty(updates, key, {
            value: incoming[key],
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
      return updates && ([updates] as const);
    }
    const indexKey = String(i);
    return keyOwner.get(indexKey) === i &&
      Object.hasOwn(incoming, indexKey) &&
      !Object.is(srcVal, incoming[indexKey])
      ? ([incoming[indexKey]] as const)
      : undefined;
  });
}

/**
 * Merges multiple writable lenses into a single unified derived writable node.
 */
export function mergeLenses<L extends WritableAtom<unknown>[]>(
  ...lenses: L
): WritableAtom<MergedDependencyValue<L>> {
  const flatLenses: WritableAtom<unknown>[] = [];
  for (const lens of lenses) {
    if ((getBrand(lens) & BrandFlags.Merged) !== 0) {
      const mergedRecord = lens as unknown as DerivedWritableRecord<unknown>;
      if (mergedRecord._sources) {
        for (const src of mergedRecord._sources) flatLenses.push(src);
        continue;
      }
    }
    flatLenses.push(lens);
  }

  return createDerivedWritable<MergedDependencyValue<L>>(
    BrandFlags.Atom | BrandFlags.Writable | BrandFlags.Merged,
    'merged-lens',
    {
      read: () => mergeValues<MergedDependencyValue<L>>(flatLenses, (l) => l.value),
      peek: () => mergeValues<MergedDependencyValue<L>>(flatLenses, (l) => l.peek()),
      write: (newValue: MergedDependencyValue<L>) => {
        if (newValue == null || typeof newValue !== 'object') {
          throw new TypeError('Merged lens write requires an object value.');
        }
        const incoming = newValue as Record<string, unknown>;
        const nextValues = partitionMergedWrite(
          flatLenses.map((l) => l.peek()),
          incoming
        );

        batch(() => {
          for (let i = 0; i < flatLenses.length; i++) {
            const next = nextValues[i];
            if (next) (flatLenses[i] as WritableAtom<unknown>).value = next[0];
          }
        });
      },
      equals: (nextValue, previousValue) => shallowEqual(nextValue, previousValue),
      attach: (sub) => {
        const unsubs: (() => void)[] = [];
        try {
          for (const lens of flatLenses) unsubs.push(lens.subscribe(sub));
        } catch (error) {
          for (const unsub of unsubs) unsub();
          throw error;
        }
        return () => {
          for (const unsub of unsubs) unsub();
        };
      },
      promoteSync: () => {
        for (const lens of flatLenses) promoteDerivedChild(lens);
      },
      demoteSync: () => {
        for (const lens of flatLenses) demoteDerivedChild(lens);
      },
    },
    undefined,
    undefined,
    undefined,
    undefined,
    flatLenses
  );
}

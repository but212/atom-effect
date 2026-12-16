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

import { mergeValues, type SlotBuffer, shallowEqual } from '@but212/atom-effect-utils';
import { BRAND, BrandFlags, ERROR_MESSAGES, FLAGS, IS_DEV, UNINITIALIZED_EPOCH } from '@/constants';
import {
  nodeNotifySubscribers,
  nodeSubscribe,
  promoteComputedSubscriber,
  trackingContext,
  untracked,
} from '@/core/base';
import type {
  DependencyId,
  MergedDependencyValue,
  SubscribableNode,
  Subscriber,
  SubscriberTarget,
  WritableAtom,
} from '@/types';
import {
  debug,
  generateId,
  getPathValueTrusted,
  hasForbiddenPathKey,
  nextSmi,
  type Paths,
  type PathValue,
  setDeepValueTrusted,
} from '@/utils';
import { batch } from './scheduler';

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
  _parts?: readonly string[] | undefined;
  _sources?: readonly WritableAtom<unknown>[] | undefined;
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
  path?: string,
  parts?: readonly string[],
  sources?: readonly WritableAtom<unknown>[]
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
  node._parts = parts;
  node._sources = sources;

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
  let parts = fullPath.split('.');

  if (((atom[BRAND] ?? 0) & BrandFlags.Lens) !== 0) {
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
        if (((root[BRAND] || 0) & BrandFlags.Merged) !== 0) {
          throw new Error(ERROR_MESSAGES.LENS_WRITE_THROUGH_MERGED_ROOT(fullPath));
        }
        const currentValue = root.peek();
        const updatedValue = setDeepValueTrusted(currentValue, parts, newValue, hasForbiddenKey);
        if (updatedValue !== currentValue) root.value = updatedValue;
      },
      equals: (nextValue, previousValue) => Object.is(nextValue, previousValue),
      attach: (sub) => root.subscribe(sub),
      promoteSync: () => {
        promoteComputedSubscriber(root as unknown as SubscribableNode<unknown>);
        if (((root[BRAND] ?? 0) & (BrandFlags.Lens | BrandFlags.Merged)) !== 0) {
          attachUpstream(root as unknown as DerivedWritableRecord<unknown>, true);
        }
      },
    },
    fullPath,
    root,
    fullPath,
    parts
  );
}

/**
 * Merges multiple writable lenses into a single unified derived writable node.
 */
export function mergeLenses<L extends WritableAtom<unknown>[]>(
  ...lenses: L
): WritableAtom<MergedDependencyValue<L>> {
  const flatLenses: WritableAtom<unknown>[] = [];
  for (const lens of lenses) {
    if (((lens[BRAND] ?? 0) & BrandFlags.Merged) !== 0) {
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
      read: () =>
        mergeValues<WritableAtom<unknown>, MergedDependencyValue<L>>(flatLenses, (l) => l.value),
      peek: () =>
        mergeValues<WritableAtom<unknown>, MergedDependencyValue<L>>(flatLenses, (l) => l.peek()),
      write: (newValue: MergedDependencyValue<L>) => {
        batch(() => {
          for (const lens of flatLenses) lens.value = newValue;
        });
      },
      equals: (nextValue, previousValue) => shallowEqual(nextValue, previousValue),
      attach: (sub) => {
        const unsubs: (() => void)[] = [];
        for (const lens of flatLenses) unsubs.push(lens.subscribe(sub));
        return () => {
          for (const unsub of unsubs) unsub();
        };
      },
      promoteSync: () => {
        for (const lens of flatLenses) {
          promoteComputedSubscriber(lens as unknown as SubscribableNode<unknown>);
          if (((lens[BRAND] ?? 0) & (BrandFlags.Lens | BrandFlags.Merged)) !== 0) {
            attachUpstream(lens as unknown as DerivedWritableRecord<unknown>, true);
          }
        }
      },
    },
    undefined,
    undefined,
    undefined,
    undefined,
    flatLenses
  );
}

/**
 * Creates a lens factory for a specific atom.
 */
export const lensFor =
  <T extends object>(atom: WritableAtom<T>) =>
  <P extends Paths<T>>(path: P) =>
    atomLens(atom, path);

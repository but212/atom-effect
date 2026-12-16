import { describe, expect, it, vi } from 'vitest';
import {
  aeNextTick,
  atom,
  atomLens,
  BRAND,
  BrandFlags,
  computed,
  effect,
  getPathValue,
  LENS_CLONE,
  lensFor,
  mergeLenses,
  type WritableAtom,
} from '@/index';

function unsafeAtomLens<T extends object, V = unknown>(
  atom: WritableAtom<T>,
  path: string
): WritableAtom<V> {
  return atomLens(atom, path as never) as WritableAtom<V>;
}

describe('Lens System', () => {
  describe('mergeLenses()', () => {
    it('should unify multiple object-based lenses into a single intersected lens', () => {
      const user = atom({
        profile: { name: 'Alice' },
        settings: { age: 25 },
        city: 'Seoul',
      });
      const profileLens = atomLens(user, 'profile');
      const settingsLens = atomLens(user, 'settings');

      const combined = mergeLenses(profileLens, settingsLens);

      expect(combined.value).toEqual({ name: 'Alice', age: 25 });

      combined.value = { name: 'Bob', age: 30 };
      expect(user.value.profile.name).toBe('Bob');
      expect(user.value.settings.age).toBe(30);
      expect(user.value.city).toBe('Seoul');
    });

    it('should maintain reactivity across all source lenses', async () => {
      const user = atom({
        profile: { name: 'Alice' },
        settings: { age: 25 },
      });
      const profileLens = atomLens(user, 'profile');
      const settingsLens = atomLens(user, 'settings');
      const combined = mergeLenses(profileLens, settingsLens);

      let callCount = 0;
      combined.subscribe(() => {
        callCount++;
      });

      user.value = { ...user.value, profile: { name: 'Bob' } };
      await aeNextTick();
      expect(callCount).toBe(1);
      expect(combined.value.name).toBe('Bob');

      settingsLens.value = { age: 30 };
      await aeNextTick();
      expect(callCount).toBe(2);
      expect(combined.value.age).toBe(30);
    });

    it('should manage lifecycle and subscriptions correctly', () => {
      const user = atom({ a: { x: 1 }, b: { y: 2 } });
      const aLens = atomLens(user, 'a');
      const bLens = atomLens(user, 'b');
      const combined = mergeLenses(aLens, bLens);

      combined.subscribe(() => {});
      expect(user.subscriberCount()).toBe(2);

      combined.dispose();
      expect(user.subscriberCount()).toBe(0);
    });
  });

  describe('atomLens()', () => {
    describe('basic & deep nesting', () => {
      it('should use the class clone hook to preserve private fields during deep updates', () => {
        class Counter {
          #count: number;
          label: string;

          constructor(count: number, label: string) {
            this.#count = count;
            this.label = label;
          }

          increment() {
            this.#count++;
          }

          get count() {
            return this.#count;
          }

          [LENS_CLONE]() {
            return new Counter(this.#count, this.label);
          }
        }

        const original = new Counter(3, 'before');
        const store = atom({ counter: original });
        const labelLens = atomLens(store, 'counter.label');

        labelLens.value = 'after';

        expect(store.value.counter).not.toBe(original);
        expect(store.value.counter).toBeInstanceOf(Counter);
        expect(store.value.counter.label).toBe('after');
        store.value.counter.increment();
        expect(store.value.counter.count).toBe(4);
        expect(original.count).toBe(3);
      });

      it.each([
        ['same object', (source: object) => source],
        ['non-object', () => null],
        ['different prototype', () => ({})],
      ])(
        'should reject an invalid class clone result (%s) without updating the root atom',
        (_, clone) => {
          class InvalidClone {
            value = 'before';

            [LENS_CLONE](): unknown {
              return clone(this);
            }
          }

          const original = new InvalidClone();
          const store = atom({ model: original });
          const valueLens = atomLens(store, 'model.value');

          expect(() => {
            valueLens.value = 'after';
          }).toThrow(TypeError);
          expect(store.value.model).toBe(original);
          expect(store.value.model.value).toBe('before');
        }
      );

      it('should handle single-level property access', () => {
        const store = atom({ count: 0 });
        const lens = atomLens(store, 'count');

        lens.value = 10;
        expect(store.value.count).toBe(10);
      });

      it('should traverse deep nested structures with structural sharing', () => {
        const store = atom({
          ui: { theme: 'dark', sidebar: { collapsed: false } },
          data: { list: [] },
        });

        const collapsedLens = atomLens(store, 'ui.sidebar.collapsed');
        const originalData = store.value.data;

        collapsedLens.value = true;
        expect(store.value.ui.sidebar.collapsed).toBe(true);
        expect(store.value.data).toBe(originalData);
      });

      it('should not auto-vivify paths through null values', () => {
        const store = atom<{ profile: { name: string } | null }>({ profile: null });
        const nameLens = atomLens(store, 'profile.name');

        nameLens.value = 'Bob';
        expect(store.value.profile).toBeNull();
      });
    });

    describe('collection support (Array & Map)', () => {
      it('should support array indices in paths', () => {
        const store = atom({ items: [{ text: 'A' }, { text: 'B' }] });
        const lens = atomLens(store, 'items.1.text');

        expect(lens.value).toBe('B');
        lens.value = 'C';
        expect(Array.isArray(store.value.items)).toBe(true);
        expect(store.value.items[1]?.text).toBe('C');
      });

      it('should handle Map instances via dot-notation keys', () => {
        const store = atom({
          registry: new Map([['user_1', { name: 'Alice' }]]),
        });
        const nameLens = atomLens(store, 'registry.user_1.name');

        expect(nameLens.value).toBe('Alice');
        nameLens.value = 'Bob';
        expect(store.value.registry.get('user_1')?.name).toBe('Bob');
      });
    });
  });

  describe('lensFor()', () => {
    it('should provide a lens factory', () => {
      const store = atom({ profile: { name: 'Alice' } });
      const lensFactory = lensFor(store);
      const nameLens = lensFactory('profile.name');

      expect(nameLens.value).toBe('Alice');
      nameLens.value = 'Bob';
      expect(store.value.profile.name).toBe('Bob');
    });
  });

  describe('getPathValue()', () => {
    it.each([
      ['standard objects', { a: { b: 42 } }, ['a', 'b'], 42],
      ['Map instances', new Map<string, unknown>([['key', 'map-value']]), ['key'], 'map-value'],
      [
        'functions',
        Object.assign(() => {}, { customProp: 'hello-func' }),
        ['customProp'],
        'hello-func',
      ],
      ['primitive string length', 'hello', ['length'], 5],
      ['nullish root (null)', null, ['a'], undefined],
      ['nullish root (undefined)', undefined, ['a'], undefined],
      ['missing object path', {}, ['a'], undefined],
      ['missing primitive prop', 'hello', ['invalidProp'], undefined],
      ['forbidden __proto__', {}, ['__proto__'], undefined],
      ['forbidden constructor', {}, ['constructor'], undefined],
      ['forbidden prototype', {}, ['prototype'], undefined],
    ])('handles %s', (_desc, target, path, expected) => {
      expect(getPathValue(target, path)).toBe(expected);
    });

    it('should retrieve prototype methods from primitives', () => {
      expect(getPathValue(true, ['toString'])).toBeTypeOf('function');
    });
  });

  describe('reactivity & lifecycle', () => {
    it('should not leak a root subscription for duplicate lens listeners', () => {
      const store = atom({ x: 1 });
      const lens = atomLens(store, 'x');
      const listener = () => {};

      const unsubscribe1 = lens.subscribe(listener);
      const unsubscribe2 = lens.subscribe(listener);

      expect(lens.subscriberCount()).toBe(1);
      expect(store.subscriberCount()).toBe(1);

      unsubscribe1();
      unsubscribe2();
      expect(lens.subscriberCount()).toBe(0);
      expect(store.subscriberCount()).toBe(0);
    });

    it('should share a single root subscription for multiple lens listeners', () => {
      const store = atom({ x: 1 });
      const lens = atomLens(store, 'x');

      expect(store.subscriberCount()).toBe(0);

      const unsub1 = lens.subscribe(() => {});
      const unsub2 = lens.subscribe(() => {});

      expect(lens.subscriberCount()).toBe(2);
      expect(store.subscriberCount()).toBe(1);

      unsub1();
      unsub2();
      expect(store.subscriberCount()).toBe(0);
    });

    it('should filter noise (including NaN) and avoid redundant notifications', async () => {
      const store = atom({ a: 1, b: 2, num: Number.NaN });
      const aLens = atomLens(store, 'a');
      const numLens = atomLens(store, 'num');

      let aCalls = 0;
      let numCalls = 0;
      aLens.subscribe(() => {
        aCalls++;
      });
      numLens.subscribe(() => {
        numCalls++;
      });

      store.value = { ...store.value, b: 3 };
      await aeNextTick();
      expect(aCalls).toBe(0);

      aLens.value = 1;
      await aeNextTick();
      expect(aCalls).toBe(0);

      numLens.value = Number.NaN;
      await aeNextTick();
      expect(numCalls).toBe(0);

      aLens.value = 10;
      await aeNextTick();
      expect(aCalls).toBe(1);
    });

    it('should clear internal references in unsubscribe returned closure to prevent memory leaks', () => {
      const store = atom({ x: 1, y: 2 });
      const lens = atomLens(store, 'x');
      const spy = vi.fn();
      const unsubscribeCallback = lens.subscribe(spy);

      expect(lens.subscriberCount()).toBe(1);
      unsubscribeCallback();
      expect(lens.subscriberCount()).toBe(0);
      expect(() => unsubscribeCallback()).not.toThrow();

      const l1 = atomLens(store, 'x');
      const l2 = atomLens(store, 'y');
      const merged = mergeLenses(l1, l2);
      const mergedSpy = vi.fn();
      const mergedUnsub = merged.subscribe(mergedSpy);

      expect(merged.subscriberCount()).toBe(1);
      mergedUnsub();
      expect(merged.subscriberCount()).toBe(0);
      expect(() => mergedUnsub()).not.toThrow();
    });

    it.each([
      {
        name: 'LensImpl',
        create: () => {
          const store = atom({ x: 1 });
          const target = atomLens(store, 'x');
          return { target, hookSource: store, sources: [store] };
        },
      },
      {
        name: 'MergedLensImpl',
        create: () => {
          const store = atom({ x: 1, y: 2 });
          const l1 = atomLens(store, 'x');
          const l2 = atomLens(store, 'y');
          const target = mergeLenses(l1, l2);
          return { target, hookSource: l1, sources: [l1, l2] };
        },
      },
    ])('should handle re-entrant subscription safely in $name', ({ create }) => {
      const { target, hookSource, sources } = create();
      const typedSource = hookSource as WritableAtom<unknown>;
      const originalSubscribe = typedSource.subscribe.bind(typedSource);
      let nestedUnsub = null as (() => void) | null;
      let reentered = false;
      typedSource.subscribe = (listener) => {
        const unsubscribeCallback = originalSubscribe(listener);
        return () => {
          if (!reentered) {
            reentered = true;
            nestedUnsub = (target as WritableAtom<unknown>).subscribe(() => {});
          }
          unsubscribeCallback();
        };
      };

      const unsub = target.subscribe(() => {});
      expect(hookSource.subscriberCount()).toBe(1);

      unsub();
      expect(target.subscriberCount()).toBe(1);

      nestedUnsub?.();
      for (const source of sources) {
        expect(source.subscriberCount()).toBe(0);
      }
      expect(target.subscriberCount()).toBe(0);
    });

    it('should preserve prototype of class instances', () => {
      class User {
        constructor(public name: string) {}
        greet() {
          return `Hi ${this.name}`;
        }
      }
      const store = atom({ user: new User('Alice') });
      const nameLens = atomLens(store, 'user.name');

      nameLens.value = 'Bob';
      expect(store.value.user).toBeInstanceOf(User);
      expect(store.value.user.greet()).toBe('Hi Bob');
    });
  });

  describe('disposed lens behavior', () => {
    it.each([
      {
        name: 'LensImpl',
        create: () => {
          const store = atom({ x: 1 });
          const target = atomLens(store, 'x');
          return {
            target,
            sources: [store],
            write: () => {
              target.value = 10;
            },
            assertRootUnchanged: () => expect(store.value).toEqual({ x: 1 }),
          };
        },
      },
      {
        name: 'MergedLensImpl',
        create: () => {
          const store = atom({ a: { x: 1 }, b: { y: 2 } });
          const l1 = atomLens(store, 'a');
          const l2 = atomLens(store, 'b');
          const target = mergeLenses(l1, l2);
          return {
            target,
            sources: [l1, l2],
            write: () => {
              target.value = { x: 20, y: 30 };
            },
            assertRootUnchanged: () => expect(store.value).toEqual({ a: { x: 1 }, b: { y: 2 } }),
          };
        },
      },
    ])(
      'ignores writes, marks isDisposed, and returns no-op unsubscribe after disposing $name',
      ({ create }) => {
        const { target, sources, write, assertRootUnchanged } = create();
        const disposable = target as unknown as { isDisposed: boolean };
        expect(disposable.isDisposed).toBe(false);

        target.dispose();
        expect(disposable.isDisposed).toBe(true);

        write();
        assertRootUnchanged();

        const unsubscribeCallback = target.subscribe(() => {});
        for (const source of sources) {
          expect(source.subscriberCount()).toBe(0);
        }
        expect(target.subscriberCount()).toBe(0);
        expect(() => unsubscribeCallback()).not.toThrow();
      }
    );
  });

  describe('security & prototype pollution', () => {
    it('should block prototype pollution attempts', () => {
      const store = atom({ data: {} });
      const malicious = ['__proto__.polluted', 'constructor.prototype.polluted'];

      for (const path of malicious) {
        const pollutedLens = unsafeAtomLens(store, path);
        pollutedLens.value = 'evil';
        expect(Reflect.get({}, 'polluted')).toBeUndefined();
      }
    });

    it('should prevent reading dangerous internal properties', () => {
      const store = atom({ data: 'initial' });
      const protoLens = unsafeAtomLens(store, '__proto__');
      expect(protoLens.value).toBeUndefined();
    });
  });

  describe('MergedWritableLensImpl mechanics', () => {
    it('should expose the correct BRAND value', () => {
      const firstAtom = atom({ x: 1 });
      const secondAtom = atom({ y: 2 });
      const merged = mergeLenses(firstAtom, secondAtom);
      expect(merged[BRAND]).toBe(BrandFlags.Atom | BrandFlags.Writable | BrandFlags.Merged);
    });
  });

  describe('Lens over a merged root', () => {
    it('should throw on write and leave both sources untouched', () => {
      const user = atom({ name: 'Alice' });
      const prefs = atom({ theme: 'dark' });
      const nameLens = atomLens(mergeLenses(user, prefs), 'name');

      expect(nameLens.value).toBe('Alice');
      expect(() => {
        nameLens.value = 'Bob';
      }).toThrowError(/merged lens/);

      expect(user.value).toEqual({ name: 'Alice' });
      expect(prefs.value).toEqual({ theme: 'dark' });
    });

    it('should preserve Object.create(null) prototype on lens updates', () => {
      const nullProtoObj: Record<string, unknown> = Object.create(null);
      nullProtoObj.key = 'initial';
      const root = atom(nullProtoObj);
      const l = atomLens(root, 'key');

      l.value = 'updated';
      expect(l.value).toBe('updated');
      expect(root.value.key).toBe('updated');
      expect(Object.getPrototypeOf(root.value)).toBeNull();
    });

    it('should filter unrelated root updates during pull tracking in computed and effect', async () => {
      const store = atom({ a: 1, b: 2 });
      const aLens = atomLens(store, 'a');

      let computedRuns = 0;
      const doubledA = computed(() => {
        computedRuns++;
        return aLens.value * 2;
      });

      let effectRuns = 0;
      const stop = effect(() => {
        effectRuns++;
        void doubledA.value;
      });

      expect(doubledA.value).toBe(2);
      expect(computedRuns).toBe(1);
      expect(effectRuns).toBe(1);

      // Unrelated sibling field update should not re-run downstream computed or effect
      store.value = { ...store.value, b: 3 };
      await aeNextTick();
      expect(doubledA.value).toBe(2);
      expect(computedRuns).toBe(1);
      expect(effectRuns).toBe(1);

      // Relevant field update should propagate through pull tracking
      store.value = { ...store.value, a: 5 };
      await aeNextTick();
      expect(doubledA.value).toBe(10);
      expect(computedRuns).toBe(2);
      expect(effectRuns).toBe(2);

      stop.dispose();
    });

    it('should read fresh value when promoted from push-only to pull during pending upstream write', () => {
      const root = atom({ a: 1 });
      const l = atomLens(root, 'a');
      const unsub = l.subscribe(() => {});

      root.value = { a: 2 };
      const c = computed(() => l.value);
      expect(c.value).toBe(2);

      c.dispose();
      unsub();
    });

    it('should promote nested lens upstream when mergeLenses transitions from push to pull', () => {
      const root = atom({ obj: { x: 1 }, b: 2 });
      const l = atomLens(root, 'obj');
      const m = mergeLenses(l);
      const unsub = m.subscribe(() => {});

      const c = computed(() => m.value.x);
      expect(c.value).toBe(1);

      root.value = { obj: { x: 2 }, b: 2 };
      expect(c.value).toBe(2);

      c.dispose();
      unsub();
    });

    it('should detach upstream subscription when dropped inside nested computed evaluation', () => {
      const root = atom({ a: 1, flag: true });
      const l = atomLens(root, 'a');
      const inner = computed(() => (root.value.flag ? l.value : 0));
      const outer = computed(() => inner.value + 1);

      expect(outer.value).toBe(2);
      expect(root.subscriberCount()).toBe(2);

      root.value = { a: 1, flag: false };
      expect(outer.value).toBe(1);
      expect(l.subscriberCount()).toBe(0);
      expect(root.subscriberCount()).toBe(1);

      outer.dispose();
      inner.dispose();
    });

    it('should return fresh value on untracked read when only a push subscriber is attached', () => {
      const root = atom({ x: 1 });
      const l = atomLens(root, 'x');
      const unsub = l.subscribe(() => {});

      root.value = { x: 2 };
      expect(l.value).toBe(2);

      unsub();
    });

    it('should promote merged root upstream when atomLens(mergeLenses(...)) transitions from push to pull', () => {
      const a = atom({ x: 1 });
      const b = atom({ y: 2 });
      const m = mergeLenses(a, b);
      const l = atomLens(m, 'x');

      const unsubM = m.subscribe(() => {});
      const unsubL = l.subscribe(() => {});

      const c = computed(() => l.value);
      expect(c.value).toBe(1);

      a.value = { x: 10 };
      expect(c.value).toBe(10);

      c.dispose();
      unsubL();
      unsubM();
    });

    it('should allow constructor and prototype keys on Map instances while blocking them on plain objects', () => {
      const map = new Map<string, string>([
        ['constructor', 'map-ctor'],
        ['prototype', 'map-proto'],
      ]);
      expect(getPathValue(map, ['constructor'])).toBe('map-ctor');
      expect(getPathValue(map, ['prototype'])).toBe('map-proto');

      const store = atom({ dict: map });
      const ctorLens = atomLens(store, 'dict.constructor');
      expect(ctorLens.value).toBe('map-ctor');
      ctorLens.value = 'updated-ctor';
      expect(store.value.dict.get('constructor')).toBe('updated-ctor');
    });

    it('should flatten nested mergeLenses compositions', () => {
      const a = atom({ x: 1 });
      const b = atom({ y: 2 });
      const c = atom({ z: 3 });

      const merged = mergeLenses(mergeLenses(a, b), c);
      const unsub = merged.subscribe(() => {});

      expect(merged.value).toEqual({ x: 1, y: 2, z: 3 });
      expect(a.subscriberCount()).toBe(1);
      expect(b.subscriberCount()).toBe(1);
      expect(c.subscriberCount()).toBe(1);

      unsub();
      expect(a.subscriberCount()).toBe(0);
      expect(b.subscriberCount()).toBe(0);
      expect(c.subscriberCount()).toBe(0);
    });

    it('should support static path inference beyond depth 8', () => {
      const deep = atom({
        l1: { l2: { l3: { l4: { l5: { l6: { l7: { l8: { l9: { l10: 'ok' } } } } } } } } },
      });
      const leafLens = atomLens(deep, 'l1.l2.l3.l4.l5.l6.l7.l8.l9.l10');
      expect(leafLens.value).toBe('ok');
      leafLens.value = 'updated';
      expect(deep.value.l1.l2.l3.l4.l5.l6.l7.l8.l9.l10).toBe('updated');
    });
  });
});

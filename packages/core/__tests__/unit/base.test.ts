import { describe, expect, it, vi } from 'vitest';
import {
  aeNextTick,
  atom,
  computed,
  effect,
  isAtom,
  isComputed,
  isEffect,
  isWritable,
} from '@/index';
import { BRAND, BrandFlags, FLAGS } from '@/internal/constants';
import { nextSmi } from '@/internal/primitives';
import { nodeNotifySubscribers } from '@/internal/subscription';
import { trackingContext, untracked } from '@/internal/tracking';
import type { DependencySubscriber, SubscribableNode } from '@/types';

describe('Core Engine Primitives (subscription, tracking, guards, primitives)', () => {
  describe('Tracking Context Primitives', () => {
    describe('untracked()', () => {
      it('suppresses dependency collection while allowing value access', async () => {
        const firstAtom = atom(1);
        const secondAtom = atom(10);
        let computeCount = 0;

        const computedInstance = computed(() => {
          computeCount++;
          return firstAtom.value + untracked(() => secondAtom.value);
        });

        expect(computedInstance.value).toBe(11);

        secondAtom.value = 20;
        await aeNextTick();
        expect(computedInstance.value).toBe(11);
        expect(computeCount).toBe(1);

        firstAtom.value = 2;
        await aeNextTick();
        expect(computedInstance.value).toBe(22);
        expect(computeCount).toBe(2);

        expect(untracked(() => 'foo')).toBe('foo');
      });
    });

    describe('trackingContext.current restoration', () => {
      it('suppresses tracking inside untracked and restores it afterwards, including on throw', () => {
        const outer: DependencySubscriber = { addDependency: () => {} };

        trackingContext.current = outer;
        try {
          untracked(() => {
            expect(trackingContext.current).toBeNull();
            untracked(() => expect(trackingContext.current).toBeNull());
            expect(trackingContext.current).toBeNull();
          });
          expect(trackingContext.current).toBe(outer);

          expect(() =>
            untracked(() => {
              throw new Error('boom');
            })
          ).toThrow('boom');
          expect(trackingContext.current).toBe(outer);
        } finally {
          trackingContext.current = null;
        }

        expect(trackingContext.current).toBeNull();
      });
    });

    describe('Asynchronous tracking boundaries (Limitations)', () => {
      it('does not track dependencies accessed after an await boundary', async () => {
        vi.useFakeTimers();
        const someAtom = atom(0);
        let runs = 0;

        const computedInstance = computed(
          async () => {
            runs++;
            await new Promise((resolve) => setTimeout(resolve, 10));
            return someAtom.value;
          },
          { pendingValue: -1 }
        );

        computedInstance.value;
        await vi.advanceTimersByTimeAsync(10);
        expect(runs).toBe(1);

        someAtom.value = 1;
        await vi.advanceTimersByTimeAsync(10);
        await computedInstance.value;
        expect(runs).toBe(1);
      });

      it('ensures subscriber notifications are untracked even when triggered inside a tracking context', async () => {
        const trigger = atom(0, { sync: true });
        const leakSource = atom(0);
        let parentRuns = 0;

        trigger.subscribe(() => {
          leakSource.value;
        });

        const parent = effect(() => {
          parentRuns++;
          trigger.value = parentRuns;
        });

        await aeNextTick();
        expect(parentRuns).toBe(1);

        leakSource.value = 99;
        await aeNextTick();
        expect(parentRuns).toBe(1);

        parent.dispose();
      });
    });
  });

  describe('Internal Engine API Functions', () => {
    describe('nodeNotifySubscribers()', () => {
      it('handles undefined slots gracefully without throwing TypeError', () => {
        const mockNode = {} as SubscribableNode<void>;
        expect(() => {
          nodeNotifySubscribers(mockNode, undefined, undefined);
        }).not.toThrow();
      });

      it('does not invoke subscribers added during notification when >4 subscribers exist', () => {
        const source = atom(0, { sync: true });
        const lateSubscriber = vi.fn();
        let added = false;

        source.subscribe(() => {
          if (!added) {
            added = true;
            source.subscribe(lateSubscriber);
          }
        });
        for (let i = 0; i < 4; i++) {
          source.subscribe(() => {});
        }

        source.value = 1;
        expect(lateSubscriber).not.toHaveBeenCalled();

        source.value = 2;
        expect(lateSubscriber).toHaveBeenCalledTimes(1);
        expect(lateSubscriber).toHaveBeenCalledWith(2, 1);
      });
    });

    describe('Error Handling Timing', () => {
      it('should propagate the original evaluation error to subscribers instead of a circular dependency error', () => {
        const errorMsg = 'computation failed';
        const computedInstance = computed(() => {
          throw new Error(errorMsg);
        });

        let subscriberError = null as unknown as Error;
        computedInstance.subscribe(() => {
          try {
            computedInstance.value;
          } catch (err: unknown) {
            subscriberError = err as Error;
          }
        });

        expect(() => computedInstance.value).toThrow();

        expect(subscriberError).toBeDefined();
        expect(subscriberError.message).toContain(errorMsg);
        expect(subscriberError.message).not.toContain('Circular dependency detected');
      });

      it('preserves HAS_COMPUTED_SUB when a computed subscribes during notification', async () => {
        const source = atom(1);
        let derived: ReturnType<typeof computed<number>> | undefined;

        source.subscribe(() => {
          if (!derived) {
            derived = computed(() => source.value * 2);
            derived.value;
          }
        });

        source.value = 2;
        await aeNextTick();
        expect(derived?.value).toBe(4);

        source.value = 3;
        expect(derived?.value).toBe(6);
      });

      it('clears HAS_COMPUTED_SUB immediately when the last computed subscriber unsubscribes', () => {
        const source = atom(1);
        const computedSub1 = { isComputed: true, execute: () => {} };
        const computedSub2 = { isComputed: true, execute: () => {} };

        const unsub1 = source.subscribe(computedSub1);
        const unsub2 = source.subscribe(computedSub2);
        expect((source as unknown as { flags: number }).flags & FLAGS.HAS_COMPUTED_SUB).not.toBe(0);

        unsub1();
        expect((source as unknown as { flags: number }).flags & FLAGS.HAS_COMPUTED_SUB).not.toBe(0);

        unsub2();
        expect((source as unknown as { flags: number }).flags & FLAGS.HAS_COMPUTED_SUB).toBe(0);
      });
    });
  });

  describe('Core Symbols & Branding', () => {
    describe('BRAND & BrandFlags', () => {
      it('uses Symbol.for to ensure stability across realms/versions', () => {
        expect(BRAND).toBe(Symbol.for('atom-effect/brand'));
      });

      it('defines distinct bitwise flags for each brand', () => {
        const flags = [
          BrandFlags.Atom,
          BrandFlags.Writable,
          BrandFlags.Computed,
          BrandFlags.Effect,
        ];
        const uniqueFlags = new Set(flags);
        expect(uniqueFlags.size).toBe(flags.length);

        let combined = 0;
        for (const flag of flags) {
          expect(combined & flag).toBe(0);
          combined |= flag;
        }
      });
    });

    describe('isAtom() / isWritable() / isComputed() / isEffect()', () => {
      it.each([
        {
          label: 'writable atoms with Atom and Writable flags',
          create: () => atom(42),
          expectedFlags: BrandFlags.Atom | BrandFlags.Writable,
          expectedAtom: true,
          expectedWritable: true,
          expectedComputed: false,
          expectedEffect: false,
        },
        {
          label: 'computed atoms with Atom and Computed flags',
          create: () => computed(() => 100),
          expectedFlags: BrandFlags.Atom | BrandFlags.Computed,
          expectedAtom: true,
          expectedWritable: false,
          expectedComputed: true,
          expectedEffect: false,
        },
        {
          label: 'effects with Effect flag only',
          create: () => effect(() => {}),
          expectedFlags: BrandFlags.Effect,
          expectedAtom: false,
          expectedWritable: false,
          expectedComputed: false,
          expectedEffect: true,
        },
      ])(
        'stamps $label',
        ({
          create,
          expectedFlags,
          expectedAtom,
          expectedWritable,
          expectedComputed,
          expectedEffect,
        }) => {
          const instance = create() as { [BRAND]: number; dispose?: () => void };
          expect(instance[BRAND]).toBe(expectedFlags);
          expect(isAtom(instance)).toBe(expectedAtom);
          expect(isWritable(instance)).toBe(expectedWritable);
          expect(isComputed(instance)).toBe(expectedComputed);
          expect(isEffect(instance)).toBe(expectedEffect);
          instance.dispose?.();
        }
      );

      it('does not identify plain objects as atoms even if they mimic the shape', () => {
        const fakeAtom = {
          value: 1,
          subscribe: () => () => {},
          peek: () => 1,
          subscriberCount: () => 0,
        };

        expect((fakeAtom as { [BRAND]?: unknown })[BRAND]).toBeUndefined();

        expect(isAtom(fakeAtom)).toBe(false);
        expect(isWritable(fakeAtom)).toBe(false);
        expect(isComputed(fakeAtom)).toBe(false);
        expect(isEffect(fakeAtom)).toBe(false);
      });
    });

    describe('brand edge cases', () => {
      it('rejects values with a non-numeric or undefined brand', () => {
        expect(isAtom({ [BRAND]: 'atom' })).toBe(false);
        expect(isAtom({ [BRAND]: undefined })).toBe(false);
        expect(isAtom({ [BRAND]: BrandFlags.Computed })).toBe(false);
        expect(isAtom(null)).toBe(false);
        expect(isAtom(1)).toBe(false);
        expect(isEffect(undefined)).toBe(false);
      });

      it('accepts branded functions', () => {
        const branded = Object.assign(() => {}, { [BRAND]: BrandFlags.Atom });
        expect(isAtom(branded)).toBe(true);
        expect(isWritable(branded)).toBe(false);
      });
    });

    describe('Utility Helpers', () => {
      describe('nextSmi', () => {
        it('should increment SMI values normally', () => {
          expect(nextSmi(1)).toBe(2);
        });

        it('should wrap around to 0 when next overflows SMI_MAX', () => {
          // SMI_MAX is 0x3fffffff
          expect(nextSmi(0x3fffffff)).toBe(0);
        });
      });
    });
  });
});

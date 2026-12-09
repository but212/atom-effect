import { describe, expect, it, vi } from 'vitest';
import {
  nodeNotifySubscribers,
  runInTrackingContext,
  trackingContext,
  untracked,
} from '@/core/base';
import { aeNextTick, atom, computed, effect } from '@/index';
import type { DependencySubscriber, SubscribableNode } from '@/types';

describe('BaseEngine (base.ts)', () => {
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
        expect(() =>
          untracked(() => {
            throw new Error('baz');
          })
        ).toThrow('baz');
      });
    });

    describe('trackingContext.current restoration', () => {
      const makeSubscriber = (): DependencySubscriber => ({ addDependency: () => {} });

      it('restores the outer subscriber after nested runInTrackingContext', () => {
        const outer = makeSubscriber();
        const inner = makeSubscriber();
        const seen: unknown[] = [];

        runInTrackingContext(outer, () => {
          seen.push(trackingContext.current);
          runInTrackingContext(inner, () => seen.push(trackingContext.current));
          seen.push(trackingContext.current);
        });

        expect(seen).toEqual([outer, inner, outer]);
        expect(trackingContext.current).toBeNull();
      });

      it('restores the outer subscriber when the callback throws', () => {
        const outer = makeSubscriber();
        const inner = makeSubscriber();

        runInTrackingContext(outer, () => {
          expect(() =>
            runInTrackingContext(inner, () => {
              throw new Error('boom');
            })
          ).toThrow('boom');
          expect(trackingContext.current).toBe(outer);
        });

        expect(trackingContext.current).toBeNull();
      });

      it('suppresses tracking inside untracked and restores it afterwards, including on throw', () => {
        const outer = makeSubscriber();

        runInTrackingContext(outer, () => {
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
        });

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
          { defaultValue: -1 }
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

        try {
          computedInstance.value;
        } catch (_e) {
          // Ignored: first evaluation throws
        }

        expect(subscriberError).toBeDefined();
        expect(subscriberError.message).toContain(errorMsg);
        expect(subscriberError.message).not.toContain('Circular dependency detected');
      });
    });
  });
});

/**
 * @fileoverview Atom Behavior Tests
 */

import { describe, expect, it, vi } from 'vitest';
import { FLAGS, SCHEDULER_CONFIG } from '@/constants';
import { AtomError, aeNextTick, atom, batch, computed, globalScheduler } from '@/index';
import type { ReactiveRecord } from '@/types';

describe('Atom', () => {
  describe('atom() constructor', () => {
    it('sets initial value', () => {
      const someAtom = atom(42);
      expect(someAtom.value).toBe(42);
      expect(atom(null).value).toBeNull();
    });

    it('throws AtomError on initialization if invalid equal option is provided', () => {
      // @ts-expect-error Testing invalid option
      expect(() => atom(0, { equal: 'invalid' })).toThrow(AtomError);
      // @ts-expect-error Testing invalid option
      expect(() => atom(0, { equal: 'invalid' })).toThrow('options.equal must be a function');
    });
  });

  describe('value (getter/setter)', () => {
    describe('async mode (default)', () => {
      it('should optimize notifications via batching, identity check, and net-zero guard', async () => {
        const someAtom = atom(0);
        const notificationLog: Array<[number | undefined, number | undefined]> = [];

        someAtom.subscribe((newValue, oldValue) => notificationLog.push([newValue, oldValue]));

        someAtom.value = 1;
        expect(notificationLog).toHaveLength(0); // Async by default

        someAtom.value = 1; // Same value -> ignored
        someAtom.value = 2;
        someAtom.value = 3;
        await aeNextTick();

        // Should batch rapid updates into one notification
        expect(notificationLog).toEqual([[3, 0]]);
      });

      it('ignores structurally identical updates (Object.is)', async () => {
        const spy = vi.fn();

        const numAtom = atom(NaN);
        numAtom.subscribe(spy);
        numAtom.value = NaN; // ignored
        await aeNextTick();
        expect(spy).not.toHaveBeenCalled();

        // +0 vs -0 are distinct
        numAtom.value = 0;
        numAtom.value = -0;
        await aeNextTick();
        expect(spy).toHaveBeenCalledTimes(1);

        spy.mockClear();

        const testObject = { x: 1 };
        const objAtom = atom(testObject);
        objAtom.subscribe(spy);
        objAtom.value = testObject; // ignored
        await aeNextTick();
        expect(spy).not.toHaveBeenCalled();
      });

      it('implements net-zero guard (returns to original value in batch)', async () => {
        const someAtom = atom(0);
        const spy = vi.fn();
        someAtom.subscribe(spy);

        batch(() => {
          someAtom.value = 4;
          someAtom.value = 0; // Return to 0
        });

        await aeNextTick();
        expect(spy).not.toHaveBeenCalled();
      });
    });

    describe('sync mode ({ sync: true })', () => {
      it('notifies synchronously immediately unless scheduler is batching', () => {
        const someAtom = atom(0, { sync: true });
        const spy = vi.fn();
        someAtom.subscribe(spy);

        // Immediate notification
        someAtom.value = 1;
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy).toHaveBeenCalledWith(1, 0);

        // Suppressed during manual scheduler batch
        batch(() => {
          someAtom.value = 2;
          someAtom.value = 3;
          expect(spy).toHaveBeenCalledTimes(1); // Still 1
        });
        expect(spy).toHaveBeenCalledTimes(2); // Final value synced
        expect(spy).toHaveBeenCalledWith(3, 1);
      });

      it('should maintain order during re-entrancy (Breadth-First)', () => {
        const someAtom = atom(1, { sync: true });
        const notificationLog: string[] = [];

        someAtom.subscribe((newValue, oldValue) => {
          notificationLog.push(`sub1: ${oldValue} -> ${newValue}`);
          if (newValue === 2) someAtom.value = 3; // Re-entry
        });
        someAtom.subscribe((newValue, oldValue) =>
          notificationLog.push(`sub2: ${oldValue} -> ${newValue}`)
        );

        someAtom.value = 2; // Trigger

        expect(notificationLog).toEqual([
          'sub1: 1 -> 2',
          'sub2: 1 -> 2',
          'sub1: 2 -> 3',
          'sub2: 2 -> 3',
        ]);
      });

      it('bounds a self-writing sync subscriber and reports overflow', () => {
        const someAtom = atom(0, { sync: true });
        const unsubscribe = someAtom.subscribe((newValue) => {
          someAtom.value = (newValue as number) + 1;
        });
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const onOverflowSpy = vi.fn();
        globalScheduler.onOverflow = onOverflowSpy;

        someAtom.value = 1;

        // The cascade is cut off at the scheduler's flush limit instead of running forever.
        expect(errorSpy).toHaveBeenCalled();
        expect(String(errorSpy.mock.calls[0]?.[0])).toMatch(
          /Maximum flush iterations \(\d+\) exceeded during synchronous atom notification/
        );
        expect(onOverflowSpy).toHaveBeenCalledTimes(1);
        expect(onOverflowSpy).toHaveBeenCalledWith(1, [someAtom]);
        expect(someAtom.peek()).toBe(1 + SCHEDULER_CONFIG.MAX_FLUSH_ITERATIONS);

        // The atom is still usable once the runaway subscriber is detached.
        globalScheduler.onOverflow = null;
        errorSpy.mockRestore();
        unsubscribe();
        someAtom.value = 7;
        expect(someAtom.peek()).toBe(7);

        someAtom.dispose();
      });

      it('clears ATOM_NOTIFICATION_SCHEDULED before invoking onOverflow so a recovery write notifies subscribers', () => {
        const someAtom = atom(0, { sync: true });
        const observed: unknown[] = [];
        const unsubscribe = someAtom.subscribe((newValue) => {
          if ((newValue as number) > 0) {
            someAtom.value = (newValue as number) + 1;
          }
        });
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        let scheduledFlagInHook = -1;
        globalScheduler.onOverflow = () => {
          scheduledFlagInHook =
            (someAtom as unknown as ReactiveRecord).flags & FLAGS.ATOM_NOTIFICATION_SCHEDULED;
          unsubscribe();
          someAtom.subscribe((v) => observed.push(v));
          someAtom.value = 0;
        };

        someAtom.value = 1;

        expect(scheduledFlagInHook).toBe(0);
        expect(someAtom.peek()).toBe(0);
        expect(observed).toEqual([0]);

        globalScheduler.onOverflow = null;
        errorSpy.mockRestore();
        someAtom.dispose();
      });

      it('does not infinitely recurse when onOverflow writes to a runaway sync atom without detaching', () => {
        const someAtom = atom(0, { sync: true });
        const unsubscribe = someAtom.subscribe((newValue) => {
          someAtom.value = (newValue as number) + 1;
        });
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const onOverflowSpy = vi.fn(() => {
          someAtom.value = 0;
        });
        globalScheduler.onOverflow = onOverflowSpy;

        expect(() => {
          someAtom.value = 1;
        }).not.toThrow();
        expect(onOverflowSpy).toHaveBeenCalledTimes(1);

        globalScheduler.onOverflow = null;
        errorSpy.mockRestore();
        unsubscribe();
        someAtom.dispose();
      });

      it('clears ATOM_NOTIFICATION_SCHEDULED without queuing an empty job when the last computed subscriber unsubscribes during dirty propagation', () => {
        const source = atom(0);
        let unsub: (() => void) | undefined;
        unsub = source.subscribe({
          isComputed: true,
          execute: () => {
            unsub?.();
          },
        });

        const queueBefore = globalScheduler.queueSize;
        source.value = 1;

        expect(source.subscriberCount()).toBe(0);
        expect(
          (source as unknown as ReactiveRecord).flags & FLAGS.ATOM_NOTIFICATION_SCHEDULED
        ).toBe(0);
        expect(globalScheduler.queueSize).toBe(queueBefore);
      });

      it('should handle unsubscription safely during the notification loop (Re-entry)', () => {
        const someAtom = atom(0, { sync: true });
        let unsubscribeCallback: (() => void) | undefined;
        const notificationLog: number[] = [];

        unsubscribeCallback = someAtom.subscribe((newValue) => {
          notificationLog.push(newValue ?? 0);
          if (newValue === 1) unsubscribeCallback?.();
        });
        someAtom.subscribe((newValue) => notificationLog.push(newValue ?? 0));

        expect(someAtom.subscriberCount()).toBe(2);
        someAtom.value = 1;

        expect(notificationLog).toEqual([1, 1]);
        expect(someAtom.subscriberCount()).toBe(1);
      });

      it('should not leave redundant jobs in the scheduler after synchronous re-entrant updates', () => {
        const someAtom = atom(1, { sync: true });
        someAtom.subscribe((newValue) => {
          if (newValue === 2) {
            someAtom.value = 3;
          }
        });

        someAtom.value = 2;
        expect(globalScheduler.queueSize).toBe(0);
      });

      it('should not notify a newly added subscriber due to slot reuse during the same notification cycle', () => {
        const someAtom = atom(0, { sync: true });
        const notificationLog: string[] = [];

        someAtom.subscribe(() => {
          notificationLog.push('s1');
          unsub2();
          someAtom.subscribe(() => {
            notificationLog.push('s3');
          });
        });

        const unsub2 = someAtom.subscribe(() => {
          notificationLog.push('s2');
        });

        someAtom.value = 1;

        expect(notificationLog).toEqual(['s1']);
      });
    });
  });

  describe('computed dirty propagation', () => {
    it.each([
      ['without a subscriber', false],
      ['with a subscriber', true],
    ])('recomputes after consecutive writes %s', (_label, withSubscriber) => {
      const source = atom(0);
      const doubled = computed(() => source.value * 10);
      const unsubscribe = withSubscriber ? doubled.subscribe(() => {}) : undefined;

      expect(doubled.value).toBe(0);
      source.value = 1;
      expect(doubled.value).toBe(10);
      source.value = 2;
      expect(doubled.value).toBe(20);

      unsubscribe?.();
      doubled.dispose();
      source.dispose();
    });
    it('should preserve notifications and initial oldValue on re-entrant write from computed subscriber', async () => {
      const syncAtom = atom(1, { sync: true });
      const syncComputed = computed(() => syncAtom.value * 2);
      expect(syncComputed.value).toBe(2);

      const syncSpy = vi.fn();
      syncComputed.subscribe(() => {
        if (syncAtom.peek() === 2) syncAtom.value = 3;
      });
      syncAtom.subscribe(syncSpy);

      syncAtom.value = 2;
      expect(syncSpy).toHaveBeenCalledTimes(1);
      expect(syncSpy).toHaveBeenCalledWith(3, 1);

      syncAtom.value = 4;
      expect(syncSpy).toHaveBeenCalledTimes(2);
      expect(syncSpy).toHaveBeenCalledWith(4, 3);

      const asyncAtom = atom(1);
      const asyncComputed = computed(() => asyncAtom.value * 2);
      expect(asyncComputed.value).toBe(2);

      const asyncSpy = vi.fn();
      asyncComputed.subscribe(() => {
        if (asyncAtom.peek() === 2) asyncAtom.value = 3;
      });
      asyncAtom.subscribe(asyncSpy);

      asyncAtom.value = 2;
      await aeNextTick();
      expect(asyncSpy).toHaveBeenCalledTimes(1);
      expect(asyncSpy).toHaveBeenCalledWith(3, 1);
    });
  });

  describe('peek()', () => {
    it('returns current value synchronously without side-effects', () => {
      const someAtom = atom(7);
      expect(someAtom.peek()).toBe(7);
      someAtom.value = 8;
      expect(someAtom.peek()).toBe(8);
    });

    it('should return undefined on peek after disposal', () => {
      const someAtom = atom(42);
      someAtom.dispose();
      expect(someAtom.peek()).toBeUndefined();
    });
  });

  describe('version', () => {
    it('increments on change and stays unchanged on same-value assignment', () => {
      const someAtom = atom(0);
      const node = someAtom as unknown as ReactiveRecord;
      const initialVersion = node.version;

      someAtom.value = 1;
      expect(node.version).toBe(initialVersion + 1);

      const firstVersion = node.version;
      someAtom.value = 1;
      expect(node.version).toBe(firstVersion);
    });
  });

  describe('subscribe()', () => {
    it('rejects invalid subscribers and notifies valid function/object subscribers', async () => {
      const someAtom = atom(42);
      // @ts-expect-error
      expect(() => someAtom.subscribe('invalid')).toThrow(AtomError);
      // @ts-expect-error
      expect(() => someAtom.subscribe(null)).toThrow(AtomError);
      // @ts-expect-error
      expect(() => someAtom.subscribe({})).toThrow(AtomError);

      const fnCalls: number[] = [];
      const objCalls: number[] = [];
      const unsubFn = someAtom.subscribe((value) => fnCalls.push(value ?? 0));
      const unsubObj = someAtom.subscribe({ execute: () => objCalls.push(someAtom.peek()) });

      someAtom.value = 50;
      await aeNextTick();

      expect(fnCalls).toEqual([50]);
      expect(objCalls).toEqual([50]);
      unsubFn();
      unsubObj();
    });

    it('manages counts, duplicate warnings, and unsubscription idempotently across all slots and overflow', () => {
      const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const someAtom = atom(0);
      const firstCallback = vi.fn();
      const callbacks = [firstCallback, ...Array.from({ length: 5 }, () => vi.fn())];
      const unsubFirst = someAtom.subscribe(firstCallback);
      const unsubDup = someAtom.subscribe(firstCallback);

      expect(consoleWarn).toHaveBeenCalledTimes(1);
      expect(someAtom.subscriberCount()).toBe(1);

      // Calling the duplicate no-op handle must not remove the original subscription
      unsubDup();
      expect(someAtom.subscriberCount()).toBe(1);

      for (const cb of callbacks.slice(1)) {
        someAtom.subscribe(cb);
      }
      expect(someAtom.subscriberCount()).toBe(6);

      // Duplicate checks across inline slots and overflow
      for (const cb of callbacks) {
        someAtom.subscribe(cb);
      }
      expect(consoleWarn).toHaveBeenCalledTimes(7);

      unsubFirst();
      expect(someAtom.subscriberCount()).toBe(5);
      expect(() => unsubFirst()).not.toThrow();
    });

    it('should isolate subscriber errors and log across all slots and overflow', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const someAtom = atom(0);
      const good = vi.fn();

      for (let i = 0; i < 6; i++) {
        someAtom.subscribe(() => {
          throw new Error(`bad${i}`);
        });
      }
      someAtom.subscribe(good);

      someAtom.value = 1;
      await aeNextTick();

      expect(good).toHaveBeenCalledTimes(1);
      expect(consoleError).toHaveBeenCalledTimes(6);
    });
  });

  describe('dispose()', () => {
    it('enforces complete teardown lifecycle on disposal', async () => {
      const dataAtom = atom<{ data: string } | null>({ data: 'initial' });
      const spy = vi.fn();
      dataAtom.subscribe(spy);
      dataAtom.dispose();

      dataAtom.value = { data: 'leak' };
      await aeNextTick();

      expect(dataAtom.subscriberCount()).toBe(0);
      expect(spy).not.toHaveBeenCalled();
      expect(dataAtom.peek()).toBeUndefined();
      expect(dataAtom.value).toBeUndefined();

      const unsubscribeCallback = dataAtom.subscribe(() => {});
      expect(dataAtom.subscriberCount()).toBe(0);
      expect(() => unsubscribeCallback()).not.toThrow();
    });

    it('should not retain disposed atoms in computed/effect dependency buffers', async () => {
      const someAtom = atom(42);
      someAtom.dispose();

      let runs = 0;
      const computedInstance = computed(() => {
        runs++;
        return someAtom.value;
      });

      expect(computedInstance.value).toBeUndefined();
      expect(someAtom.subscriberCount()).toBe(0);

      someAtom.value = 99;
      await aeNextTick();
      expect(computedInstance.value).toBeUndefined();
      expect(runs).toBe(1);
    });

    it('should not schedule a sync atom after re-entrant disposal during computed notification', () => {
      const a = atom(1, { sync: true });
      const c = computed(() => a.value * 2);
      expect(c.value).toBe(2);
      const unsub = c.subscribe(() => a.dispose());

      const queueBefore = globalScheduler.queueSize;
      a.value = 2;

      expect(a.isDisposed).toBe(true);
      expect(globalScheduler.queueSize).toBe(queueBefore);
      unsub();
      c.dispose();
    });
  });
});

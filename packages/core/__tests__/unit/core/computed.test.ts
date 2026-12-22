/**
 * @fileoverview Computed Behavior Tests
 */

import { deferred, flushPromiseHandlers } from '@tests/utils/test-helpers';
import { describe, expect, it, vi } from 'vitest';
import { scheduler } from '@/core/scheduler';
import {
  AtomError,
  aeNextTick,
  atom,
  ComputedError,
  computed,
  effect,
  isComputed,
  mergeAtoms,
} from '@/index';
import type { ReactiveRecord } from '@/types';

describe('Computed', () => {
  describe('computed() constructor', () => {
    it('should initialize correctly and reject invalid arguments', () => {
      const computedInstance = computed(() => 1);
      expect(isComputed(computedInstance)).toBe(true);

      // @ts-expect-error Testing invalid computation function
      expect(() => computed(null)).toThrow(ComputedError);
    });
  });

  describe('value (getter)', () => {
    describe('lazy evaluation & caching', () => {
      it('should evaluate lazily and cache results', async () => {
        const source = atom(1);
        const computationCallback = vi.fn(() => source.value * 2);
        const computedInstance = computed(computationCallback);

        expect(computationCallback).not.toHaveBeenCalled();

        expect(computedInstance.value).toBe(2);
        expect(computationCallback).toHaveBeenCalledTimes(1);

        computedInstance.value;
        computedInstance.value;
        expect(computationCallback).toHaveBeenCalledTimes(1);

        source.value = 5;
        await aeNextTick();
        expect(computationCallback).toHaveBeenCalledTimes(1);
        expect(computedInstance.value).toBe(10);
        expect(computationCallback).toHaveBeenCalledTimes(2);
      });

      it('should invalidate cached values after repeated synchronous writes in default mode (single and chained)', () => {
        const source = atom(0);
        const first = computed(() => source.value + 1);
        const second = computed(() => first.value * 2);

        expect(first.value).toBe(1);
        expect(second.value).toBe(2);

        source.value = 5;
        expect(first.value).toBe(6);

        source.value = 42;
        expect(first.value).toBe(43);
        expect(second.value).toBe(86);
      });

      it('should respect equality checks to prune recomputations', async () => {
        const source = atom({ x: 1 });
        const computationCallback = vi.fn(() => ({ x: source.value.x }));
        const computedInstance = computed(computationCallback, {
          equal: (a, b) => a.x === b.x,
        });

        computedInstance.value;
        const spy = vi.fn();
        effect(() => {
          computedInstance.value;
          spy();
        });
        spy.mockClear();

        source.value = { x: 1 };
        await aeNextTick();

        expect(computedInstance.value).toEqual({ x: 1 });
        expect(computationCallback).toHaveBeenCalledTimes(2);
        expect(spy).not.toHaveBeenCalled();
      });

      it('should cache pure constant computed (zero dependencies) without repeated recomputation', () => {
        let callCount = 0;
        const computedInstance = computed(() => {
          callCount++;
          return 42;
        });

        expect(computedInstance.value).toBe(42);
        expect(callCount).toBe(1);

        expect(computedInstance.value).toBe(42);
        expect(callCount).toBe(1);
      });

      it('should not pass the previous value to the computation function', async () => {
        const source = atom(1);
        const computationCallback = vi.fn((...args: unknown[]) => {
          expect(args.length).toBe(0);
          return source.value * 2;
        });
        const computedInstance = computed(computationCallback);
        expect(computedInstance.value).toBe(2);
        source.value = 2;
        await aeNextTick();
        expect(computedInstance.value).toBe(4);
        expect(computationCallback).toHaveBeenCalledTimes(2);
      });
    });

    describe('state & caching lifecycle', () => {
      it('transitions sync computed from idle to resolved and caches until invalidated', () => {
        const someAtom = atom(0, { sync: true });
        let evaluations = 0;
        const computedInstance = computed(() => {
          evaluations++;
          return someAtom.value * 2;
        });

        expect(computedInstance.state).toBe('idle');
        expect(computedInstance.isValid).toBe(true);

        computedInstance.subscribe(() => {});

        expect(computedInstance.value).toBe(0);
        expect(computedInstance.state).toBe('resolved');
        expect(evaluations).toBe(1);

        // Cached read does not re-evaluate
        expect(computedInstance.value).toBe(0);
        expect(evaluations).toBe(1);

        someAtom.value = 1;
        expect(computedInstance.value).toBe(2);
        expect(evaluations).toBe(2);
      });
    });

    describe('dependency resolution', () => {
      it('tracks only accessed dependencies and prunes on branch switch', async () => {
        const toggle = atom(true);
        const firstAtom = atom('A');
        const secondAtom = atom('B');
        let runs = 0;
        const computedInstance = computed(() => {
          runs++;
          return toggle.value ? firstAtom.value : secondAtom.value;
        });

        expect(computedInstance.value).toBe('A');
        expect(runs).toBe(1);

        secondAtom.value = 'B2';
        await aeNextTick();
        computedInstance.invalidate();
        expect(computedInstance.value).toBe('A');
        expect(runs).toBe(2);

        toggle.value = false;
        computedInstance.invalidate();
        expect(computedInstance.value).toBe('B2');
        expect(runs).toBe(3);

        const runsAfterSwitch = runs;
        firstAtom.value = 'A2';
        await aeNextTick();
        expect(runs).toBe(runsAfterSwitch);
      });

      it('should defer default effects while allowing immediate computed reads', async () => {
        const source = atom(0);
        const derived = computed(() => source.value + 1);
        const observed: number[] = [];
        const runner = effect(() => {
          observed.push(derived.value);
        });
        observed.length = 0;

        source.value = 42;

        expect(observed).toEqual([]);
        expect(derived.value).toBe(43);

        await aeNextTick();
        expect(observed).toEqual([43]);
        runner.dispose();
      });

      it('handles diamond interleaved dependencies without dropping subscription or duplicate slots', async () => {
        const a = atom(1);
        const b = computed(() => a.value * 2);
        const c = computed(() => {
          const v1 = a.value;
          const v2 = b.value;
          const v3 = a.value;
          return v1 + v2 + v3;
        });

        const spy = vi.fn();
        c.subscribe(spy);

        expect(c.value).toBe(4); // 1 + 2 + 1
        expect(a.subscriberCount()).toBe(2); // b and c (no duplicate slot for c)
        expect(b.subscriberCount()).toBe(1);

        a.value = 5;
        await aeNextTick();
        expect(c.value).toBe(20); // 5 + 10 + 5
        expect(spy).toHaveBeenCalled();
      });

      it('handles large Fan In (1000 nodes) with accurate tracking and no duplicate slots', async () => {
        const sources = Array.from({ length: 1000 }, (_, i) => atom(i));
        const target = computed(() => sources.reduce((sum, s) => sum + s.value, 0));

        expect(target.value).toBe((999 * 1000) / 2);
        expect(sources.every((s) => s.subscriberCount() === 1)).toBe(true);

        const firstSource = sources[0];
        if (firstSource) {
          firstSource.value = 100;
        }
        await aeNextTick();
        expect(target.value).toBe((999 * 1000) / 2 + 100);
        expect(sources.every((s) => s.subscriberCount() === 1)).toBe(true);
      });
    });
  });

  describe('version', () => {
    it('should not bump version when value is equal after re-computation', async () => {
      const source = atom(1);
      const computationCallback = vi.fn(() => ({ value: Math.floor(source.value / 10) }));
      const computedInstance = computed(computationCallback, {
        equal: (a, b) => a.value === b.value,
      });

      const node = computedInstance as unknown as ReactiveRecord;
      computedInstance.value;
      const firstVersion = node.version;

      source.value = 2;
      await aeNextTick();
      computedInstance.value;
      const secondVersion = node.version;

      expect(computationCallback).toHaveBeenCalledTimes(2);
      expect(secondVersion).toBe(firstVersion);
    });

    it('bumps version only on resolution with changed value', () => {
      const source = atom(0);
      const computedInstance = computed(() => Math.floor(source.value / 10));
      const node = computedInstance as unknown as ReactiveRecord;
      computedInstance.value;
      const initialVersion = node.version;

      computedInstance.invalidate();
      expect(node.version).toBe(initialVersion);

      source.value = 5;
      computedInstance.value;
      expect(node.version).toBe(initialVersion);

      source.value = 99;
      computedInstance.invalidate();
      computedInstance.value;
      expect(node.version).toBeGreaterThan(initialVersion);
    });

    it('bumps version when recovering from an error to the previously cached value', () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const shouldFail = atom(false, { sync: true });
      const computedInstance = computed(
        () => {
          if (shouldFail.value) throw new Error('boom');
          return 7;
        },
        { defaultValue: -1 }
      );

      const node = computedInstance as unknown as ReactiveRecord;
      computedInstance.value;
      shouldFail.value = true;
      computedInstance.value;
      const rejectedVersion = node.version;

      shouldFail.value = false;
      expect(computedInstance.value).toBe(7);
      expect(node.version).toBeGreaterThan(rejectedVersion);
    });
  });

  describe('peek()', () => {
    it('should return stale cached value without recomputation', async () => {
      const source = atom(1);
      const computationCallback = vi.fn(() => source.value * 10);
      const computedInstance = computed(computationCallback);

      expect(computedInstance.value).toBe(10);
      expect(computationCallback).toHaveBeenCalledTimes(1);

      source.value = 5;
      await aeNextTick();

      expect(computedInstance.peek()).toBe(10);
      expect(computationCallback).toHaveBeenCalledTimes(1);

      expect(computedInstance.value).toBe(50);
      expect(computationCallback).toHaveBeenCalledTimes(2);
    });

    it('should preserve last known value from peek() after dispose without recomputing', () => {
      const source = atom(1);
      const computation = vi.fn(() => source.value * 42);
      const computedInstance = computed(computation);

      expect(computedInstance.value).toBe(42);
      computedInstance.dispose();
      source.value = 2;

      expect(computedInstance.peek()).toBe(42);
      expect(computation).toHaveBeenCalledTimes(1);
    });
  });

  describe('subscribe()', () => {
    it('rejects invalid subscriber arguments', () => {
      const computedInstance = computed(() => 1);
      // @ts-expect-error Testing invalid subscriber
      expect(() => computedInstance.subscribe(null)).toThrow(AtomError);
    });

    it('should clear internal references in unsubscribe returned closure to prevent memory leaks', () => {
      const source = atom(1);
      const computedInstance = computed(() => source.value * 2);
      const spy = vi.fn();
      const unsubscribeCallback = computedInstance.subscribe(spy);

      expect(computedInstance.subscriberCount()).toBe(1);
      unsubscribeCallback();
      expect(computedInstance.subscriberCount()).toBe(0);

      expect(() => unsubscribeCallback()).not.toThrow();
    });

    it('should not retain subscriptions or register targets after disposal', () => {
      const computedInstance = computed(() => 1);
      computedInstance.dispose();

      const unsubscribeCallback = computedInstance.subscribe(() => {});

      expect(computedInstance.subscriberCount()).toBe(0);
      expect(() => unsubscribeCallback()).not.toThrow();
    });

    it('should propagate notifications even when multiple dependencies change before read', async () => {
      const firstAtom = atom(1);
      const secondAtom = atom(10);
      const computedInstance = computed(() => firstAtom.value + secondAtom.value);

      const spy = vi.fn();
      computedInstance.subscribe(spy);
      computedInstance.value;
      spy.mockClear();

      firstAtom.value = 2;
      secondAtom.value = 20;
      await aeNextTick();

      expect(spy).toHaveBeenCalled();
      expect(computedInstance.value).toBe(22);
    });
  });

  describe('invalidate()', () => {
    it('should not allow invalidate() after dispose()', () => {
      const computedInstance = computed(() => 1);
      computedInstance.value;
      computedInstance.dispose();

      computedInstance.invalidate();

      expect(computedInstance.isDisposed).toBe(true);
      expect(() => computedInstance.value).toThrow(ComputedError);
    });
  });

  describe('hasError', () => {
    it('should prevent dependency leakage through meta-state access', () => {
      const dependency = atom(0);
      const child = computed(() => dependency.value);
      const parent = computed(() => child.hasError);

      const spy = vi.fn();
      const tracker = computed(() => parent.hasError);
      tracker.subscribe(spy);
      tracker.value;

      dependency.value = 1;
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('errors & error propagation', () => {
    it('should capture and expose computation errors', () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const computedInstance = computed(
        () => {
          throw new Error('computation_failed');
        },
        {
          onError: () => {
            throw new Error('handler_failed');
          },
        }
      );

      expect(() => computedInstance.value).toThrow(ComputedError);
      expect(computedInstance.hasError).toBe(true);
      expect(computedInstance.lastError?.message).toContain('computation_failed');
      expect(consoleError).toHaveBeenCalled();
    });

    it('should not track atom reads inside onError as computed dependencies', () => {
      const source = atom(0);
      const fallback = atom(10);
      let computeCount = 0;

      const derived = computed(
        () => {
          computeCount++;
          if (source.value === 0) {
            throw new Error('boom');
          }
          return source.value;
        },
        {
          onError: () => {
            fallback.value;
          },
        }
      );

      expect(() => derived.value).toThrow(ComputedError);
      expect(computeCount).toBe(1);

      fallback.value = 20;
      expect(() => derived.value).toThrow(ComputedError);
      expect(computeCount).toBe(1);

      derived.dispose();
    });

    it('should recover from RangeError (stack overflow) without leaving RECOMPUTING flag dirty', () => {
      let shouldOverflow = true;
      const target = computed(() => {
        if (shouldOverflow) {
          throw new RangeError('Maximum call stack size exceeded');
        }
        return 42;
      });

      expect(() => target.value).toThrow(RangeError);
      expect(() => target.value).toThrow(RangeError);
      expect(() => target.value).not.toThrow(/Circular dependency/);

      shouldOverflow = false;
      target.invalidate();
      expect(target.value).toBe(42);
    });

    it('should not subscribe to itself on self-referential circular read', () => {
      const self: ReturnType<typeof computed<number>> = computed(() => self.value);

      expect(() => self.value).toThrow(ComputedError);
      expect(self.subscriberCount()).toBe(0);
    });

    it('should skip tracking disposed or self-referenced computed metadata getters', () => {
      const disposed = computed(() => 1);
      disposed.dispose();

      const reader = computed(() => {
        void disposed.isRejected;
        void disposed.state;
        void disposed.hasError;
        void disposed.errors;
        void disposed.lastError;
        void disposed.isPending;
        void disposed.isResolved;
        return 'ok';
      });
      expect(reader.value).toBe('ok');
      expect(disposed.subscriberCount()).toBe(0);
      reader.dispose();

      const self: ReturnType<typeof computed<boolean>> = computed(() => self.hasError);
      expect(self.value).toBe(false);
      expect(self.subscriberCount()).toBe(0);
    });

    it('should recover from system error (ReferenceError) and maintain tracking context integrity', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const computed1 = computed(() => {
        throw new ReferenceError('Mock ReferenceError');
      });

      expect(() => computed1.value).toThrow(ReferenceError);

      const source = atom(0);
      const computed2 = computed(() => source.value * 2);
      expect(computed2.value).toBe(0);

      const spy = vi.fn();
      const subscribe = effect(() => {
        computed2.value;
        spy();
      });

      expect(spy).toHaveBeenCalledTimes(1);

      source.value = 1;
      await aeNextTick();
      expect(spy).toHaveBeenCalledTimes(2);

      subscribe.dispose();
    });

    it('should preserve dependencies when computed evaluation throws a system error (e.g., ReferenceError)', () => {
      const firstAtom = atom(1);
      const secondAtom = atom(2);

      let shouldThrow = false;
      const computedInstance = computed(() => {
        firstAtom.value;
        if (shouldThrow) {
          throw new ReferenceError('System-level error simulating bug');
        }
        secondAtom.value;
        return 10;
      });

      computedInstance.value;
      expect(firstAtom.subscriberCount()).toBe(1);
      expect(secondAtom.subscriberCount()).toBe(1);

      shouldThrow = true;
      firstAtom.value = 2;
      scheduler.flushSync();
      expect(() => computedInstance.value).toThrow(ReferenceError);

      // 3. Since a ReferenceError was thrown, commitDeps was bypassed.
      // Therefore, the dependency to `secondAtom` should be preserved on the error path.
      expect(secondAtom.subscriberCount()).toBe(1);
    });

    it('should preserve computed dependency flags when tracking aborts with a system error', () => {
      const source = atom(1);
      let childShouldFail = false;
      let parentShouldFail = false;

      const child = computed(() => {
        if (childShouldFail) throw new Error('child_failure');
        return source.value;
      });
      const parent = computed(() => {
        if (parentShouldFail) throw new ReferenceError('parent_failure');
        return child.value;
      });

      expect(parent.value).toBe(1);

      childShouldFail = true;
      child.invalidate();
      expect(() => child.value).toThrow('child_failure');

      parentShouldFail = true;
      parent.invalidate();
      expect(() => parent.value).toThrow(ReferenceError);
      expect(parent.errors.some((error) => error.message.includes('child_failure'))).toBe(true);
    });

    it('should surface error state when lazy:false computation throws', () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const computedInstance = computed(
        () => {
          throw new Error('eager_failure');
        },
        { lazy: false }
      );

      expect(computedInstance.hasError).toBe(true);
      expect(computedInstance.lastError).not.toBeNull();
      expect(computedInstance.lastError?.message).toContain('eager_failure');
    });

    it('should clear error state when computation recovers from error', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      let shouldFail = true;
      const source = atom(0);
      const computedInstance = computed(() => {
        const value = source.value;
        if (shouldFail) throw new Error('transient_error');
        return value;
      });

      expect(() => computedInstance.value).toThrow();
      expect(computedInstance.hasError).toBe(true);

      shouldFail = false;
      computedInstance.invalidate();

      const value = computedInstance.value;
      expect(value).toBe(0);
      expect(computedInstance.hasError).toBe(false);
      expect(computedInstance.lastError).toBeNull();
      expect(computedInstance.isRejected).toBe(false);

      shouldFail = true;
      computedInstance.invalidate();
      expect(() => computedInstance.value).toThrow();
      expect(computedInstance.isRejected).toBe(true);
      expect(computedInstance.lastError).not.toBeNull();

      computedInstance.dispose();
      expect(computedInstance.isRejected).toBe(false);
      expect(computedInstance.lastError).toBeNull();
    });

    it('should aggregate errors from upstream computed dependencies', () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const failing = computed(() => {
        throw new Error('upstream_error');
      });
      const downstream = computed(() => {
        try {
          return failing.value;
        } catch {
          return 'fallback';
        }
      });

      downstream.value;

      const errs = downstream.errors;
      expect(errs.length).toBeGreaterThan(0);
      expect(errs.some((e) => e.message.includes('upstream_error'))).toBe(true);
    });

    it('tracks upstream errors only while the failing computed is a dependency', () => {
      const useUpstream = atom(false);
      const upstream = computed(
        () => {
          throw new Error('upstream failure');
        },
        { defaultValue: 1, onError: () => {} }
      );
      const downstream = computed(() => (useUpstream.value ? upstream.value : 0));

      expect(downstream.value).toBe(0);
      expect(downstream.hasError).toBe(false);

      useUpstream.value = true;
      expect(downstream.value).toBe(1);
      expect(downstream.hasError).toBe(true);
      expect(downstream.errors).toEqual([upstream.lastError]);

      useUpstream.value = false;
      expect(downstream.value).toBe(0);
      expect(downstream.hasError).toBe(false);
      expect(downstream.errors).toHaveLength(0);
    });

    it('swallows upstream computation error via defaultValue without throwing and recovers', () => {
      const trigger = atom(0);
      const upstream = computed(() => {
        if (trigger.value > 0) {
          throw new Error('upstream failure');
        }
        return 10;
      });

      const downstream = computed(() => upstream.value + 1, { defaultValue: -1 });

      expect(downstream.value).toBe(11);
      expect(downstream.hasError).toBe(false);

      trigger.value = 1;
      expect(downstream.value).toBe(-1);
      expect(downstream.hasError).toBe(true);

      trigger.value = 0;
      expect(downstream.value).toBe(11);
      expect(downstream.hasError).toBe(false);
    });
  });

  describe('asynchronous flows', () => {
    it('manages pending state, default value, and single-microtask resolution', async () => {
      const request = deferred<string>();
      const computedInstance = computed(() => request.promise, { defaultValue: 'loading' });

      expect(computedInstance.value).toBe('loading');
      expect(computedInstance.state).toBe('pending');
      expect(computedInstance.isPending).toBe(true);

      request.resolve('resolved');
      await Promise.resolve();

      expect(computedInstance.state).toBe('resolved');
      expect(computedInstance.isResolved).toBe(true);
      expect(computedInstance.value).toBe('resolved');
    });

    it('should throw if accessed during pending state without default value', () => {
      const request = deferred<number>();
      const pendingComputed = computed(() => request.promise);
      expect(() => pendingComputed.value).toThrow(ComputedError);
    });

    it('should safely dispose while async computation is pending', async () => {
      const request = deferred<string>();
      const computedInstance = computed(() => request.promise, { defaultValue: 'loading' });

      expect(computedInstance.value).toBe('loading');
      expect(computedInstance.isPending).toBe(true);

      computedInstance.dispose();
      request.resolve('done');
      await flushPromiseHandlers();

      expect(computedInstance.isDisposed).toBe(true);
      expect(computedInstance.isResolved).toBe(false);
    });

    it('should call onError and set REJECTED state on async rejection', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const onErrorSpy = vi.fn();
      const request = deferred<string>();
      const computedInstance = computed(() => request.promise, {
        defaultValue: 'loading',
        onError: onErrorSpy,
      });

      const node = computedInstance as unknown as ReactiveRecord;
      expect(computedInstance.value).toBe('loading');
      const initialVersion = node.version;

      request.reject(new Error('async_failure'));
      await flushPromiseHandlers();

      expect(computedInstance.isRejected).toBe(true);
      expect(node.hasError).toBe(true);
      expect(node.version).toBeGreaterThan(initialVersion);
      expect(onErrorSpy).toHaveBeenCalled();
    });

    it('should ignore stale async rejection when dirty or dependencies changed', async () => {
      const source = atom(1);
      const firstRequest = deferred<number>();
      const secondRequest = deferred<number>();
      const c = computed(async () => {
        const val = source.value;
        if (val === 1) {
          return firstRequest.promise;
        }
        return secondRequest.promise;
      });

      // Trigger first computation (pending)
      expect(() => c.value).toThrow(ComputedError);
      expect(c.state).toBe('pending');

      // Now source changes before rejection arrives
      source.value = 2;

      // Late rejection from cycle 1
      firstRequest.reject(new Error('Stale failure'));
      await aeNextTick();
      expect(c.hasError).toBe(false);

      // Trigger computation for source=2
      expect(() => c.value).toThrow(ComputedError);
      expect(c.state).toBe('pending');

      secondRequest.resolve(20);
      await flushPromiseHandlers();
      expect(c.value).toBe(20);
      expect(c.state).toBe('resolved');
    });

    it('should recompute after invalidate() called while PENDING', async () => {
      const requests: Array<ReturnType<typeof deferred<number>>> = [];
      let count = 0;
      const c = computed(async () => {
        count++;
        const req = deferred<number>();
        requests.push(req);
        return req.promise;
      });

      // Start pending computation
      expect(() => c.value).toThrow(ComputedError);
      expect(c.state).toBe('pending');
      expect(count).toBe(1);

      // Invalidate while pending
      c.invalidate();

      // Resolve the original promise
      requests[0]?.resolve(42);
      await aeNextTick();

      // Invalidation marked it dirty; reading value triggers recompute (starts pending run 2)
      expect(() => c.value).toThrow(ComputedError);
      expect(count).toBe(2);
    });
  });

  describe('dispose()', () => {
    it('should not reattach dependencies when disposed during computation', () => {
      const source = atom(1);
      let computedInstance: ReturnType<typeof computed<number>>;

      computedInstance = computed(() => {
        computedInstance.dispose();
        return source.value;
      });

      expect(computedInstance.value).toBe(1);
      expect(source.subscriberCount()).toBe(0);
    });

    it('should preserve early cutoff on first lazy read inside an effect and skip tracking when disposed', async () => {
      const source = atom(1);
      const isPositive = computed(() => source.value > 0);
      let runs = 0;

      const fx = effect(() => {
        runs++;
        void isPositive.value;
      });
      expect(runs).toBe(1);

      source.value = 2;
      await aeNextTick();
      expect(runs).toBe(1);
      fx.dispose();

      const disposedComputed = computed(() => {
        throw new Error('boom');
      });
      disposedComputed.dispose();
      const reader = computed(() => {
        try {
          return disposedComputed.value;
        } catch {
          return 'fallback';
        }
      });
      expect(reader.value).toBe('fallback');
      expect(disposedComputed.subscriberCount()).toBe(0);
      reader.dispose();
    });

    it('should maintain chain reactivity and cleanup on dispose', async () => {
      const someAtom = atom(1);
      const computedB = computed(() => someAtom.value + 1);
      const computedC = computed(() => computedB.value * 2);

      expect(computedC.value).toBe(4);

      const spy = vi.fn();
      const unsubscribeCallback = computedC.subscribe(spy);
      expect(computedC.subscriberCount()).toBe(1);

      someAtom.value = 5;
      await aeNextTick();
      expect(spy).toHaveBeenCalled();
      expect(computedC.value).toBe(12);

      computedC.dispose();
      expect(() => computedC.value).toThrow(ComputedError);
      expect(computedC.subscriberCount()).toBe(0);
      unsubscribeCallback();
    });
  });

  describe('mergeAtoms()', () => {
    it('should merge multiple atoms into an intersected object', () => {
      const firstAtom = atom({ id: 1, name: 'Atom A' });
      const secondAtom = atom({ version: '1.0.0', tags: ['core'] });
      const merged = mergeAtoms(firstAtom, secondAtom);

      expect(merged.value).toEqual({
        id: 1,
        name: 'Atom A',
        version: '1.0.0',
        tags: ['core'],
      });
    });

    it('should respect merge priority (last atom wins on key collision)', () => {
      const firstAtom = atom({ x: 1, y: 1 });
      const secondAtom = atom({ y: 2, z: 3 });
      const merged = mergeAtoms(firstAtom, secondAtom);

      expect(merged.value).toEqual({ x: 1, y: 2, z: 3 });
    });

    it('should reactively update when any source atom changes', async () => {
      const firstAtom = atom({ x: 1 });
      const secondAtom = atom({ y: 1 });
      const merged = mergeAtoms(firstAtom, secondAtom);

      const spy = vi.fn();
      effect(() => {
        spy(merged.value);
      });
      spy.mockClear();

      firstAtom.value = { x: 10 };
      await aeNextTick();
      expect(spy).toHaveBeenCalledWith({ x: 10, y: 1 });

      secondAtom.value = { y: 20 };
      await aeNextTick();
      expect(spy).toHaveBeenCalledWith({ x: 10, y: 20 });
    });

    it('should support mixed source types (Atoms and Computed)', async () => {
      const base = atom(100);
      const computedA = computed(() => ({ value: base.value }));
      const atomB = atom({ active: true });
      const merged = mergeAtoms(computedA, atomB);

      expect(merged.value).toEqual({ value: 100, active: true });

      base.value = 200;
      await aeNextTick();
      expect(merged.value).toEqual({ value: 200, active: true });
    });

    it('mergeAtoms should handle or reject atoms with primitive values', () => {
      const firstAtom = atom(42);
      const secondAtom = atom('hello');
      const merged = mergeAtoms(firstAtom, secondAtom);

      expect(merged.value).toEqual({ '0': 42, '1': 'hello' });
    });
  });
});

/**
 * @fileoverview Effect Behavior Tests
 */

import { deferred, flushPromiseHandlers } from '@tests/utils/test-helpers';
import { describe, expect, it, vi } from 'vitest';
import {
  aeNextTick,
  atom,
  batch,
  computed,
  EffectError,
  effect,
  globalScheduler,
  SCHEDULER_CONFIG,
} from '@/index';

describe('Effect', () => {
  describe('effect() constructor & lifecycle', () => {
    it('rejects invalid constructor inputs', () => {
      // @ts-expect-error Testing invalid constructor input
      expect(() => effect(null)).toThrow(EffectError);
      // @ts-expect-error Testing invalid constructor input
      expect(() => effect('invalid')).toThrow(EffectError);
    });

    it('maintains correct initial state', async () => {
      const effectInstance = effect(() => {});
      expect(effectInstance.isDisposed).toBe(false);

      await aeNextTick();
      expect(effectInstance.isExecuting).toBe(false);
      expect(effectInstance.executionCount).toBe(1);

      effectInstance.dispose();
    });

    it('isExecuting flags active execution periods', async () => {
      const someAtom = atom(0);
      let capturedExecuting = false;
      let effectReference: ReturnType<typeof effect> | null = null;

      const effectInstance = effect(() => {
        someAtom.value;
        if (effectReference) capturedExecuting = effectReference.isExecuting;
      });
      effectReference = effectInstance;

      await aeNextTick();
      someAtom.value = 1;
      await aeNextTick();

      expect(capturedExecuting).toBe(true);
      expect(effectInstance.isExecuting).toBe(false);

      effectInstance.dispose();
    });
  });

  describe('reactivity & dependency tracking', () => {
    it('tracks deep dependencies (atoms/computeds) and re-executes on actual changes', async () => {
      const source = atom(0);
      const untracked = atom(0);
      const doubled = computed(() => source.value * 2);

      const log: number[] = [];
      const effectInstance = effect(() => {
        log.push(doubled.value);
      });

      await aeNextTick();
      expect(log).toEqual([0]);
      expect(effectInstance.executionCount).toBe(1);

      untracked.value = 99;
      await aeNextTick();
      expect(log).toEqual([0]);

      source.value = 0;
      await aeNextTick();
      expect(effectInstance.executionCount).toBe(1);

      source.value = 5;
      await aeNextTick();
      expect(log).toEqual([0, 10]);
      expect(effectInstance.executionCount).toBe(2);

      effectInstance.dispose();
    });

    it('handles errors when checking if computed dependencies are dirty', async () => {
      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const someAtom = atom(0);
      let throwInComputed = false;
      const computedInstance = computed(() => {
        if (throwInComputed) throw new Error('computed throw');
        return someAtom.value;
      });

      let runs = 0;
      const effectInstance = effect(() => {
        computedInstance.value;
        runs++;
      });
      await aeNextTick();

      throwInComputed = true;
      someAtom.value = 1;
      await aeNextTick();

      expect(consoleWarnSpy).toHaveBeenCalled();
      expect(runs).toBe(1);
      effectInstance.dispose();
    });

    it.each([
      ['before accessing any dependency', 'before'],
      ['mid-tracking before remaining dependencies', 'mid'],
    ] as const)(
      'preserves existing dependency subscriptions when throwing %s',
      async (_label, throwAt) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const firstAtom = atom(0);
        const secondAtom = atom(0);
        let shouldThrow = false;
        let runs = 0;

        const effectInstance = effect(
          () => {
            if (throwAt === 'before' && shouldThrow) throw new Error('boom before deps');
            firstAtom.value;
            if (throwAt === 'mid' && shouldThrow) throw new Error('boom mid-tracking');
            secondAtom.value;
            runs++;
          },
          { onError: () => {} }
        );

        await aeNextTick();
        expect(runs).toBe(1);
        expect(firstAtom.subscriberCount()).toBe(1);
        expect(secondAtom.subscriberCount()).toBe(1);

        shouldThrow = true;
        firstAtom.value = 1;
        await aeNextTick();

        expect(firstAtom.subscriberCount()).toBe(1);
        expect(secondAtom.subscriberCount()).toBe(1);

        shouldThrow = false;
        secondAtom.value = 99;
        await aeNextTick();

        expect(runs).toBe(2);
        effectInstance.dispose();
      }
    );

    it('should handle cases where the dependency buffer is disposed mid-execution gracefully', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const someAtom = atom(0);
      let effectB: ReturnType<typeof effect> | null = null;

      const effectA = effect(
        () => {
          someAtom.value;
          if (effectB && !effectB.isDisposed) effectB.dispose();
        },
        { sync: true }
      );

      effectB = effect(
        () => {
          someAtom.value;
        },
        { sync: true }
      );

      expect(() => {
        someAtom.value = 1;
      }).not.toThrow();

      await aeNextTick();
      expect(effectB.isDisposed).toBe(true);

      effectA.dispose();
    });

    it('should ignore re-entrant execute() calls while already executing', () => {
      const someAtom = atom(0, { sync: true });
      let effectInstance: { execute: () => void } | undefined;
      let executions = 0;
      effectInstance = effect(
        () => {
          executions++;
          someAtom.value;
          if (executions === 2) {
            expect(() => effectInstance?.execute()).not.toThrow();
          }
        },
        { sync: true }
      ) as unknown as { execute: () => void };

      someAtom.value = 1;
      expect(executions).toBe(2);
    });

    it('subscribes once and re-runs once when the same atom is read repeatedly', async () => {
      const source = atom(1);
      let runs = 0;
      const fx = effect(() => {
        runs++;
        return void (source.value + source.value);
      });

      expect(source.subscriberCount()).toBe(1);

      source.value = 2;
      await aeNextTick();

      expect(runs).toBe(2);
      expect(source.subscriberCount()).toBe(1);
      fx.dispose();
    });

    it.each([
      {
        label: 'atom',
        createDep: () => {
          const dep = atom('l');
          return {
            dep,
            mutateUnused: () => {
              dep.value = 'l2';
            },
          };
        },
      },
      {
        label: 'computed',
        createDep: () => {
          const source = atom(1);
          const dep = computed(() => source.value * 2);
          return {
            dep,
            mutateUnused: () => {
              source.value = 5;
            },
          };
        },
      },
    ])('drops $label dependency that a later run no longer reads', async ({ createDep }) => {
      const useDep = atom(true);
      const fallback = atom('r');
      const { dep, mutateUnused } = createDep();
      let runs = 0;

      const fx = effect(() => {
        runs++;
        return void (useDep.value ? dep.value : fallback.value);
      });

      expect(dep.subscriberCount()).toBe(1);
      expect(fallback.subscriberCount()).toBe(0);

      useDep.value = false;
      await aeNextTick();
      expect(runs).toBe(2);
      expect(dep.subscriberCount()).toBe(0);
      expect(fallback.subscriberCount()).toBe(1);

      mutateUnused();
      await aeNextTick();
      expect(runs).toBe(2);

      fallback.value = 'r2';
      await aeNextTick();
      expect(runs).toBe(3);

      useDep.value = true;
      await aeNextTick();
      expect(runs).toBe(4);
      expect(dep.subscriberCount()).toBe(1);
      fx.dispose();
    });
  });

  describe('run()', () => {
    it('forces an immediate synchronous re-execution', async () => {
      let count = 0;
      const effectInstance = effect(() => {
        count++;
      });
      await aeNextTick();

      effectInstance.run();
      expect(count).toBe(2);

      effectInstance.dispose();
      expect(() => effectInstance.run()).toThrow(EffectError);
    });
  });

  describe('dispose() & cleanups', () => {
    it('orchestrates cleanup properly on re-runs and final disposal idempotently', () => {
      const source = atom(0, { sync: true });
      const order: string[] = [];

      const effectInstance = effect(
        () => {
          source.value;
          order.push('run');
          return () => order.push('cleanup');
        },
        { sync: true }
      );

      source.value = 1;
      effectInstance.dispose();

      expect(order).toEqual(['run', 'cleanup', 'run', 'cleanup']);
      expect(effectInstance.isDisposed).toBe(true);
    });

    it('runs cleanup returned after self-disposal and does not track later reads', () => {
      const source = atom(0);
      const cleanup = vi.fn();
      let disposeOnRun = false;
      const effectInstance = effect(() => {
        source.value;

        if (!disposeOnRun) return;
        effectInstance.dispose();
        source.value;
        return cleanup;
      });

      disposeOnRun = true;
      effectInstance.run();

      expect(effectInstance.isDisposed).toBe(true);
      expect(source.subscriberCount()).toBe(0);
      expect(cleanup).toHaveBeenCalledTimes(1);

      source.value = 1;
      effectInstance.dispose();
      expect(cleanup).toHaveBeenCalledTimes(1);
    });

    it('runs a cleanup exactly once when the next run returns no cleanup', () => {
      const source = atom(0, { sync: true });
      const cleanup = vi.fn();
      const effectInstance = effect(
        () => {
          if (source.value === 0) return cleanup;
          return undefined;
        },
        { sync: true }
      );

      source.value = 1;
      expect(cleanup).toHaveBeenCalledTimes(1);

      effectInstance.dispose();
      expect(cleanup).toHaveBeenCalledTimes(1);
    });

    it('gracefully handles missing or invalid cleanup returns', async () => {
      // @ts-expect-error Testing invalid cleanup return
      const effectInstance = effect(() => 'invalid');
      await aeNextTick();
      expect(() => effectInstance.dispose()).not.toThrow();
    });

    it('severs reactivity after disposal', async () => {
      const source = atom(0);
      let runs = 0;
      const effectInstance = effect(() => {
        source.value;
        runs++;
      });
      await aeNextTick();

      effectInstance.dispose();
      source.value = 1;
      await aeNextTick();
      expect(runs).toBe(1);
    });

    it('releases onError callback reference upon disposal', () => {
      const onError = vi.fn();
      const effectInstance = effect(() => {}, { onError });
      effectInstance.dispose();

      expect(
        (effectInstance as unknown as { _onErrorCallback: unknown })._onErrorCallback
      ).toBeNull();
    });
  });

  describe('errors & safeguards', () => {
    it('localizes execution errors & triggers onError without crashing flows', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const onError = vi.fn(() => {
        throw new Error('onError fail');
      });

      const someAtom = atom(0);
      const effectInstance = effect(
        () => {
          someAtom.value;
          throw new Error('Exec Fail');
        },
        { onError }
      );

      await aeNextTick();

      expect(consoleSpy).toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(expect.any(EffectError));
      expect(() => effectInstance.dispose()).not.toThrow();
      expect(effectInstance.isDisposed).toBe(true);
    });

    it('handles errors in synchronous cleanups and maintains reactivity', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const someAtom = atom(0);
      let runCount = 0;

      const effectInstance = effect(() => {
        someAtom.value;
        runCount++;
        return () => {
          throw new Error('sync cleanup error');
        };
      });
      await aeNextTick();
      expect(runCount).toBe(1);

      someAtom.value = 1;
      await aeNextTick();

      expect(consoleSpy).toHaveBeenCalledWith(expect.any(EffectError));
      expect(runCount).toBe(2);

      someAtom.value = 2;
      await aeNextTick();
      expect(runCount).toBe(3);

      effectInstance.dispose();
    });

    it('should remain reactive on subsequent runs after recovering from an error', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const someAtom = atom(0);
      let shouldThrow = false;
      let runs = 0;

      const effectInstance = effect(
        () => {
          if (shouldThrow) throw new Error('boom');
          someAtom.value;
          runs++;
        },
        { onError: () => {} }
      );

      await aeNextTick();
      expect(runs).toBe(1);

      shouldThrow = true;
      someAtom.value = 1;
      await aeNextTick();

      shouldThrow = false;
      effectInstance.run();
      expect(runs).toBe(2);

      someAtom.value = 2;
      await aeNextTick();

      expect(runs).toBe(3);
      effectInstance.dispose();
    });
  });

  describe('edge cases', () => {
    it('handles dependency slot overflows (index >= 4)', async () => {
      const atoms = Array.from({ length: 6 }, (_, i) => atom(i));
      const effectInstance = effect(() => {
        for (const someAtom of atoms) {
          someAtom.value;
        }
      });
      await aeNextTick();
      expect(effectInstance.executionCount).toBe(1);

      const a5 = atoms[5];
      if (!a5) throw new Error('Setup failed');
      a5.value = 100;
      await aeNextTick();
      expect(effectInstance.executionCount).toBe(2);
      effectInstance.dispose();
    });

    it('handles errors when a dependency subscription fails', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const onError = vi.fn();
      const badDep = atom(0);
      vi.spyOn(badDep, 'subscribe').mockImplementation(() => {
        throw new Error('subscribe fail');
      });

      const effectInstance = effect(
        () => {
          badDep.value;
        },
        { onError }
      );

      await aeNextTick();
      expect(consoleError).toHaveBeenCalled();
      expect(onError).toHaveBeenCalled();
      effectInstance.dispose();
    });

    it('runs execute() when dependencies drop to zero via branch switching', async () => {
      let trackDep = true;
      const dep = atom(1);
      const effectInstance = effect(() => {
        if (trackDep) {
          dep.value;
        }
      });
      await aeNextTick();
      expect(dep.subscriberCount()).toBe(1);

      trackDep = false;
      effectInstance.run();
      expect(dep.subscriberCount()).toBe(0);

      const countBefore = effectInstance.executionCount;
      (effectInstance as unknown as { execute: () => void }).execute();
      expect(effectInstance.executionCount).toBe(countBefore + 1);
      effectInstance.dispose();
    });

    it('should not log errors twice when infinite loop is detected', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

      const someAtom = atom(0);
      const effectInstance = effect(() => {
        someAtom.value;
        someAtom.value = someAtom.value + 1;
      });

      await aeNextTick();

      expect(consoleError).toHaveBeenCalledTimes(1);
      effectInstance.dispose();
    });

    it('does not track atom reads inside onError as effect dependencies', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const source = atom(0);
      const fallback = atom(10);
      let runCount = 0;

      const effectInstance = effect(
        () => {
          runCount++;
          if (source.value === 0) {
            throw new Error('boom');
          }
        },
        {
          onError: () => {
            fallback.value;
          },
        }
      );

      await aeNextTick();
      expect(runCount).toBe(1);

      fallback.value = 20;
      await aeNextTick();
      expect(runCount).toBe(1);

      effectInstance.dispose();
    });
  });

  describe('async lifecycle patterns', () => {
    it('executes async cleanups and ignores stale cleanups when superseded', async () => {
      const source = atom(0);
      const staleCleanup = vi.fn();
      const freshCleanup = vi.fn();
      const staleGate = deferred<void>();
      const freshGate = deferred<void>();

      const effectInstance = effect(async () => {
        const value = source.value;
        if (value === 0) {
          await staleGate.promise;
          return staleCleanup;
        }
        await freshGate.promise;
        return freshCleanup;
      });

      source.value = 1;
      await aeNextTick();

      staleGate.resolve();
      freshGate.resolve();
      await flushPromiseHandlers();
      effectInstance.dispose();

      expect(staleCleanup).toHaveBeenCalled();
      expect(freshCleanup).toHaveBeenCalled();
    });

    it('keeps synchronous cleanup when an older async run resolves', async () => {
      const source = atom(0, { sync: true });
      const staleCleanup = vi.fn();
      const freshCleanup = vi.fn();
      const staleRequest = deferred<() => void>();

      const effectInstance = effect(
        () => {
          if (source.value === 0) {
            return staleRequest.promise;
          }
          return freshCleanup;
        },
        { sync: true }
      );

      source.value = 1;
      staleRequest.resolve(staleCleanup);
      await Promise.resolve();

      effectInstance.dispose();
      expect(staleCleanup).toHaveBeenCalledTimes(1);
      expect(freshCleanup).toHaveBeenCalledTimes(1);
    });

    it('ensures async consistency by resolving results in the first microtask cycle', async () => {
      const request = deferred<() => void>();
      const cleanup = vi.fn();
      const effectInstance = effect(() => request.promise);

      request.resolve(cleanup);
      await Promise.resolve();

      effectInstance.dispose();
      expect(cleanup).toHaveBeenCalledTimes(1);
    });

    it('should ignore async promise rejections after effect disposal', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const request = deferred<void>();

      const effectInstance = effect(() => request.promise);

      effectInstance.dispose();
      request.reject(new Error('disposed rejection'));
      await Promise.resolve();

      expect(consoleSpy).not.toHaveBeenCalled();
    });

    it('should ignore async promise rejections after effect re-execution (stale session)', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const someAtom = atom(0);

      const firstRequest = deferred<undefined>();
      const secondRequest = deferred<undefined>();
      let runIdx = 0;

      const effectInstance = effect(() => {
        someAtom.value;
        runIdx++;
        return runIdx === 1 ? firstRequest.promise : secondRequest.promise;
      });

      someAtom.value = 1;
      await aeNextTick();

      firstRequest.reject(new Error('stale rejection'));
      await flushPromiseHandlers();

      expect(consoleSpy).not.toHaveBeenCalled();

      secondRequest.resolve(undefined);
      await flushPromiseHandlers();
      effectInstance.dispose();
    });

    it('safely handles errors from async execution', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const request = deferred<void>();
      effect(() => request.promise);
      request.reject(new Error('async reject'));

      await flushPromiseHandlers();
      expect(consoleSpy).toHaveBeenCalledTimes(1);
      expect(consoleSpy).toHaveBeenCalledWith(expect.any(EffectError));
    });

    it('safely handles errors from async cleanups', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const request = deferred<() => void>();
      const effectInstance = effect(() => request.promise);
      effectInstance.dispose();
      request.resolve(() => {
        throw new Error('cleanup error');
      });

      await flushPromiseHandlers();
      expect(consoleSpy).toHaveBeenCalledTimes(1);
      expect(consoleSpy).toHaveBeenCalledWith(expect.any(EffectError));
    });
  });

  describe('frequency constraints & budgets', () => {
    it('auto-disposes to prevent infinite loops and throws on run() after budget is exceeded', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const someAtom = atom(0);

      const effectInstance = effect(
        () => {
          if (someAtom.value > 0) someAtom.value++;
        },
        { sync: true, maxExecutionsPerFlush: 3 }
      );

      someAtom.value = 1;
      await aeNextTick();

      expect(effectInstance.isDisposed).toBe(true);
      expect(consoleSpy).toHaveBeenCalledTimes(1);
      expect(consoleSpy).toHaveBeenCalledWith(expect.any(EffectError));
      expect(() => effectInstance.run()).toThrow(EffectError);
    });

    it('detects per-effect infinite loop, disposes looping effect, and preserves unrelated effects', () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const loopAtom = atom(0);
      const cleanAtom = atom(0);
      let executions = 0;

      const looper = effect(() => {
        executions++;
        const value = loopAtom.value;
        if (value < 200) loopAtom.value = value + 1;
      });
      const clean = effect(() => {
        cleanAtom.value;
      });

      batch(() => {
        loopAtom.value = 1;
      });

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringMatching(/Infinite loop detected \(per-effect\)/),
        })
      );
      expect(executions).toBeGreaterThan(SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_EFFECT);
      expect(executions).toBeLessThan(200);
      expect(looper.isDisposed).toBe(true);
      expect(clean.isDisposed).toBe(false);

      clean.dispose();
    });

    it('respects custom maxExecutionsPerFlush and completes normally within limit', () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const CUSTOM_LIMIT = 10;
      const count = atom(0);
      let customExecutions = 0;

      batch(() => {
        effect(
          () => {
            customExecutions++;
            const value = count.value;
            if (value < 200) count.value = value + 1;
          },
          { maxExecutionsPerFlush: CUSTOM_LIMIT }
        );
        count.value = 1;
      });

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringMatching(/Infinite loop detected \(per-effect\)/),
        })
      );
      expect(customExecutions).toBeGreaterThan(CUSTOM_LIMIT);
      expect(customExecutions).toBeLessThan(SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_EFFECT);

      consoleSpy.mockClear();

      const SAFE_LIMIT = SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_EFFECT - 5;
      const safeCount = atom(0);
      let safeExecutions = 0;

      batch(() => {
        effect(() => {
          safeExecutions++;
          const value = safeCount.value;
          if (value < SAFE_LIMIT) safeCount.value = value + 1;
        });
        safeCount.value = 1;
      });

      expect(safeExecutions).toBeGreaterThanOrEqual(SAFE_LIMIT);
      expect(consoleSpy).not.toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringMatching(/Infinite loop detected/),
        })
      );
    });

    it('resets per-effect counter between flushes so accumulated count does not false-trigger', () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const HALF = Math.floor(SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_EFFECT / 2);
      const count = atom(0);

      const effectInstance = effect(
        () => {
          count.value;
        },
        { maxExecutionsPerFlush: 1 }
      );

      batch(() => {
        for (let i = 0; i < HALF; i++) count.value = i;
      });
      batch(() => {
        for (let i = 0; i < HALF; i++) count.value = i + 100;
      });

      expect(effectInstance.isDisposed).toBe(false);
      expect(effectInstance.executionCount).toBe(3);
      expect(consoleSpy).not.toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringMatching(/Infinite loop detected/),
        })
      );

      effectInstance.dispose();
    });

    it('coalesces scheduled effects despite unrelated effect creation', async () => {
      const source = atom(0, { sync: true });
      let runCount = 0;

      const effectInstance = effect(() => {
        runCount++;
        source.value;
      });

      source.value = 1;
      const unrelatedEffect = effect(() => {});
      source.value = 2;
      await flushPromiseHandlers();

      expect(runCount).toBe(2);
      effectInstance.dispose();
      unrelatedEffect.dispose();
    });

    it('does not warn when a scheduled sync effect runs inside a flush', async () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const source = atom(0);
      const effectInstance = effect(
        () => {
          source.value;
        },
        { sync: true }
      );

      source.value = 1;
      await Promise.resolve();

      expect(consoleSpy).not.toHaveBeenCalledWith('startFlush() called during flush - ignored');
      effectInstance.dispose();
    });

    it('resets the per-flush budget between independent synchronous updates', () => {
      const someAtom = atom(0, { sync: true });

      const effectInstance = effect(
        () => {
          someAtom.value;
        },
        { sync: true, maxExecutionsPerFlush: 3 }
      );

      someAtom.value = 1;
      someAtom.value = 2;
      someAtom.value = 3;

      expect(effectInstance.isDisposed).toBe(false);
      expect(effectInstance.executionCount).toBe(4);
    });

    it('disposes effect and throws if global scheduler flush execution count limit is exceeded', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(globalScheduler, 'incrementFlushExecutionCount').mockImplementation(() => {
        throw new Error('Global flush limit exceeded');
      });

      const someAtom = atom(0);
      expect(() => {
        effect(() => {
          someAtom.value;
        });
      }).toThrow('Global flush limit exceeded');
    });

    it('defers sync effect execution until batch completes', () => {
      const source = atom(0, { sync: true });
      const seen: number[] = [];
      const fx = effect(
        () => {
          seen.push(source.value);
        },
        { sync: true }
      );

      batch(() => {
        source.value = 1;
        source.value = 2;
        expect(seen).toEqual([0]);
      });

      expect(seen).toEqual([0, 2]);
      fx.dispose();
    });

    it('disposes effect when executions per second limit is exceeded', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const someAtom = atom(0, { sync: true });

      const effectInstance = effect(
        () => {
          someAtom.value;
        },
        { sync: true, maxExecutionsPerSecond: 1 }
      );

      someAtom.value = 1;

      expect(effectInstance.isDisposed).toBe(true);
      expect(consoleSpy).toHaveBeenCalledTimes(1);
      expect(consoleSpy).toHaveBeenCalledWith(expect.any(EffectError));
    });

    it('throws EffectError immediately on run() when executions per second limit is exceeded', () => {
      const someAtom = atom(0);
      const effectInstance = effect(
        () => {
          someAtom.value;
        },
        { maxExecutionsPerSecond: 1 }
      );

      expect(() => effectInstance.run()).toThrow(EffectError);
      expect(effectInstance.isDisposed).toBe(true);
    });
  });
});

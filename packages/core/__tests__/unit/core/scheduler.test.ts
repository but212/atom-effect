import { flushPromiseHandlers } from '@tests/utils/test-helpers';
import { describe, expect, it, vi } from 'vitest';
import { SCHEDULER_STATE } from '@/constants';
import { trackingContext } from '@/core/base';
import { aeNextTick, batch, runInFlushScope, scheduler } from '@/core/scheduler';
import { atom, atomLens, computed, effect, SCHEDULER_CONFIG, SchedulerError } from '@/index';

describe('Scheduler Engine', () => {
  const setupOverflowLoop = (maxIterations = 10) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    scheduler.maxFlushIterations = maxIterations;
    const loop = () => scheduler.schedule(loop);
    return { consoleError, loop };
  };

  describe('scheduler.schedule()', () => {
    it('manages job lifecycle: deduplication, async execution, and queue drainage', async () => {
      const job1 = vi.fn();
      const job2 = vi.fn();

      scheduler.schedule(job1);
      scheduler.schedule(job1);
      scheduler.schedule(job2);

      expect(scheduler.queueSize).toBe(2);
      expect(job1).not.toHaveBeenCalled();

      await aeNextTick();

      expect(job1).toHaveBeenCalledTimes(1);
      expect(job2).toHaveBeenCalledTimes(1);
      expect(scheduler.queueSize).toBe(0);
    });

    it('ensures nested schedules are deferred to the next iteration (double buffering)', async () => {
      const log: string[] = [];
      const nestedJob = vi.fn(() => log.push('nested'));
      const initialJob = vi.fn(() => {
        log.push('initial');
        scheduler.schedule(nestedJob);
        expect(scheduler.queueSize).toBe(1);
      });

      scheduler.schedule(initialJob);
      await aeNextTick();

      expect(log).toEqual(['initial', 'nested']);
      expect(initialJob).toHaveBeenCalledTimes(1);
      expect(nestedJob).toHaveBeenCalledTimes(1);
    });

    it('rejects invalid scheduler callback types', () => {
      // @ts-expect-error Testing invalid callback type
      expect(() => scheduler.schedule(null)).toThrow(SchedulerError);
    });

    it('preserves job deduplication when computed evaluations or tracking sessions intervene', async () => {
      const a = atom(1);
      const c = computed(() => a.value * 2);
      const job = vi.fn();

      scheduler.schedule(job);
      expect(c.value).toBe(2);
      scheduler.schedule(job);

      expect(scheduler.queueSize).toBe(1);

      await aeNextTick();
      expect(job).toHaveBeenCalledTimes(1);
    });
    it('does not queue a redundant microtask when scheduling during flushSync', () => {
      const queueMicrotaskSpy = vi.spyOn(globalThis, 'queueMicrotask');
      const nested = vi.fn();

      scheduler.startBatch();
      scheduler.schedule(() => scheduler.schedule(nested));
      scheduler.endBatch();

      expect(nested).toHaveBeenCalledTimes(1);
      expect(queueMicrotaskSpy).not.toHaveBeenCalled();
      queueMicrotaskSpy.mockRestore();
    });
  });

  describe('batch()', () => {
    it('coalesces updates and maintains data consistency', () => {
      const someAtom = atom(0);
      const computedInstance = computed(() => someAtom.value + 1);
      const log: number[] = [];

      effect(() => {
        log.push(someAtom.value);
      });
      log.length = 0; // Clear initial run

      const batchResult = batch(() => {
        someAtom.value = 1;
        expect(computedInstance.value).toBe(2);
        someAtom.value = 10;
        return 'done';
      });

      expect(batchResult).toBe('done');
      expect(log).toEqual([10]);
      expect(computedInstance.value).toBe(11);
    });

    describe('batch rollback', () => {
      it('rolls back atom writes and recovers batching state when callback throws', () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const someAtom = atom(0);

        expect(() => {
          batch(() => {
            someAtom.value = 42;
            throw new Error('batch-fail');
          });
        }).toThrow('batch-fail');

        expect(someAtom.value).toBe(0);
        expect(scheduler.isBatching).toBe(false);
      });

      it('rolls back committed inner batch writes when outer batch throws without leaking notifications', () => {
        const someAtom = atom(0);
        const seen: (number | undefined)[] = [];
        someAtom.subscribe((v) => seen.push(v));

        expect(() => {
          batch(() => {
            batch(() => {
              someAtom.value = 1;
            });
            throw new Error('outer-fail');
          });
        }).toThrow('outer-fail');

        expect(someAtom.value).toBe(0);
        const unrelated = atom(0);
        unrelated.subscribe(() => {});
        batch(() => {
          unrelated.value = 1;
        });
        expect(seen).toEqual([]);
      });

      it('preserves outer batch pending notification when inner batch rolls back the same atom', () => {
        const someAtom = atom(0);
        const seen: (number | undefined)[] = [];
        someAtom.subscribe((v) => seen.push(v));

        batch(() => {
          someAtom.value = 1;
          try {
            batch(() => {
              someAtom.value = 2;
              throw new Error('inner-fail');
            });
          } catch {
            // handled inside outer batch
          }
        });

        expect(someAtom.value).toBe(1);
        expect(seen).toEqual([1]);
      });

      it('clears downstream computed DIRTY flag on batch rollback so effects do not spuriously re-run', () => {
        const someAtom = atom(0);
        const derived = computed(() => ({ v: someAtom.value }));
        const runs: number[] = [];
        effect(() => {
          runs.push(derived.value.v);
        });
        expect(runs).toEqual([0]);

        expect(() => {
          batch(() => {
            someAtom.value = 1;
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        expect(someAtom.value).toBe(0);
        expect((derived as unknown as { isDirty: boolean }).isDirty).toBe(false);

        const other = atom(0);
        other.subscribe(() => {});
        batch(() => {
          other.value = 1;
        });
        expect(runs).toEqual([0]);
      });

      it('restores downstream computed clean state on batch rollback if it was recomputed before throwing', () => {
        const someAtom = atom(0);
        const derived = computed(() => ({ v: someAtom.value }));
        expect(derived.value).toEqual({ v: 0 });

        expect(() => {
          batch(() => {
            someAtom.value = 1;
            expect(derived.value).toEqual({ v: 1 });
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        expect(someAtom.value).toBe(0);
        expect((derived as unknown as { isDirty: boolean }).isDirty).toBe(false);
        expect(derived.value).toEqual({ v: 0 });
      });

      it('restores downstream computed state and dependency versions on batch rollback after recompute', async () => {
        const someAtom = atom(0);
        const derived = computed(() => {
          if (someAtom.value === 1) throw new Error('bad');
          return { v: someAtom.value };
        });
        const runs: number[] = [];
        effect(() => {
          runs.push(derived.value.v);
        });
        expect(runs).toEqual([0]);
        expect(derived.state).toBe('resolved');
        expect(derived.lastError).toBeNull();

        expect(() => {
          batch(() => {
            someAtom.value = 1;
            expect(() => derived.value).toThrow('bad');
            expect(derived.state).toBe('rejected');
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        await flushPromiseHandlers();

        expect(someAtom.value).toBe(0);
        expect(derived.state).toBe('resolved');
        expect(derived.lastError).toBeNull();
        expect(derived.value).toEqual({ v: 0 });
        expect(runs).toEqual([0]);

        someAtom.value = 2;
        expect(derived.value).toEqual({ v: 2 });
      });

      it('does not spuriously re-run effects when a recomputed computed rolls back', async () => {
        const someAtom = atom(0);
        const derived = computed(() => ({ v: someAtom.value }));
        const spy = vi.fn();
        effect(() => {
          spy(derived.value.v);
        });
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy).toHaveBeenLastCalledWith(0);
        spy.mockClear();

        expect(() => {
          batch(() => {
            someAtom.value = 1;
            expect(derived.value).toEqual({ v: 1 });
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        await flushPromiseHandlers();

        expect(someAtom.value).toBe(0);
        expect(derived.value).toEqual({ v: 0 });
        expect(spy).not.toHaveBeenCalled();

        someAtom.value = 1;
        await flushPromiseHandlers();

        expect(derived.value).toEqual({ v: 1 });
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy).toHaveBeenLastCalledWith(1);
      });

      it('re-marks computed DIRTY on batch rollback when conditional dependencies changed', () => {
        const flag = atom(false);
        const a = atom(1);
        const b = atom(2);
        const derived = computed(() => (flag.value ? b.value : a.value));
        expect(derived.value).toBe(1);

        expect(() => {
          batch(() => {
            flag.value = true;
            expect(derived.value).toBe(2);
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        expect(flag.value).toBe(false);
        expect(derived.value).toBe(1);

        a.value = 10;
        expect(derived.value).toBe(10);
      });

      it('cancels an async session started inside a throwing batch and restores resolved state', async () => {
        const source = atom(0);
        let resolveSecond: ((value: number) => void) | undefined;
        const derived = computed(
          async () => {
            const v = source.value;
            if (v === 0) return 0;
            return new Promise<number>((resolve) => {
              resolveSecond = resolve;
            });
          },
          { pendingValue: -1 }
        );

        expect(derived.value).toBe(-1);
        await flushPromiseHandlers();
        expect(derived.state).toBe('resolved');
        expect(derived.value).toBe(0);

        expect(() => {
          batch(() => {
            source.value = 1;
            expect(derived.value).toBe(-1);
            expect(derived.state).toBe('pending');
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        expect(source.value).toBe(0);
        expect(derived.state).toBe('resolved');
        expect(derived.value).toBe(0);

        resolveSecond?.(999);
        await flushPromiseHandlers();

        expect(derived.state).toBe('resolved');
        expect(derived.value).toBe(0);
      });

      it('cancels an async session started while already pending inside a throwing batch', async () => {
        const source = atom(0);
        const resolvers: Array<{ value: number; resolve: (v: number) => void }> = [];
        const derived = computed(
          async () => {
            const v = source.value;
            return new Promise<number>((resolve) => {
              resolvers.push({ value: v, resolve });
            });
          },
          { pendingValue: -1 }
        );

        expect(derived.value).toBe(-1);
        expect(derived.state).toBe('pending');
        expect(resolvers).toHaveLength(1);
        expect(resolvers[0]?.value).toBe(0);

        expect(() => {
          batch(() => {
            source.value = 1;
            expect(derived.value).toBe(-1);
            expect(derived.state).toBe('pending');
            expect(resolvers).toHaveLength(2);
            expect(resolvers[1]?.value).toBe(1);
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        expect(source.value).toBe(0);
        expect(derived.state).toBe('pending');

        resolvers[1]?.resolve(999);
        resolvers[0]?.resolve(111);
        await flushPromiseHandlers();

        expect(derived.state).toBe('pending');
        expect(derived.value).toBe(-1);
        expect(resolvers).toHaveLength(3);
        expect(resolvers[2]?.value).toBe(0);

        resolvers[2]?.resolve(42);
        await flushPromiseHandlers();

        expect(derived.state).toBe('resolved');
        expect(derived.value).toBe(42);
      });

      it('restores atom values before re-subscribing detached atomLens during batch rollback', () => {
        const makeObj = (bad: boolean) => ({
          get label(): string {
            if (bad) throw new Error('invalid state');
            return 'hello';
          },
        });
        const root = atom(makeObj(false));
        const labelLens = atomLens(root, 'label');
        const flag = atom(true);
        const derived = computed(() => (flag.value ? labelLens.value : 'off'));
        expect(derived.value).toBe('hello');

        expect(() => {
          batch(() => {
            root.value = makeObj(true);
            flag.value = false;
            expect(derived.value).toBe('off');
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        expect(scheduler.isBatching).toBe(false);
        expect(root.value.label).toBe('hello');
        expect(derived.value).toBe('hello');
      });

      it('keeps version monotonic on rollback so effects created inside a throwing batch do not hit version ABA', async () => {
        const source = atom(0);
        const seen: number[] = [];
        expect(() => {
          batch(() => {
            source.value = 1;
            effect(() => {
              seen.push(source.value);
            });
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        expect(source.value).toBe(0);
        source.value = 2;
        await aeNextTick();
        expect(seen).toEqual([1, 2]);
      });

      it('notifies subscribers after rolling back an already-pending async computed', async () => {
        const source = atom(0);
        const resolvers: Array<{ resolve: (v: number) => void }> = [];
        const derived = computed(
          () => {
            void source.value;
            return new Promise<number>((resolve) => {
              resolvers.push({ resolve });
            });
          },
          { pendingValue: -1 }
        );
        const sub = vi.fn();
        derived.subscribe(sub);
        expect(derived.value).toBe(-1);
        sub.mockClear();

        expect(() => {
          batch(() => {
            source.value = 1;
            void derived.value;
            sub.mockClear();
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        expect(sub).toHaveBeenCalledTimes(1);
        expect(derived.value).toBe(-1);
        expect(resolvers).toHaveLength(3);
        resolvers[2]?.resolve(42);
        await flushPromiseHandlers();
        expect(derived.state).toBe('resolved');
        expect(derived.value).toBe(42);
      });

      it('preserves clean state and referential identity on conditional-branch rollback when deps are alive', () => {
        const flag = atom(false);
        const derived = computed(() => ({ v: flag.value ? 2 : 1 }));
        const first = derived.value;

        expect(() => {
          batch(() => {
            flag.value = true;
            void derived.value;
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        expect((derived as unknown as { isDirty: boolean }).isDirty).toBe(false);
        expect(derived.value).toBe(first);
      });

      it('arms a flush after a throwing batch so subsequent writes to the same atom still notify', async () => {
        const someAtom = atom(1);
        const spy = vi.fn();
        someAtom.subscribe(spy);

        expect(() => {
          batch(() => {
            someAtom.value = 2;
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        someAtom.value = 3;
        await flushPromiseHandlers();

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy).toHaveBeenCalledWith(3, 1);
      });

      it('rolls back an already-dirty computed read inside a throwing batch to prevent version ABA staleness', () => {
        const source = atom(0);
        const derived = computed(() => source.value * 10);

        expect(() => {
          batch(() => {
            source.value = 1;
            expect(derived.value).toBe(10);
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        expect(source.value).toBe(0);
        expect(derived.peek()).toBeUndefined();
        expect(derived.state).toBe('idle');

        source.value = 99;
        expect(derived.value).toBe(990);
      });

      it('rolls back a pre-invalidated computed read inside a throwing batch', () => {
        const source = atom(2);
        const derived = computed(() => source.value * 10);
        expect(derived.value).toBe(20);

        derived.invalidate();

        expect(() => {
          batch(() => {
            source.value = 3;
            expect(derived.value).toBe(30);
            throw new Error('rollback');
          });
        }).toThrow('rollback');

        expect(source.value).toBe(2);
        expect(derived.peek()).toBe(20);
        expect((derived as unknown as { isDirty: boolean }).isDirty).toBe(true);

        source.value = 9;
        expect(derived.value).toBe(90);
      });
    });

    it('prevents stack overflow through flat execution loops', () => {
      const maxDepth = 500;
      const batchedCallback = (depth: number) => {
        if (depth > 0) batch(() => batchedCallback(depth - 1));
      };

      expect(() => batchedCallback(maxDepth)).not.toThrow();
    });

    it('handles nested batch scopes correctly', () => {
      const log: string[] = [];

      batch(() => {
        log.push('outer-start');
        batch(() => {
          log.push('inner');
        });
        log.push('outer-end');
      });

      expect(log).toEqual(['outer-start', 'inner', 'outer-end']);
    });

    it('warns on unbalanced endBatch calls', () => {
      const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      scheduler.endBatch();
      expect(consoleWarn).toHaveBeenCalled();
    });
  });

  describe('aeNextTick()', () => {
    it('should wait for all reactive updates to be flushed', async () => {
      const someAtom = atom(0);
      let capturedValue = -1;
      effect(() => {
        capturedValue = someAtom.value;
      });

      someAtom.value = 42;
      expect(capturedValue).toBe(0);

      await aeNextTick();
      expect(capturedValue).toBe(42);
    });

    it('should execute optional callback and resolve correctly', async () => {
      const callback = vi.fn();
      await aeNextTick(callback);
      expect(callback).toHaveBeenCalled();
    });

    it('should propagate errors from the callback', async () => {
      const error = new Error('tick-fail');
      await expect(
        aeNextTick(() => {
          throw error;
        })
      ).rejects.toThrow('tick-fail');
    });
    it('should settle and reset sharedNextTickPromise when dropped by terminal overflow', async () => {
      const { loop } = setupOverflowLoop();
      scheduler.schedule(loop);
      // Exhaust one-shot recovery first
      await aeNextTick();

      // Queue another loop and a shared nextTick in the same cycle that will terminal-overflow
      scheduler.schedule(loop);
      const pendingTick = aeNextTick();
      await expect(pendingTick).resolves.toBeUndefined();

      // Subsequent aeNextTick() must still create a fresh promise and resolve normally
      await expect(aeNextTick()).resolves.toBeUndefined();
    });
  });

  describe('error isolation & recovery', () => {
    it('isolates job errors to prevent scheduler lockup', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const failingJob = vi.fn(() => {
        throw new Error('isolated-fail');
      });
      const successJob = vi.fn();

      scheduler.schedule(failingJob);
      scheduler.schedule(successJob);

      await aeNextTick();

      expect(failingJob).toHaveBeenCalled();
      expect(successJob).toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalled();
    });

    it('detects and halts infinite loops (overflow protection) and passes dropped jobs to onOverflow', async () => {
      const { consoleError, loop } = setupOverflowLoop();
      const onOverflow = vi.fn();
      scheduler.onOverflow = onOverflow;
      expect(scheduler.onOverflow).toBe(onOverflow);

      scheduler.schedule(loop);

      // One-shot recovery re-queues dropped jobs once; the second overflow is
      // terminal, after which the queue is fully drained again.
      await aeNextTick();
      await aeNextTick();

      expect(onOverflow).toHaveBeenCalled();
      const droppedCall = onOverflow.mock.calls[0];
      const droppedJobs = (droppedCall?.[1] ?? []) as unknown[];
      expect(Array.isArray(droppedJobs)).toBe(true);
      expect(droppedJobs.length).toBeGreaterThan(0);
      expect(consoleError).toHaveBeenCalledWith(expect.any(SchedulerError));
      expect(scheduler.queueSize).toBe(0);

      scheduler.onOverflow = null;
      expect(scheduler.onOverflow).toBeNull();
    });

    it('retries dropped jobs once so transient overload still converges', async () => {
      setupOverflowLoop();

      let executions = 0;
      const convergingJob = () => {
        executions++;
        if (executions < 100) scheduler.schedule(convergingJob);
      };
      scheduler.schedule(convergingJob);

      await aeNextTick();
      await aeNextTick();

      // Without one-shot recovery the job would halt at ~5-6 executions.
      // The retry must carry it well past a single flush budget.
      expect(executions).toBeGreaterThanOrEqual(8);
    });

    it('flushes jobs scheduled from the onOverflow callback after a terminal overflow', async () => {
      const { loop } = setupOverflowLoop();

      let overflows = 0;
      const probe = vi.fn();
      scheduler.onOverflow = () => {
        overflows++;
        if (overflows === 2) {
          scheduler.onOverflow = null;
          // Scheduled while PROCESSING is set and recovery is exhausted:
          // the re-arm guarantee must still flush this job.
          scheduler.schedule(probe);
        }
      };
      scheduler.schedule(loop);

      await aeNextTick();
      await aeNextTick();
      await aeNextTick();

      expect(overflows).toBeGreaterThanOrEqual(2);
      expect(probe).toHaveBeenCalledTimes(1);
    });

    it('notifies atoms again after a terminal overflow dropped their pending notification', async () => {
      setupOverflowLoop();

      const a = atom(0);
      const b = atom(0);
      const unsubscribeA = a.subscribe(() => {
        b.value = a.peek() + 1;
      });
      const unsubscribeB = b.subscribe(() => {
        a.value = b.peek() + 1;
      });

      a.value = 1;
      await aeNextTick();
      await aeNextTick();
      unsubscribeA();
      unsubscribeB();

      const seenA: number[] = [];
      const seenB: number[] = [];
      a.subscribe(() => seenA.push(a.peek()));
      b.subscribe(() => seenB.push(b.peek()));
      a.value = -1;
      b.value = -2;
      await aeNextTick();

      expect(seenA).toEqual([-1]);
      expect(seenB).toEqual([-2]);

      a.dispose();
      b.dispose();
    });
  });

  describe('configuration & invariants', () => {
    it.each([
      ['SCHEDULER_STATE', SCHEDULER_STATE],
      ['SCHEDULER_CONFIG', SCHEDULER_CONFIG],
    ])('should ensure %s is runtime-frozen to prevent mutation', (_name, target) => {
      expect(Object.isFrozen(target)).toBe(true);
    });

    it('should enforce sanity invariants on SCHEDULER_CONFIG values', () => {
      expect(SCHEDULER_CONFIG.MIN_FLUSH_ITERATIONS).toBeGreaterThan(0);
      expect(SCHEDULER_CONFIG.MAX_FLUSH_ITERATIONS).toBeGreaterThan(
        SCHEDULER_CONFIG.MIN_FLUSH_ITERATIONS
      );
      expect(SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_FLUSH).toBeGreaterThanOrEqual(
        SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_EFFECT
      );
      expect(SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_SECOND).toBeGreaterThan(0);
      expect(SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_EFFECT).toBeGreaterThan(0);
    });

    describe('maxFlushIterations boundaries', () => {
      it.each([
        ['zero', 0],
        ['below MIN_FLUSH_ITERATIONS', SCHEDULER_CONFIG.MIN_FLUSH_ITERATIONS - 1],
        ['NaN', Number.NaN],
        ['non-integer decimal', 10.5],
      ])('rejects invalid value (%s)', (_label, invalidValue) => {
        expect(() => {
          scheduler.maxFlushIterations = invalidValue;
        }).toThrow();
      });
    });

    describe('batch inputs and runInFlushScope', () => {
      const exhaustSessionBudget = (start = 0) => {
        for (let i = start; i < SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_FLUSH; i++) {
          scheduler.incrementFlushExecutionCount();
        }
      };

      it('batch throws TypeError when parameter is not a function', () => {
        // @ts-expect-error - testing invalid parameter type
        expect(() => batch(null)).toThrow(TypeError);
      });

      it('runInFlushScope executes successfully', () => {
        let executed = false;
        const flushScopeResult = runInFlushScope(() => {
          executed = true;
          return 'success';
        });
        expect(executed).toBe(true);
        expect(flushScopeResult).toBe('success');
      });

      it('resets tracking context if flushQueues throws in queueMicrotask', async () => {
        const spy = vi.spyOn(scheduler, 'flushQueues').mockImplementation(() => {
          throw new Error('Test flushQueues error');
        });

        let uncaughtError: Error | null = null;
        const handler = (error: unknown) => {
          uncaughtError = error as Error;
        };
        process.on('uncaughtException', handler);

        const originalTrackingContext = trackingContext.current;
        // @ts-expect-error - mock context
        trackingContext.current = { id: 999 };

        scheduler.schedule(() => {});

        await new Promise<void>((resolve) => queueMicrotask(() => resolve()));

        expect(uncaughtError).not.toBeNull();
        expect((uncaughtError as Error | null)?.message).toBe('Test flushQueues error');
        expect(trackingContext.current).toBeNull();

        process.off('uncaughtException', handler);
        trackingContext.current = originalTrackingContext;
        spy.mockRestore();
      });

      it('startFlush returns false and console.warns when already active', () => {
        const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const first = scheduler.startFlush();
        expect(first).toBe(true);

        const second = scheduler.startFlush();
        expect(second).toBe(false);
        expect(consoleWarn).toHaveBeenCalled();

        scheduler.endFlush();
      });

      it('incrementFlushExecutionCount throws SchedulerError when limit is exceeded', () => {
        const started = scheduler.startFlush();
        expect(started).toBe(true);

        for (let i = 0; i < SCHEDULER_CONFIG.MAX_EXECUTIONS_PER_FLUSH; i++) {
          expect(() => scheduler.incrementFlushExecutionCount()).not.toThrow();
        }

        expect(() => scheduler.incrementFlushExecutionCount()).toThrow(
          /Infinite loop detected: limit exceeded/
        );

        scheduler.endFlush();
      });

      it('keeps sync effects alive and retries once after aggregate execution overflow', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const originalOnOverflow = scheduler.onOverflow;
        const onOverflow = vi.fn();
        scheduler.onOverflow = onOverflow;

        const source = atom(0, { sync: true });
        const observed: number[] = [];
        const effectInstance = effect(
          () => {
            observed.push(source.value);
          },
          { sync: true }
        );

        const started = scheduler.startFlush();
        expect(started).toBe(true);
        exhaustSessionBudget(1);

        source.value = 1;
        source.value = 2;
        expect(observed).toEqual([0, 1]);
        expect(effectInstance.isDisposed).toBe(false);
        expect(onOverflow).toHaveBeenCalledTimes(1);
        expect(onOverflow.mock.calls[0]?.[1]).toContain(effectInstance);
        scheduler.endFlush();

        await aeNextTick();
        expect(observed).toEqual([0, 1, 2]);
        expect(effectInstance.isDisposed).toBe(false);

        effectInstance.dispose();
        source.dispose();
        scheduler.onOverflow = originalOnOverflow;
      });

      describe('aggregate overflow settlement', () => {
        const makeJob = () => ({ execute: vi.fn(), _onDrop: vi.fn() });

        it('reports the overflow once, retries the failing job, and drops late arrivals', async () => {
          const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
          const onOverflow = vi.fn();
          scheduler.onOverflow = onOverflow;
          await aeNextTick(); // clean drain re-arms the one-shot recovery

          const failingJob = makeJob();
          const lateJob = makeJob();

          expect(scheduler.startFlush()).toBe(true);
          exhaustSessionBudget();
          expect(() => scheduler.incrementFlushExecutionCount(failingJob)).toThrow(SchedulerError);

          expect(onOverflow).toHaveBeenCalledTimes(1);
          expect(onOverflow).toHaveBeenCalledWith(1, [failingJob]);
          const reported = consoleError.mock.calls[0]?.[0] as SchedulerError;
          expect(reported).toBeInstanceOf(SchedulerError);
          expect(reported.code).toBe('ERR_AGGREGATE_EXECUTION_LIMIT');
          expect(scheduler.queueSize).toBe(1);

          // Same session, recovery already spent: a later job is dropped, not retried.
          expect(() => scheduler.incrementFlushExecutionCount(lateJob)).toThrow(SchedulerError);
          expect(lateJob._onDrop).toHaveBeenCalledTimes(1);
          expect(failingJob._onDrop).not.toHaveBeenCalled();
          expect(onOverflow).toHaveBeenCalledTimes(1);
          expect(scheduler.queueSize).toBe(1);
          scheduler.endFlush();

          await aeNextTick();
          expect(failingJob.execute).toHaveBeenCalledTimes(1);
          expect(lateJob.execute).not.toHaveBeenCalled();
        });

        it('notifies atoms again after a terminal aggregate overflow', async () => {
          vi.spyOn(console, 'error').mockImplementation(() => {});
          await aeNextTick(); // clean drain re-arms the one-shot recovery

          const source = atom(0);
          const seen: number[] = [];
          source.subscribe(() => seen.push(source.peek()));

          // Session 1 spends the one-shot recovery; its flush microtask has not run yet.
          expect(scheduler.startFlush()).toBe(true);
          exhaustSessionBudget();
          expect(() => scheduler.incrementFlushExecutionCount(makeJob())).toThrow(SchedulerError);
          scheduler.endFlush();

          // Session 2 overflows with no recovery left and drops the atom's queued notification.
          source.value = 1;
          expect(scheduler.startFlush()).toBe(true);
          exhaustSessionBudget();
          expect(() => scheduler.incrementFlushExecutionCount(makeJob())).toThrow(SchedulerError);
          scheduler.endFlush();
          expect(scheduler.queueSize).toBe(0);

          await aeNextTick();
          expect(seen).toEqual([]);

          source.value = 2;
          await aeNextTick();
          expect(seen).toEqual([2]);

          source.dispose();
        });

        it('flushSync preserves existing scheduler state bits', () => {
          scheduler.startBatch();
          expect(scheduler.isBatching).toBe(true);

          scheduler.flushSync();

          // BATCHING state should still be preserved
          expect(scheduler.isBatching).toBe(true);
          scheduler.endBatch();
          expect(scheduler.isBatching).toBe(false);
        });

        it('removes jobs enqueued during a throwing batch so no spurious flush runs', async () => {
          await aeNextTick();
          expect(scheduler.queueSize).toBe(0);

          const a = atom(0);
          const b = atom(0);
          const seen: number[] = [];
          a.subscribe((v) => seen.push(v ?? -1));
          b.subscribe((v) => seen.push(v ?? -1));

          expect(() => {
            batch(() => {
              a.value = 1;
              b.value = 2;
              expect(scheduler.queueSize).toBe(2);
              throw new Error('rollback-queue');
            });
          }).toThrow('rollback-queue');

          expect(scheduler.queueSize).toBe(0);
          await aeNextTick();
          expect(seen).toEqual([]);

          a.value = 10;
          await aeNextTick();
          expect(seen).toEqual([10]);
          a.dispose();
          b.dispose();
        });

        it('syncs link versions on rollback so PENDING async computed accepts its in-flight result', async () => {
          const source = atom(0);
          let resolveFirst!: (v: number) => void;
          let calls = 0;
          const derived = computed(
            () => {
              void source.value;
              calls++;
              return new Promise<number>((r) => {
                resolveFirst = r;
              });
            },
            { pendingValue: -1 }
          );

          expect(derived.value).toBe(-1);
          expect(calls).toBe(1);

          expect(() => {
            batch(() => {
              source.value = 1;
              throw new Error('rollback');
            });
          }).toThrow('rollback');

          resolveFirst(42);
          await flushPromiseHandlers();

          expect(derived.state).toBe('resolved');
          expect(derived.value).toBe(42);
          expect(calls).toBe(1);

          derived.dispose();
          source.dispose();
        });

        it('defers post-rollback callbacks until outermost batch exit in nested batches', async () => {
          const source = atom(0);
          const resolvers: Array<(v: number) => void> = [];
          const derived = computed(
            () => {
              void source.value;
              return new Promise<number>((r) => {
                resolvers.push(r);
              });
            },
            { pendingValue: -1 }
          );
          const seen: number[] = [];
          const fx = effect(() => {
            seen.push(derived.value);
          });
          expect(seen).toEqual([-1]);

          expect(() => {
            batch(() => {
              try {
                batch(() => {
                  source.value = 1;
                  void derived.value;
                  throw new Error('inner');
                });
              } catch {}
              throw new Error('outer');
            });
          }).toThrow('outer');

          await aeNextTick();
          resolvers[0]?.(42);
          resolvers[resolvers.length - 1]?.(99);
          await flushPromiseHandlers();
          await aeNextTick();

          expect(derived.state).toBe('resolved');
          expect(derived.value).toBe(99);
          expect(seen).toContain(99);

          fx.dispose();
          derived.dispose();
          source.dispose();
        });

        it('keeps DIRTY set when dependency re-subscription throws during rollback rebuild', () => {
          const badState = atom(false);
          const flag = atom(true);
          const suffix = atom('!');
          const other = computed(() => badState.value);
          const root = atom({
            get label() {
              if (other.value) throw new Error('bad');
              return 'ok';
            },
          });
          const labelLens = atomLens(root, 'label');
          const derived = computed(() => (flag.value ? labelLens.value + suffix.value : 'off'));
          expect(derived.value).toBe('ok!');

          expect(() => {
            batch(() => {
              badState.value = true;
              expect(other.value).toBe(true);
              flag.value = false;
              expect(derived.value).toBe('off');
              throw new Error('rollback');
            });
          }).toThrow('rollback');

          suffix.value = '?';
          expect(derived.value).toBe('ok?');

          derived.dispose();
          labelLens.dispose();
          other.dispose();
          root.dispose();
          suffix.dispose();
          flag.dispose();
          badState.dispose();
        });
      });
    });
  });
});

/**
 * @fileoverview Consolidated micro-benchmarks for atom-effect core
 * @description Standardized performance metrics for atoms, batching, computeds, effects, type guards, lenses, scheduler, and stress propagation.
 */

import { describe, test } from 'vitest';
import {
  aeNextTick,
  atom,
  atomLens,
  BRAND,
  BrandFlags,
  batch,
  computed,
  effect,
  isAtom,
  isComputed,
  isPromise,
  untracked,
} from '../../dist';
import {
  asyncParallelBenchOptions,
  benchEffectOptions,
  buildComputedChain,
  createActiveEffectHooks,
  keep,
  microBenchOptions,
  REPEATS,
} from '../utils/setup.js';

// ============================================================================
// 1. Atoms
// ============================================================================

describe('Atoms: Core Operations', () => {
  const creationCases = [
    { name: 'baseline: plain object creation', create: (i: number) => ({ value: i }) },
    { name: 'creation: primitive atom', create: (i: number) => atom(i) },
    {
      name: 'baseline: nested object creation',
      create: (i: number) => ({ value: { count: i } }),
    },
    { name: 'creation: object atom', create: (i: number) => atom({ count: i }) },
  ];

  test('creation operations', async ({ bench }) => {
    await bench.compare(
      ...creationCases.map(({ name, create }) =>
        bench(`${name} (x${REPEATS})`, () => {
          for (let i = 0; i < REPEATS; i++) keep(create(i));
        })
      ),
      microBenchOptions
    );
  });

  test('read/write operations', async ({ bench }) => {
    const plainObjects = Array.from({ length: REPEATS }, (_, i) => ({ value: i }));
    const atoms = Array.from({ length: REPEATS }, (_, i) => atom(i));
    const hookOptions = createActiveEffectHooks(atoms);

    await bench.compare(
      bench(`baseline: plain object read/write (x${REPEATS})`, () => {
        let sum = 0;
        for (const obj of plainObjects) {
          obj.value++;
          sum += obj.value;
        }
        keep(sum);
      }),
      bench(`read/write performance: active (x${REPEATS})`, hookOptions, () => {
        let sum = 0;
        for (const someAtom of atoms) {
          someAtom.value++;
          sum += someAtom.value;
        }
        keep(sum);
      }),
      bench(`untracked read: active (x${REPEATS})`, hookOptions, () => {
        untracked(() => {
          let sum = 0;
          for (const someAtom of atoms) sum += someAtom.value;
          keep(sum);
        });
      }),
      microBenchOptions
    );
  });
});

describe('Atoms: Read Methods (.value vs .peek())', () => {
  test('read methods comparison', async ({ bench }) => {
    const plainObj = { value: 42 };
    const someAtom = atom(42);

    const readCases = [
      { name: 'baseline: plain object property read', read: () => plainObj.value },
      { name: 'atom.value read', read: () => someAtom.value },
      { name: 'atom.peek() read', read: () => someAtom.peek() },
    ];

    await bench.compare(
      ...readCases.map(({ name, read }) =>
        bench(`${name} (x${REPEATS})`, () => {
          let sum = 0;
          for (let i = 0; i < REPEATS; i++) sum += read();
          keep(sum);
        })
      ),
      microBenchOptions
    );
  });
});

// ============================================================================
// 2. Batching
// ============================================================================

describe('Batching: Basic Operations', () => {
  test('basic batch operations', async ({ bench }) => {
    const firstAtom = atom(0);
    const secondAtom = atom(0);
    const sum = computed(() => firstAtom.value + secondAtom.value);
    const doubled = computed(() => sum.value * 2);

    await bench(`batched computed chain update (x${REPEATS})`, () => {
      for (let i = 0; i < REPEATS; i++) {
        batch(() => {
          firstAtom.value++;
          secondAtom.value++;
        });
        keep(doubled.value);
      }
    }).run(microBenchOptions);
  });
});

describe('Batching: Nesting Overhead', () => {
  test('nesting overhead comparison', async ({ bench }) => {
    const atoms = Array.from({ length: REPEATS }, (_, i) => atom(i));
    const hookOptions = createActiveEffectHooks(atoms);

    await bench.compare(
      bench(`unbatched ${REPEATS} writes`, hookOptions, () => {
        for (const someAtom of atoms) someAtom.value++;
      }),
      bench(`flat batch (${REPEATS} writes)`, hookOptions, () => {
        batch(() => {
          for (const someAtom of atoms) someAtom.value++;
        });
      }),
      bench(`nested batch 3 levels (${REPEATS} writes)`, hookOptions, () => {
        batch(() =>
          batch(() =>
            batch(() => {
              for (const someAtom of atoms) someAtom.value++;
            })
          )
        );
      }),
      microBenchOptions
    );
  });
});

// ============================================================================
// 3. Computeds
// ============================================================================

describe('Computeds: Reactive Logic', () => {
  test('creation comparison', async ({ bench }) => {
    await bench.compare(
      bench(`baseline: raw function creation (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          const aPlain = { value: 0 };
          const bPlain = { value: 1 };
          const cPlain = { value: 2 };
          keep(() => aPlain.value + bPlain.value + cPlain.value);
        }
      }),
      bench(`creation: flat computed (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          const firstAtom = atom(0);
          const secondAtom = atom(1);
          const thirdAtom = atom(2);
          keep(computed(() => firstAtom.value + secondAtom.value + thirdAtom.value));
        }
      }),
      bench('creation: chained computed (10 levels)', () => {
        const someAtom = atom(0);
        keep(buildComputedChain(someAtom, 10).value);
      }),
      microBenchOptions
    );
  });

  test('evaluation and caching comparison', async ({ bench }) => {
    const source = atom(0);
    const chain10 = buildComputedChain(source, 10);

    const rawSource = { value: 0 };
    const rawComp1 = () => rawSource.value;
    const rawComp2 = () => rawComp1() + 1;
    const rawComp3 = () => rawComp2() + 1;
    const rawComp4 = () => rawComp3() + 1;
    const rawComp5 = () => rawComp4() + 1;
    const rawComp6 = () => rawComp5() + 1;
    const rawComp7 = () => rawComp6() + 1;
    const rawComp8 = () => rawComp7() + 1;
    const rawComp9 = () => rawComp8() + 1;
    const chain10RawComp = () => rawComp9() + 1;

    const singleComputed = computed(() => source.value + 1);

    await bench.compare(
      bench(`baseline: raw chained function evaluation (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          rawSource.value++;
          keep(chain10RawComp());
          keep(chain10RawComp());
        }
      }),
      bench(`recomputation & cache: single level (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          source.value++;
          keep(singleComputed.value); // Recompute
          keep(singleComputed.value); // Cache hit
        }
      }),
      bench(`recomputation & cache (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          source.value++;
          keep(chain10.value); // Recompute
          keep(chain10.value); // Cache hit
        }
      }),
      microBenchOptions
    );
  });
});

describe('Computeds: Read Methods (.value vs .peek())', () => {
  test('read methods comparison', async ({ bench }) => {
    const someAtom = atom(42);
    const computedInstance = computed(() => someAtom.value + 1);
    let unsubscribeCallback: () => void;
    const rawFn = () => 43;

    const readCases = [
      { name: 'baseline: plain function call', read: () => rawFn() },
      { name: 'computed.value read (active)', read: () => computedInstance.value },
      { name: 'computed.peek() read (active)', read: () => computedInstance.peek() },
    ];

    await bench.compare(
      ...readCases.map(({ name, read }) =>
        bench(
          `${name} (x${REPEATS})`,
          {
            beforeAll: () => {
              unsubscribeCallback = computedInstance.subscribe(() => {});
            },
            afterAll: () => {
              unsubscribeCallback();
            },
          },
          () => {
            let sum = 0;
            for (let i = 0; i < REPEATS; i++) sum += read();
            keep(sum);
          }
        )
      ),
      microBenchOptions
    );
  });
});

describe('Computeds: Asynchronous Flows', () => {
  test('asynchronous flow comparison', async ({ bench }) => {
    let resolvedAsync: any;
    let resolvedUnsub: () => void;
    let asyncUnsub: () => void;

    await bench.compare(
      bench(`creation: async computed (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          const computedInstance = computed(async () => 42, { pendingValue: 0 });
          keep(computedInstance);
          computedInstance.dispose();
        }
      }),
      bench(
        `read: resolved value & state (x${REPEATS})`,
        {
          beforeAll: () => {
            resolvedAsync = computed(async () => 42, { pendingValue: 0 });
            resolvedUnsub = resolvedAsync.subscribe(() => {});
            resolvedAsync.value; // trigger evaluation
          },
          afterAll: () => {
            resolvedUnsub();
            resolvedAsync.dispose();
          },
        },
        () => {
          for (let i = 0; i < REPEATS; i++) {
            keep(resolvedAsync.value);
            keep(resolvedAsync.state);
          }
        }
      ),
      bench('resolution: promise resolving lifecycle', async () => {
        let resolve!: (value: number) => void;
        const promise = new Promise<number>((r) => {
          resolve = r;
        });
        const computedInstance = computed(() => promise, { pendingValue: 0 });
        asyncUnsub = computedInstance.subscribe(() => {});

        try {
          keep(computedInstance.value); // trigger calculation, transitions to pending
          resolve(42);

          await promise; // wait for promise to settle
          await Promise.resolve(); // wait for computed microtask to resolve
          keep(computedInstance.value); // read resolved value
        } finally {
          asyncUnsub();
          computedInstance.dispose();
        }
      }),
      microBenchOptions
    );
  });
});

// ============================================================================
// 4. Effects
// ============================================================================

describe('Effects: Life-cycle & Propagation', () => {
  test('lifecycle comparison', async ({ bench }) => {
    const lifecycleAtom = atom(0);
    const lifecycleFn = () => keep(lifecycleAtom.value);

    await bench.compare(
      bench(`baseline: listener registration and removal (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          const listeners = new Set<() => void>();
          const listener = () => {};
          listeners.add(listener);
          listeners.delete(listener);
        }
      }),
      bench(`creation & disposal (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          const effectInstance = effect(lifecycleFn, benchEffectOptions);
          effectInstance.dispose();
        }
      }),
      microBenchOptions
    );
  });

  test('propagation and cleanups comparison', async ({ bench }) => {
    const rawListeners: (() => void)[] = [];
    const rawTrigger = {
      _value: 0,
      get value() {
        return this._value;
      },
      set value(value) {
        this._value = value;
        for (const listener of rawListeners) listener();
      },
    };
    const rawComp = () => rawTrigger.value * 2;
    let rawVal = 0;
    rawListeners.push(() => {
      rawVal = rawComp();
    });

    const trigger = atom(0);
    const comp = computed(() => trigger.value * 2);
    let executionValue = 0;
    let activeEffect: any;

    await bench.compare(
      bench(`baseline: raw callback propagation (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          rawTrigger.value++;
        }
        keep(rawVal);
      }),
      bench(
        `propagation: atom → computed → effect (x${REPEATS})`,
        {
          beforeAll: () => {
            activeEffect = effect(() => {
              executionValue = comp.value;
            }, benchEffectOptions);
          },
          afterAll: () => {
            activeEffect.dispose();
          },
        },
        () => {
          for (let i = 0; i < REPEATS; i++) {
            trigger.value++;
          }
          keep(executionValue);
        }
      ),
      bench(`cleanup execution (x${REPEATS})`, () => {
        let cleaned = 0;
        const someAtom = atom(0);
        const effectInstance = effect(() => {
          keep(someAtom.value);
          return () => {
            cleaned++;
          };
        }, benchEffectOptions);

        for (let i = 0; i < REPEATS; i++) someAtom.value++;
        effectInstance.dispose();
        keep(cleaned);
      }),
      microBenchOptions
    );
  });
});

describe('Subscribe / Unsubscribe Hotpath', () => {
  test('subscribe and unsubscribe comparison', async ({ bench }) => {
    const someAtom = atom(0);
    const computedInstance = computed(() => someAtom.value * 2);
    const callbackSet = new Set<() => void>();

    const subCases = [
      {
        name: 'baseline: Set add + delete',
        run: () => {
          const callback = () => {};
          callbackSet.add(callback);
          callbackSet.delete(callback);
        },
      },
      {
        name: 'atom.subscribe + unsubscribe',
        run: () => {
          const unsubscribeCallback = someAtom.subscribe(() => {});
          unsubscribeCallback();
        },
      },
      {
        name: 'computed.subscribe + unsubscribe',
        run: () => {
          const unsubscribeCallback = computedInstance.subscribe(() => {});
          unsubscribeCallback();
        },
      },
    ];

    await bench.compare(
      ...subCases.map(({ name, run }) =>
        bench(`${name} (x${REPEATS})`, () => {
          for (let i = 0; i < REPEATS; i++) run();
        })
      ),
      microBenchOptions
    );
  });
});

// ============================================================================
// 5. Type Guards
// ============================================================================

describe('Type Guards: isAtom / isComputed', () => {
  const someAtom = atom(0);
  const computedInstance = computed(() => someAtom.value);
  const effectMock = { [BRAND]: BrandFlags.Effect };
  // Mix of valid and invalid targets to test polymorphic IC behavior
  const polymorphicTargets = [someAtom, computedInstance, effectMock, 0, 'str', null, {}, []];

  const guardCases = [
    {
      name: 'baseline: basic property check',
      check: (target: any) =>
        target !== null &&
        (typeof target === 'object' || typeof target === 'function') &&
        target[BRAND] !== undefined,
    },
    { name: 'isAtom checks', check: isAtom },
    { name: 'isComputed checks', check: isComputed },
  ];

  test('guard checks comparison (polymorphic)', async ({ bench }) => {
    await bench.compare(
      ...guardCases.map(({ name, check }) =>
        bench(`${name} (x${REPEATS * polymorphicTargets.length})`, () => {
          for (let i = 0; i < REPEATS; i++) {
            for (const target of polymorphicTargets) keep(check(target));
          }
        })
      ),
      microBenchOptions
    );
  });
});

describe('Type Guards: isPromise', () => {
  const promise = Promise.resolve();
  const thenable = { then: () => {} };
  const emptyObject = {};

  const rawInputs = [promise, thenable, emptyObject, null, undefined];
  const mixedInputs = Array.from({ length: REPEATS }, (_, i) => rawInputs[i % rawInputs.length]);

  test('isPromise checks comparison', async ({ bench }) => {
    await bench.compare(
      bench(`isPromise: native promise (monomorphic, x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          keep(isPromise(promise));
        }
      }),
      bench(`isPromise: thenable (monomorphic, x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          keep(isPromise(thenable));
        }
      }),
      bench(`isPromise: object (monomorphic, x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          keep(isPromise(emptyObject));
        }
      }),
      bench(`isPromise: mixed data (polymorphic, x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          keep(isPromise(mixedInputs[i]));
        }
      }),
      microBenchOptions
    );
  });
});

// ============================================================================
// 6. Lenses
// ============================================================================

describe('Lenses: Structural Access', () => {
  test('read cases comparison', async ({ bench }) => {
    const plainSource = { a: { b: { c: 1 } } };
    const source = atom({ a: { b: { c: 1 } } });
    const lens = atomLens(source, 'a.b.c');
    const computedInstance = computed(() => source.value.a.b.c);
    let computedUnsubscribe: () => void;

    const readCases = [
      { name: 'baseline: raw nested object read', read: () => plainSource.a.b.c, active: false },
      { name: 'read: lens', read: () => lens.value, active: false },
      { name: 'read: computed active', read: () => computedInstance.value, active: true },
      { name: 'read: direct object access', read: () => source.value.a.b.c, active: false },
    ];

    await bench.compare(
      ...readCases.map(({ name, read, active }) =>
        bench(
          `${name} (x${REPEATS})`,
          active
            ? {
                beforeAll: () => {
                  computedUnsubscribe = computedInstance.subscribe(() => {});
                },
                afterAll: () => {
                  computedUnsubscribe();
                },
              }
            : {},
          () => {
            for (let i = 0; i < REPEATS; i++) keep(read());
          }
        )
      ),
      microBenchOptions
    );
  });

  test('write cases comparison', async ({ bench }) => {
    const plainSource = { a: { b: { c: 1 } } };
    const source = atom({ a: { b: { c: 1 } } });
    const lens = atomLens(source, 'a.b.c');

    const writeCases = [
      {
        name: 'baseline: raw nested object write',
        write: (i: number) => {
          plainSource.a.b.c = i;
        },
      },
      {
        name: 'write: lens',
        write: (i: number) => {
          lens.value = i;
        },
      },
      {
        name: 'write: manual spread',
        write: (i: number) => {
          source.value = {
            ...source.value,
            a: { ...source.value.a, b: { ...source.value.a.b, c: i } },
          };
        },
      },
    ];

    await bench.compare(
      ...writeCases.map(({ name, write }) =>
        bench(`${name} (x${REPEATS})`, () => {
          for (let i = 0; i < REPEATS; i++) write(i);
        })
      ),
      microBenchOptions
    );
  });

  test('composition and scaling', async ({ bench }) => {
    const sharedSource = atom({ x: { y: 1 } });
    const parentLens = atomLens(sharedSource, 'x');
    const composed = atomLens(parentLens, 'y');
    let manyLensesUnsub: (() => void)[] = [];
    let value = 0;

    await bench(
      `composition & scaling (100 active lenses, x${REPEATS})`,
      {
        beforeAll: () => {
          manyLensesUnsub = Array.from({ length: 100 }, () => {
            const lensInstance = atomLens(sharedSource, 'x.y');
            return lensInstance.subscribe(() => {});
          });
        },
        afterAll: () => {
          for (const unsubscribeCallback of manyLensesUnsub) unsubscribeCallback();
          manyLensesUnsub = [];
        },
      },
      () => {
        for (let i = 0; i < REPEATS; i++) {
          sharedSource.value = { x: { y: ++value } };
          keep(composed.value);
        }
      }
    ).run(microBenchOptions);
  });

  test('pull early-cutoff on unrelated sibling write', async ({ bench }) => {
    const state = atom({ target: 1, sibling: 0 });
    const targetLens = atomLens(state, 'target');
    let siblingCounter = 0;

    const directComputed = computed(() => {
      let acc = 0;
      const v = state.value.target;
      for (let i = 0; i < 100; i++) acc += v;
      return acc;
    });

    const lensComputed = computed(() => {
      let acc = 0;
      const v = targetLens.value;
      for (let i = 0; i < 100; i++) acc += v;
      return acc;
    });

    // Warm up both computed graphs
    keep(directComputed.value);
    keep(lensComputed.value);

    await bench.compare(
      bench(`pull: direct root.value.target (recomputes on sibling write, x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          state.value = { ...state.value, sibling: ++siblingCounter };
          keep(directComputed.value);
        }
      }),
      bench(`pull: lens.value (early cutoff on sibling write, x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          state.value = { ...state.value, sibling: ++siblingCounter };
          keep(lensComputed.value);
        }
      }),
      microBenchOptions
    );
  });
});

// ============================================================================
// 7. Scheduler
// ============================================================================

describe('Scheduler: aeNextTick', () => {
  test('parallel microtask comparison', async ({ bench }) => {
    const promises = new Array<Promise<void>>(REPEATS);

    const asyncParallelCases = [
      {
        name: `baseline: schedule ${REPEATS} native microtasks`,
        schedule: () => Promise.resolve(),
      },
      { name: `schedule ${REPEATS} microtasks`, schedule: () => aeNextTick() },
    ];

    await bench.compare(
      ...asyncParallelCases.map(({ name, schedule }) =>
        bench(`${name} (parallel)`, async () => {
          for (let i = 0; i < REPEATS; i++) {
            promises[i] = schedule();
          }
          await Promise.all(promises);
        })
      ),
      asyncParallelBenchOptions
    );
  });
});

describe('Scheduler: untracked context', () => {
  test('untracked context comparison', async ({ bench }) => {
    const someAtom = atom(0);
    // Pre-creating computed avoids creation/disposal overhead in the hot path
    const computedInstance = computed(() => {
      let sum = 0;
      for (let i = 0; i < REPEATS; i++) sum += someAtom.value;
      return sum;
    });

    await bench.compare(
      bench(`tracked read inside computed (x${REPEATS})`, () => {
        someAtom.value++; // Force re-computation
        keep(computedInstance.value);
      }),
      bench(`untracked(() => read) (x${REPEATS})`, () => {
        let sum = 0;
        untracked(() => {
          for (let i = 0; i < REPEATS; i++) sum += someAtom.value;
        });
        keep(sum);
      }),
      bench(`peek() read — no context (x${REPEATS})`, () => {
        let sum = 0;
        for (let i = 0; i < REPEATS; i++) sum += someAtom.peek();
        keep(sum);
      }),
      microBenchOptions
    );
  });
});

// ============================================================================
// 8. Stress Tests
// ============================================================================

describe('Stress Tests: Extreme Scale (1000)', () => {
  test('extreme scale propagation comparison', async ({ bench }) => {
    // 1 to 1 (Depth 1000)
    const depthSource = atom(0);
    const depthTarget = buildComputedChain(depthSource, 1001);
    keep(depthTarget.value); // Initial computation

    // 1 to N (Fan Out 1000)
    const fanOut1000Source = atom(0);
    const fanOut1000Targets = Array.from({ length: 1000 }, () =>
      computed(() => fanOut1000Source.value)
    );
    for (const target of fanOut1000Targets) keep(target.value); // Initial computation

    // N to 1 (Fan In 1000)
    const fanIn1000Sources = Array.from({ length: 1000 }, (_, index) => atom(index));
    const fanIn1000Target = computed(() =>
      fanIn1000Sources.reduce((sum, sourceAtom) => sum + sourceAtom.value, 0)
    );
    keep(fanIn1000Target.value); // Initial computation
    const firstSource = fanIn1000Sources[0] ?? atom(0);

    // Dynamic Diamond (1 → 100 → 100 → 1)
    const diamondSource = atom(0);
    const diamondMidA = Array.from({ length: 100 }, (_, i) =>
      computed(() => diamondSource.value + i)
    );
    const diamondMidB = diamondMidA.map((prev, i) =>
      computed(() => prev.value * (i % 2 === 0 ? 2 : 3))
    );
    const diamondSink = computed(() => diamondMidB.reduce((sum, node) => sum + node.value, 0));
    keep(diamondSink.value);

    // Dynamic Re-wiring (Conditional dynamic branch switching under load)
    const toggle = atom(true);
    const branchASources = Array.from({ length: 50 }, (_, i) => atom(i));
    const branchBSources = Array.from({ length: 50 }, (_, i) => atom(i * 2));
    const branchA = computed(() => branchASources.reduce((sum, a) => sum + a.value, 0));
    const branchB = computed(() => branchBSources.reduce((sum, b) => sum + b.value, 0));
    const dynamicConsumer = computed(() => (toggle.value ? branchA.value : branchB.value));
    keep(dynamicConsumer.value);

    await bench.compare(
      bench('1 to 1 propagation (Depth 1000)', () => {
        depthSource.value++;
        keep(depthTarget.value);
      }),
      bench('1 to N propagation (Fan Out 1000)', () => {
        fanOut1000Source.value++;
        for (const target of fanOut1000Targets) {
          keep(target.value);
        }
      }),
      bench('N to 1 propagation (Fan In 1000)', () => {
        firstSource.value++;
        keep(fanIn1000Target.value);
      }),
      bench('Dynamic Diamond (1 → 100 → 100 → 1)', () => {
        diamondSource.value++;
        keep(diamondSink.value);
      }),
      bench('Dynamic Re-wiring (Branch switch + leaf update)', () => {
        toggle.value = !toggle.value;
        if (toggle.value) {
          const target = branchASources[0];
          if (target) target.value++;
        } else {
          const target = branchBSources[0];
          if (target) target.value++;
        }
        keep(dynamicConsumer.value);
      }),
      microBenchOptions
    );
  });
});

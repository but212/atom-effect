/**
 * @fileoverview Cold-start vs Steady-state benchmarks
 * @description Separates first-run overhead from JIT-warm cached performance.
 * coldBenchOptions sets warmupIterations: 0 to capture genuine cold cost.
 * Vanilla baselines are included for each axis.
 */

import { describe, test } from 'vitest';
import { atom, computed, effect } from '../../dist';
import {
  benchEffectOptions,
  coldBenchOptions,
  keep,
  microBenchOptions,
  REPEATS,
} from '../utils/setup.js';

const _benchEffectOptions = benchEffectOptions;

describe('Cold Start: First Evaluation', () => {
  test('cold start evaluation comparison', async ({ bench }) => {
    await bench.compare(
      bench(`[Vanilla] object allocation (baseline) (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          keep({ value: i });
        }
      }),
      bench(`[Atom] creation + first .value read (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          const someAtom = atom(i);
          keep(someAtom.value);
        }
      }),
      bench(`[Vanilla] function call (computed baseline) (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          keep(((value: number) => value * 2)(i));
        }
      }),
      bench(`[Atom] lazy computed creation + first eval (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          const someAtom = atom(i);
          const computedInstance = computed(() => someAtom.value * 2, { lazy: true });
          keep(computedInstance.value);
        }
      }),
      bench(`[Atom] eager computed creation + first eval (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          const someAtom = atom(i);
          const computedInstance = computed(() => someAtom.value * 2, { lazy: false });
          keep(computedInstance.value);
        }
      }),
      bench(`[Atom] effect creation + first run + dispose (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) {
          const someAtom = atom(i);
          const effectInstance = effect(() => keep(someAtom.value), _benchEffectOptions);
          effectInstance.dispose();
        }
      }),
      coldBenchOptions
    );
  });
});

describe('Steady State: Repeated Operations', () => {
  test('steady state comparison', async ({ bench }) => {
    const warmAtom = atom(0);
    const warmComputed = computed(() => warmAtom.value * 2);
    let warmSink = 0;
    const effectInstance = effect(() => {
      warmSink = warmComputed.value;
    }, _benchEffectOptions);

    try {
      await bench.compare(
        bench(`[Vanilla] variable write + read (x${REPEATS})`, () => {
          for (let i = 0; i < REPEATS; i++) {
            let x = 0;
            x = i * 2;
            keep(x);
          }
        }),
        bench(`[Atom] atom write + computed propagation (x${REPEATS})`, () => {
          for (let i = 0; i < REPEATS; i++) {
            warmAtom.value = i;
            keep(warmComputed.value);
            keep(warmSink);
          }
        }),
        bench(`[Atom] atom read only — warm cache (x${REPEATS})`, () => {
          for (let i = 0; i < REPEATS; i++) {
            keep(warmAtom.value);
          }
        }),
        bench(`[Atom] computed read only — warm cache hit (x${REPEATS})`, () => {
          for (let i = 0; i < REPEATS; i++) {
            keep(warmComputed.value);
          }
        }),
        microBenchOptions
      );
    } finally {
      effectInstance.dispose();
    }
  });
});

describe('Warm Cache: Computed & Effect', () => {
  test('warm computed cache comparison', async ({ bench }) => {
    const sharedSource = atom(0);
    const cachedComputed = computed(() => sharedSource.value * 3);

    const missSource = atom(0);
    const missComputed = computed(() => missSource.value * 3);
    const unsubMiss = missComputed.subscribe(() => {}); // activate

    try {
      await bench.compare(
        bench(`[Warm] reuse computed — cache hit (source unchanged) (x${REPEATS})`, () => {
          for (let i = 0; i < REPEATS; i++) {
            keep(cachedComputed.value);
          }
        }),
        bench(`[Warm] reuse computed — cache miss (source changed) (x${REPEATS})`, () => {
          for (let i = 0; i < REPEATS; i++) {
            missSource.value = missSource.peek() === 0 ? 1 : 0;
            keep(missComputed.value);
          }
        }),
        microBenchOptions
      );
    } finally {
      unsubMiss();
    }
  });

  test('warm effect repeated trigger', async ({ bench }) => {
    const source = atom(0);
    const warmEffect = effect(() => keep(source.value), _benchEffectOptions);
    keep(warmEffect); // prevent DCE

    try {
      await bench(`[Warm] effect repeated trigger (x${REPEATS})`, () => {
        for (let i = 0; i < REPEATS; i++) source.value = i;
      }).run(microBenchOptions);
    } finally {
      warmEffect.dispose();
    }
  });
});

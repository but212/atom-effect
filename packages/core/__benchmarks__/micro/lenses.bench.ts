/**
 * @fileoverview Micro-benchmarks for atom-effect core Lens API
 * @description Standardized performance metrics for lens read/write operations and composition scaling.
 */

import { describe, test } from 'vitest';
import { atom, atomLens, computed } from '../../dist';
import { keep, microBenchOptions, REPEATS } from '../utils/setup.js';

const repeats = REPEATS;
const _keep = keep;
const _atom = atom;
const _atomLens = atomLens;
const _computed = computed;

describe('Lenses: Structural Access', () => {
  test('read cases comparison', async ({ bench }) => {
    const plainSource = { a: { b: { c: 1 } } };
    const source = _atom({ a: { b: { c: 1 } } });
    const lens = _atomLens(source, 'a.b.c');
    const computedInstance = _computed(() => source.value.a.b.c);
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
          `${name} (x${repeats})`,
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
            for (let i = 0; i < repeats; i++) _keep(read());
          }
        )
      ),
      microBenchOptions
    );
  });

  test('write cases comparison', async ({ bench }) => {
    const plainSource = { a: { b: { c: 1 } } };
    const source = _atom({ a: { b: { c: 1 } } });
    const lens = _atomLens(source, 'a.b.c');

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
        bench(`${name} (x${repeats})`, () => {
          for (let i = 0; i < repeats; i++) write(i);
        })
      ),
      microBenchOptions
    );
  });

  test('composition and scaling', async ({ bench }) => {
    const sharedSource = _atom({ x: { y: 1 } });
    const parentLens = _atomLens(sharedSource, 'x');
    const composed = _atomLens(parentLens, 'y');
    let manyLensesUnsub: (() => void)[] = [];
    let value = 0;

    await bench(
      `composition & scaling (100 active lenses, x${repeats})`,
      {
        beforeAll: () => {
          manyLensesUnsub = Array.from({ length: 100 }, () => {
            const lensInstance = _atomLens(sharedSource, 'x.y');
            return lensInstance.subscribe(() => {});
          });
        },
        afterAll: () => {
          for (const unsubscribeCallback of manyLensesUnsub) unsubscribeCallback();
          manyLensesUnsub = [];
        },
      },
      () => {
        for (let i = 0; i < repeats; i++) {
          sharedSource.value = { x: { y: ++value } };
          _keep(composed.value);
        }
      }
    ).run(microBenchOptions);
  });

  test('pull early-cutoff on unrelated sibling write', async ({ bench }) => {
    const state = _atom({ target: 1, sibling: 0 });
    const targetLens = _atomLens(state, 'target');
    let siblingCounter = 0;

    const directComputed = _computed(() => {
      let acc = 0;
      const v = state.value.target;
      for (let i = 0; i < 100; i++) acc += v;
      return acc;
    });

    const lensComputed = _computed(() => {
      let acc = 0;
      const v = targetLens.value;
      for (let i = 0; i < 100; i++) acc += v;
      return acc;
    });

    // Warm up both computed graphs
    _keep(directComputed.value);
    _keep(lensComputed.value);

    await bench.compare(
      bench(`pull: direct root.value.target (recomputes on sibling write, x${repeats})`, () => {
        for (let i = 0; i < repeats; i++) {
          state.value = { ...state.value, sibling: ++siblingCounter };
          _keep(directComputed.value);
        }
      }),
      bench(`pull: lens.value (early cutoff on sibling write, x${repeats})`, () => {
        for (let i = 0; i < repeats; i++) {
          state.value = { ...state.value, sibling: ++siblingCounter };
          _keep(lensComputed.value);
        }
      }),
      microBenchOptions
    );
  });
});

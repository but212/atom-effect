/**
 * @fileoverview Micro-benchmarks for atom-effect core type guards
 * @description Standardized performance metrics for isAtom, isComputed, and isPromise checks across monomorphic and polymorphic call sites.
 */

import { describe, test } from 'vitest';
import { atom, BRAND, BrandFlags, computed, isAtom, isComputed, isPromise } from '../../dist';
import { keep, microBenchOptions, REPEATS } from '../utils/setup.js';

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

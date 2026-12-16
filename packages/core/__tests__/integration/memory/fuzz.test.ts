/**
 * @fileoverview Deterministic Fuzz Testing
 * @description Generates random dependency graphs and mutations to find edge cases.
 * deterministically seeded for reproducibility.
 */

import { describe, expect, it } from 'vitest';
import {
  aeNextTick,
  atom,
  batch,
  type ComputedAtom,
  computed,
  effect,
  type WritableAtom,
} from '@/index';

// Simple seeded PRNG (sfc32) for reproducible fuzz tests
function seededRandom(seed: number): () => number {
  let a = 13971 ^ seed;
  let b = 9461;
  let c = 40503;
  let d = 2654435769;

  return () => {
    a |= 0;
    b |= 0;
    c |= 0;
    d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

function buildGraph(randomGenerator: () => number, atomCount = 5, computedCount = 20) {
  const atoms: WritableAtom<number>[] = [];
  const computeds: ComputedAtom<number>[] = [];
  const allNodes: (WritableAtom<number> | ComputedAtom<number>)[] = [];
  const depMap: (WritableAtom<number> | ComputedAtom<number>)[][] = [];

  for (let i = 0; i < atomCount; i++) {
    const someAtom = atom(i);
    atoms.push(someAtom);
    allNodes.push(someAtom);
  }

  for (let i = 0; i < computedCount; i++) {
    const numDeps = Math.floor(randomGenerator() * 3) + 1;
    const deps: (WritableAtom<number> | ComputedAtom<number>)[] = [];
    for (let j = 0; j < numDeps; j++) {
      const dependency = allNodes[Math.floor(randomGenerator() * allNodes.length)];
      if (dependency) deps.push(dependency);
    }
    depMap.push(deps);
    const computedInstance = computed(() =>
      deps.reduce((sum, dependency) => sum + dependency.value, 0)
    );
    computeds.push(computedInstance);
    allNodes.push(computedInstance);
  }

  return { atoms, computeds, depMap };
}

describe('Fuzz Testing (Deterministic)', () => {
  it.each([
    { mode: 'single', seed: 12345, iterations: 100, computedCount: 20 },
    { mode: 'batch', seed: 77777, iterations: 30, computedCount: 10 },
    { mode: 'invalidate', seed: 54321, iterations: 30, computedCount: 10 },
  ] as const)(
    'maintains consistent dependency sums across $mode mutations',
    ({ mode, seed, iterations, computedCount }) => {
      const randomGenerator = seededRandom(seed);
      const { atoms, computeds, depMap } = buildGraph(randomGenerator, 5, computedCount);

      for (let i = 0; i < iterations; i++) {
        if (mode === 'batch') {
          batch(() => {
            for (const someAtom of atoms) {
              someAtom.value = Math.floor(randomGenerator() * 100);
            }
          });
          for (let idx = 0; idx < computeds.length; idx++) {
            const expected = depMap[idx]?.reduce((sum, dep) => sum + dep.value, 0);
            expect(computeds[idx]?.value).toBe(expected);
          }
        } else {
          const targetAtom = atoms[Math.floor(randomGenerator() * atoms.length)];
          if (targetAtom) targetAtom.value = Math.floor(randomGenerator() * 100);

          const idx = Math.floor(randomGenerator() * computeds.length);
          const computedInstance = computeds[idx];
          if (computedInstance) {
            if (mode === 'invalidate') computedInstance.invalidate();
            const expected = depMap[idx]?.reduce((sum, dep) => sum + dep.value, 0);
            expect(computedInstance.value).toBe(expected);
          }
        }
      }
    }
  );

  it('effects observe the settled value of every computed after batched mutations', async () => {
    const randomGenerator = seededRandom(24680);
    const { atoms, computeds } = buildGraph(randomGenerator, 5, 10);

    const observed = computeds.map(() => Number.NaN);
    const effects = computeds.map((computedInstance, idx) =>
      effect(() => {
        observed[idx] = computedInstance.value;
      })
    );

    try {
      for (let i = 0; i < 20; i++) {
        batch(() => {
          for (const someAtom of atoms) {
            someAtom.value = Math.floor(randomGenerator() * 100);
          }
        });
        await aeNextTick();

        for (let idx = 0; idx < computeds.length; idx++) {
          expect(observed[idx]).toBe(computeds[idx]?.value);
        }
      }
    } finally {
      for (const fx of effects) fx.dispose();
    }
  });
});

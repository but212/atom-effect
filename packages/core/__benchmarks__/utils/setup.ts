/**
 * @fileoverview Benchmark setup utilities and configuration
 * @description Common utilities for benchmarking with Vitest and Tinybench
 */

import type { BenchRunOptions as BenchOptions } from 'vitest';
import { computed, effect, runtimeDebug } from '../../dist/';

/**
 * Benchmark configuration and diagnostic overrides.
 *
 * Logic: Disable infinite loop detection in benchmarks.
 * Why: Benchmarks intentionally update reactive nodes thousands of times in a
 * single task to measure performance, which would otherwise trigger the
 * infinite loop protection threshold (default: 100).
 */
if (runtimeDebug) {
  runtimeDebug.shouldWarnInfiniteLoop = false;
}

export const REPEATS = 100;

/**
 * Standard benchmark options for micro-benchmarks
 * - Warmup ensures JIT compilation optimizations
 * - Higher iterations for statistical significance
 */
export const microBenchOptions: BenchOptions = {
  time: 1500, // 1.5 seconds per benchmark
  iterations: 2000, // Minimum 2000 iterations
  warmupTime: 200, // 200ms warmup for JIT optimization
  warmupIterations: 20,
};

/**
 * Standard benchmark options for macro-benchmarks
 * - Longer time for complex scenarios
 * - Fewer iterations due to higher operation cost
 */
export const macroBenchOptions: BenchOptions = {
  time: 500, // 0.5 seconds per benchmark
  iterations: 25, // Increased from 10 for better reliability
  warmupTime: 100, // 100ms warmup
  warmupIterations: 3,
};

/**
 * Memory stress test options
 * - Longer duration to observe GC behavior
 * - Fewer iterations to avoid system stress
 */
export const memoryBenchOptions: BenchOptions = {
  time: 1000, // 1 second per benchmark
  iterations: 20, // Minimum 20 iterations
  warmupTime: 200, // 200ms warmup
  warmupIterations: 2,
};

/**
 * Options for Effect to disable infinite loop detection in benchmarks
 */
export const benchEffectOptions = {
  maxExecutionsPerSecond: Infinity,
  maxExecutionsPerFlush: Infinity,
};

// Warmup disabled and low iteration budget to limit JIT warming
export const coldBenchOptions: BenchOptions = {
  time: 50,
  iterations: 10,
  warmupTime: 0,
  warmupIterations: 0,
};

/**
 * Options for parallel async microtask benchmarks
 */
export const asyncParallelBenchOptions: BenchOptions = {
  time: 1500,
  iterations: 100,
  warmupTime: 200,
  warmupIterations: 5,
};

export let sink: unknown;

/**
 * Prevents Dead Code Elimination (DCE) by assigning the value to a sink.
 * Use this in benchmarks for values that aren't otherwise consumed.
 */
export function keep(value: unknown): void {
  sink = value;
  if (Date.now() < 0) {
    console.log(sink);
  }
}

/**
 * Creates beforeAll/afterAll hooks that attach an effect reading each atom's value.
 */
export function createActiveEffectHooks(atoms: readonly { readonly value: unknown }[]) {
  let activeEffects: Array<{ dispose(): void }> = [];
  return {
    beforeAll: () => {
      activeEffects = atoms.map((someAtom) =>
        effect(() => keep(someAtom.value), benchEffectOptions)
      );
    },
    afterAll: () => {
      for (const effectInstance of activeEffects) effectInstance.dispose();
      activeEffects = [];
    },
  };
}

/**
 * Builds a linear computed chain of the given depth over a numeric source.
 */
export function buildComputedChain(source: { readonly value: number }, depth: number) {
  let current = computed(() => source.value);
  for (let i = 1; i < depth; i++) {
    const previousComputed = current;
    current = computed(() => previousComputed.value + 1);
  }
  return current;
}

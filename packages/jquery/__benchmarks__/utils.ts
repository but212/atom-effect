/**
 * @fileoverview Benchmark setup utilities for jQuery bindings
 * @description Common utilities, DOM helpers, and benchmark options.
 */

import $ from 'jquery';
import type { BenchRunOptions as BenchOptions } from 'vitest';

/**
 * Standard benchmark options for micro-benchmarks
 * Reduced iterations vs core since DOM creation/teardown per iteration is expensive in browser mode
 */
export const microBenchOptions: BenchOptions = {
  time: 1000,
  iterations: 200,
  warmupIterations: 5,
};

/**
 * Standard benchmark options for macro-benchmarks
 */
export const macroBenchOptions: BenchOptions = {
  time: 1500,
  iterations: 50,
  warmupIterations: 3,
};

/**
 * Creates a fresh container element attached to document.body.
 */
export const createContainer = (): JQuery => {
  const element = document.createElement('div');
  element.className = 'bench-root';
  document.body.appendChild(element);
  return $(element);
};

/**
 * Wraps a benchmark function to automatically handle container creation and cleanup.
 */
export const withContainer = (benchmarkFunction: ($container: JQuery) => void | Promise<void>) => {
  return () => {
    const $container = createContainer();
    try {
      const result = benchmarkFunction($container);
      if (result instanceof Promise) {
        return result.finally(() => $container.atomUnbind().remove());
      }
      $container.atomUnbind().remove();
    } catch (error) {
      $container.atomUnbind().remove();
      throw error;
    }
  };
};

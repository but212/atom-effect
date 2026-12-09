/**
 * @fileoverview Benchmark setup utilities for jQuery bindings
 * @description Common utilities, DOM helpers, and benchmark options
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
 * Cleans up a container: unbinds all atom bindings and removes from DOM.
 */
export const cleanupContainer = ($container: JQuery): void => {
  $container.atomUnbind().remove();
};

/**
 * Builds a breadth-first DOM tree of `<div>` elements under `container`.
 */
export const buildDeepTree = (
  container: HTMLElement,
  depth: number,
  breadth: number,
  onNode?: (node: HTMLElement, depthIndex: number, breadthIndex: number) => void
): void => {
  let currentLevel: HTMLElement[] = [container];
  for (let depthIndex = 0; depthIndex < depth; depthIndex++) {
    const nextLevel: HTMLElement[] = [];
    for (const parent of currentLevel) {
      for (let breadthIndex = 0; breadthIndex < breadth; breadthIndex++) {
        const child = parent.appendChild(document.createElement('div'));
        nextLevel.push(child);
        onNode?.(child, depthIndex, breadthIndex);
      }
    }
    currentLevel = nextLevel;
  }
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
        return result.finally(() => cleanupContainer($container));
      }
      cleanupContainer($container);
    } catch (error) {
      cleanupContainer($container);
      throw error;
    }
  };
};

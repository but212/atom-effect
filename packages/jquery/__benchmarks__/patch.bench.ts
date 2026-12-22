/**
 * @fileoverview Micro-benchmarks for jQuery method override overhead (initAEJ patch mode).
 * @description Isolated in its own file because initAEJ mutates global jQuery prototype methods.
 */

import { afterAll, describe, test } from 'vitest';
import $, { initAEJ } from '../dist';
import { microBenchOptions, withContainer } from './utils';

describe('Patch: jQuery method overrides overhead', () => {
  const cases = [
    {
      name: 'text() - Patch disabled (Native jQuery, 1000 calls)',
      patch: false,
      benchmarkAction: ($element: JQuery) => {
        for (let i = 0; i < 1000; i++) $element.text(`value-${i}`);
      },
    },
    {
      name: 'text() - Patch enabled (Reactive jQuery, 1000 calls)',
      patch: true,
      benchmarkAction: ($element: JQuery) => {
        for (let i = 0; i < 1000; i++) $element.text(`value-${i}`);
      },
    },
    {
      name: 'html() - Patch disabled (Native jQuery, 1000 calls)',
      patch: false,
      html: true,
      benchmarkAction: ($element: JQuery) => {
        for (let i = 0; i < 1000; i++) $element.html(`<span>value-${i}</span>`);
      },
    },
    {
      name: 'html() - Patch enabled (Reactive jQuery, 1000 calls)',
      patch: true,
      html: true,
      benchmarkAction: ($element: JQuery) => {
        for (let i = 0; i < 1000; i++) $element.html(`<span>value-${i}</span>`);
      },
    },
  ];

  let currentPatch: boolean | undefined;

  afterAll(() => {
    initAEJ();
  });

  test('patch comparison', async ({ bench }) => {
    await bench.compare(
      ...cases.map(({ name, patch, html, benchmarkAction }) =>
        bench(
          name,
          withContainer(($container) => {
            if (currentPatch !== patch) {
              currentPatch = patch;
              initAEJ({ patch, autoCleanup: false });
            }
            benchmarkAction($(html ? '<div></div>' : '<span></span>').appendTo($container));
          })
        )
      ),
      microBenchOptions
    );
  });
});

/**
 * @fileoverview Micro-benchmarks for reactive list rendering (atomList).
 */

import { describe, test } from 'vitest';
import $ from '../../dist';
import {
  cleanupContainer,
  createContainer,
  microBenchOptions,
  withContainer,
} from '../utils/setup';

interface ListItem {
  id: number;
  text: string;
}

const listOptions = {
  key: 'id' as const,
  render: (item: ListItem) => `<div class="item">${item.text}</div>`,
};

const makeItems = (count: number, offset = 0): ListItem[] =>
  Array.from({ length: count }, (_, i) => ({
    id: i + 1 + offset,
    text: `Item ${i + 1 + offset}`,
  }));

describe('List Rendering: Initial Render (1000 items)', () => {
  test('list initial render comparison', async ({ bench }) => {
    await bench.compare(
      bench(
        'jQuery: manual render 1000 items',
        withContainer(($container) => {
          const items = makeItems(1000);
          let html = '';
          for (let i = 0; i < 1000; i++) {
            html += `<div class="item">${items[i]?.text}</div>`;
          }
          $container.html(html);
        })
      ),
      bench(
        'atom-effect: atomList render 1000 items',
        withContainer(($container) => {
          const items = $.atom<ListItem[]>(makeItems(1000));
          $container.atomList(items, listOptions);
        })
      ),
      bench(
        'atom-effect: atomList render 1000 items (with bind callback)',
        withContainer(($container) => {
          const items = $.atom<ListItem[]>(makeItems(1000));
          $container.atomList(items, {
            key: 'id',
            render: () => '<div class="item"><span class="label"></span></div>',
            bind: ($element, item: ListItem) => {
              $element.find('.label').atomText($.atom(item.text));
              $element.atomClass('even', $.atom(item.id % 2 === 0));
            },
          });
        })
      ),
      microBenchOptions
    );
  });
});

describe('List Diffing: Isolated Reconciliation (Pre-mounted 1000 items)', () => {
  const baseItems = makeItems(1000);
  const newItems = makeItems(100, 1000);

  const isolatedCases = [
    { name: 'Isolated: Append 100 items', next: [...baseItems, ...newItems] },
    { name: 'Isolated: Prepend 100 items', next: [...newItems, ...baseItems] },
    { name: 'Isolated: Reverse 1000 items', next: [...baseItems].reverse() },
    {
      name: 'Isolated: Filter 500 items',
      next: baseItems.filter((item) => item.id % 2 === 0),
    },
  ];

  test('list diffing isolated (pre-mounted 1000 items)', async ({ bench }) => {
    let $container: JQuery | undefined;
    let list = $.atom(baseItems);

    const mountHooks = {
      beforeAll: () => {
        $container = createContainer();
        list = $.atom(baseItems);
        $container.atomList(list, listOptions);
      },
      afterAll: () => {
        if ($container) {
          cleanupContainer($container);
          $container = undefined;
        }
      },
    };

    await bench.compare(
      bench('Isolated: No-op (Same reference)', mountHooks, () => {
        $.batch(() => {
          list.value = baseItems;
        });
      }),
      ...isolatedCases.map(({ name, next }) =>
        bench(name, mountHooks, () => {
          $.batch(() => {
            list.value = list.peek() === baseItems ? next : baseItems;
          });
        })
      ),
      microBenchOptions
    );
  });
});

describe('List Rendering: Reconciliation (Base 100 items)', () => {
  const base = makeItems(100);
  const reversed = [...base].reverse();
  const oddEvenInterleaved = [
    ...base.filter((_, i) => i % 2 === 1),
    ...base.filter((_, i) => i % 2 === 0),
  ];

  const cases = [
    { name: 'append 10 items', next: [...base, ...makeItems(10, 100)] },
    { name: 'prepend 10 items', next: [...makeItems(10, 100), ...base] },
    {
      name: 'reconciliation: reverse 100 items (deterministic LIS worst-case)',
      next: reversed,
    },
    {
      name: 'reconciliation: odd/even interleave 100 items',
      next: oddEvenInterleaved,
    },
    { name: 'reconciliation: remove 50 items', next: base.slice(0, 50) },
  ];

  test('list reconciliation comparison', async ({ bench }) => {
    await bench.compare(
      ...cases.map(({ name, next }) =>
        bench(
          name,
          withContainer(($container) => {
            const items = $.atom<ListItem[]>(base);
            $container.atomList(items, listOptions);
            items.value = next;
          })
        )
      ),
      microBenchOptions
    );
  });
});

/**
 * @fileoverview Consolidated micro-benchmarks for atom-effect-jquery
 * @description Bindings, list rendering, and component lifecycle.
 */

import { describe, test } from 'vitest';
import $, { cleanup } from '../dist';
import { createContainer, microBenchOptions, withContainer } from './utils';

// ============================================================================
// 1. Bindings (One-way, Two-way, Form, Async)
// ============================================================================

const mountMany = (
  $container: JQuery,
  markup: string,
  count: number,
  bind: ($element: JQuery) => void
): void => {
  for (let i = 0; i < count; i++) {
    bind($(markup).appendTo($container));
  }
};

describe('Bindings: One-way & Baselines', () => {
  test('one-way bindings and baselines comparison', async ({ bench }) => {
    await bench.compare(
      bench(
        'Native: create 100 text nodes',
        withContainer(($container) => {
          const container = $container[0];
          if (!container) return;
          for (let i = 0; i < 100; i++) {
            container.appendChild(document.createElement('span')).textContent = 'hello';
          }
        })
      ),
      bench(
        'jQuery: create 100 text elements',
        withContainer(($container) => {
          for (let i = 0; i < 100; i++) {
            $('<span></span>').appendTo($container).text('hello');
          }
        })
      ),
      bench(
        'atom-effect: create 100 text bindings (atomText)',
        withContainer(($container) => {
          const source = $.atom('hello');
          mountMany($container, '<span></span>', 100, ($el) => $el.atomText(source));
        })
      ),
      bench(
        'atom-effect: create 100 HTML bindings (atomHtml)',
        withContainer(($container) => {
          const source = $.atom('<em>hello</em>');
          mountMany($container, '<div></div>', 100, ($el) => $el.atomHtml(source));
        })
      ),
      bench(
        'Native: update text (100 elements x 50 updates)',
        withContainer(($container) => {
          const container = $container[0];
          if (!container) return;
          const elements = Array.from({ length: 100 }, () =>
            container.appendChild(document.createElement('span'))
          );
          for (let i = 0; i < 50; i++) {
            const value = `update-${i}`;
            for (const element of elements) element.textContent = value;
          }
        })
      ),
      bench(
        'jQuery: update text (100 elements x 50 updates)',
        withContainer(($container) => {
          const elements = Array.from({ length: 100 }, () =>
            $('<span></span>').appendTo($container)
          );
          for (let i = 0; i < 50; i++) {
            const value = `update-${i}`;
            for (const element of elements) element.text(value);
          }
        })
      ),
      bench(
        'atom-effect: update text (100 elements x 50 updates)',
        withContainer(($container) => {
          const source = $.atom('initial');
          mountMany($container, '<span></span>', 100, ($el) => $el.atomText(source));
          for (let i = 0; i < 50; i++) {
            source.value = `update-${i}`;
          }
        })
      ),
      bench(
        'atom-effect: update html (100 elements x 20 updates)',
        withContainer(($container) => {
          const source = $.atom('<em>initial</em>');
          mountMany($container, '<div></div>', 100, ($el) => $el.atomHtml(source));
          for (let i = 0; i < 20; i++) {
            source.value = `<strong>update-${i}</strong>`;
          }
        })
      ),
      bench(
        'atom-effect: toggle class (100 elements x 100 toggles)',
        withContainer(($container) => {
          const condition = $.atom(false);
          mountMany($container, '<div></div>', 100, ($el) => $el.atomClass('active', condition));
          for (let i = 0; i < 100; i++) {
            condition.value = !condition.value;
          }
        })
      ),
      bench(
        'atom-effect: update CSS (100 elements x 50 updates)',
        withContainer(($container) => {
          const width = $.atom(100);
          mountMany($container, '<div></div>', 100, ($el) => $el.atomCss('width', width, 'px'));
          for (let i = 0; i < 50; i++) {
            width.value = 100 + i;
          }
        })
      ),
      bench(
        'atom-effect: toggle visibility (100 elements x 50 toggles)',
        withContainer(($container) => {
          const visible = $.atom(true);
          mountMany($container, '<div></div>', 100, ($el) => $el.atomShow(visible));
          for (let i = 0; i < 50; i++) {
            visible.value = !visible.value;
          }
        })
      ),
      microBenchOptions
    );
  });
});

describe('Bindings: Two-way & Unified', () => {
  const valueUpdates100 = Array.from({ length: 100 }, (_, i) => `value-${i}`);
  const valCases = [
    { name: 'atom → DOM: input value (100 inputs x 100 updates)', markup: '<input type="text">' },
    { name: 'textarea value (100 textareas x 100 updates)', markup: '<textarea></textarea>' },
  ];

  test('two-way and unified bindings comparison', async ({ bench }) => {
    await bench.compare(
      ...valCases.map(({ name, markup }) =>
        bench(
          name,
          withContainer(($container) => {
            const source = $.atom('initial');
            mountMany($container, markup, 100, ($el) => $el.atomVal(source));
            for (const value of valueUpdates100) {
              source.value = value;
            }
          })
        )
      ),
      bench(
        'checkbox toggle (100 elements x 100 toggles)',
        withContainer(($container) => {
          const checked = $.atom(false);
          mountMany($container, '<input type="checkbox">', 100, ($el) => $el.atomChecked(checked));
          for (let i = 0; i < 100; i++) {
            checked.value = !checked.value;
          }
        })
      ),
      bench(
        'select single option (100 selects x 100 updates)',
        withContainer(($container) => {
          const source = $.atom('opt-1');
          mountMany(
            $container,
            '<select><option value="opt-1">O1</option><option value="opt-2">O2</option></select>',
            100,
            ($el) => $el.atomVal(source)
          );
          for (let i = 0; i < 100; i++) {
            source.value = i % 2 === 0 ? 'opt-2' : 'opt-1';
          }
        })
      ),
      bench(
        'select multiple options (100 selects x 50 updates)',
        withContainer(($container) => {
          const source = $.atom<string[]>(['opt-1']);
          mountMany(
            $container,
            '<select multiple><option value="opt-1">O1</option><option value="opt-2">O2</option><option value="opt-3">O3</option></select>',
            100,
            ($el) => $el.atomVal(source)
          );
          for (let i = 0; i < 50; i++) {
            source.value = i % 2 === 0 ? ['opt-1', 'opt-3'] : ['opt-2'];
          }
        })
      ),
      bench(
        'radio check toggle (100 radio groups x 100 updates)',
        withContainer(($container) => {
          const source = $.atom('r1');
          for (let i = 0; i < 100; i++) {
            const $group = $('<div></div>').appendTo($container);
            $(`<input type="radio" name="group-${i}" value="r1">`).appendTo($group).atomVal(source);
            $(`<input type="radio" name="group-${i}" value="r2">`).appendTo($group).atomVal(source);
          }
          for (let i = 0; i < 100; i++) {
            source.value = i % 2 === 0 ? 'r2' : 'r1';
          }
        })
      ),
      bench(
        'sequential chain calls (text+class+css+show) x 100 elements',
        withContainer(($container) => {
          const text = $.atom('hello');
          const isActive = $.atom(true);
          const width = $.atom(100);
          mountMany($container, '<div></div>', 100, ($el) => {
            $el
              .atomText(text)
              .atomClass('active', isActive)
              .atomCss('width', width, 'px')
              .atomShow(isActive);
          });
        })
      ),
      bench(
        'unified atomBind (text+class+css+show) x 100 elements',
        withContainer(($container) => {
          const text = $.atom('hello');
          const isActive = $.atom(true);
          const width = $.atom(100);
          mountMany($container, '<div></div>', 100, ($el) => {
            $el.atomBind({
              text,
              class: { active: isActive },
              css: { width: [width, 'px'] },
              show: isActive,
            });
          });
        })
      ),
      bench(
        'Map reactive binding setup (atomClass with 5 keys x 20 elements)',
        withContainer(($container) => {
          const classMap = {
            'cls-a': $.atom(true),
            'cls-b': $.atom(false),
            'cls-c': $.atom(true),
            'cls-d': $.atom(false),
            'cls-e': $.atom(true),
          };
          mountMany($container, '<div></div>', 20, ($el) => $el.atomClass(classMap));
        })
      ),
      microBenchOptions
    );
  });
});

describe('Input Bindings: Event Propagation', () => {
  test('input bindings event propagation comparison', async ({ bench }) => {
    await bench.compare(
      bench(
        'Standard input event propagation (100 events)',
        withContainer(($container) => {
          const state = $.atom('initial');
          const inputEl = $('<input type="text">')
            .appendTo($container)
            .atomVal(state)[0] as HTMLInputElement;

          for (let i = 0; i < 100; i++) {
            inputEl.value = `char-${i}`;
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
          }
        })
      ),
      bench(
        'IME Composition input overhead (50 composition cycles)',
        withContainer(($container) => {
          const state = $.atom('initial');
          const inputEl = $('<input type="text">')
            .appendTo($container)
            .atomVal(state)[0] as HTMLInputElement;

          for (let i = 0; i < 50; i++) {
            inputEl.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
            inputEl.value = `comp-${i}`;
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
            inputEl.dispatchEvent(
              new CompositionEvent('compositionend', { bubbles: true, data: `comp-${i}` })
            );
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
          }
        })
      ),
      bench(
        'Checkbox change event propagation (100 changes)',
        withContainer(($container) => {
          const state = $.atom(false);
          const checkboxEl = $('<input type="checkbox">')
            .appendTo($container)
            .atomChecked(state)[0] as HTMLInputElement;

          for (let i = 0; i < 100; i++) {
            checkboxEl.checked = !state.value;
            checkboxEl.dispatchEvent(new Event('change', { bubbles: true }));
          }
        })
      ),
      microBenchOptions
    );
  });
});

describe('Effect Factory: Asynchronous Updates', () => {
  test('asynchronous path updates', async ({ bench }) => {
    await bench(
      'Asynchronous path updates (10 elements x 20 async flushes)',
      withContainer(async ($container) => {
        const value = $.atom<string | Promise<string>>('async-value');
        mountMany($container, '<span></span>', 10, ($el) => $el.atomText(value));
        for (let i = 0; i < 20; i++) {
          value.value = Promise.resolve(`async-${i}`);
          await $.nextTick();
        }
      })
    ).run({ ...microBenchOptions, iterations: 50 });
  });
});

// ============================================================================
// 2. List Rendering (atomList)
// ============================================================================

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
          $container.atomUnbind().remove();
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

// ============================================================================
// 3. Component Lifecycle & Registry Cleanup
// ============================================================================

const buildDeepTree = (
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

interface CounterProps {
  initialCount: number;
  label: string;
}

const CounterComponent = ($element: JQuery, props: CounterProps) => {
  const count = $.atom(props.initialCount);
  const fx = $.effect(() => {
    $element.text(`${props.label}: ${count.value}`);
  });
  return () => {
    fx.dispose();
  };
};

describe('Mounting: Component Lifecycle', () => {
  test('component lifecycle comparison', async ({ bench }) => {
    await bench.compare(
      bench(
        'atomMount initial setup (100 elements)',
        withContainer(($container) => {
          const elements = Array.from({ length: 100 }, () => $('<div></div>').appendTo($container));
          for (let i = 0; i < 100; i++) {
            elements[i]?.atomMount(CounterComponent, { initialCount: i, label: 'Counter' });
          }
        })
      ),
      bench(
        'atomMount replacement (1 element x 100 re-mounts)',
        withContainer(($container) => {
          const $element = $('<div></div>').appendTo($container);
          for (let i = 0; i < 100; i++) {
            $element.atomMount(CounterComponent, { initialCount: i, label: `Remount-${i}` });
          }
        })
      ),
      bench(
        'atomUnmount (100 elements)',
        withContainer(($container) => {
          const elements = Array.from({ length: 100 }, (_, i) => {
            const $element = $('<div></div>').appendTo($container);
            $element.atomMount(CounterComponent, { initialCount: i, label: 'Counter' });
            return $element;
          });
          for (let i = 0; i < 100; i++) {
            elements[i]?.atomUnbind();
          }
        })
      ),
      microBenchOptions
    );
  });
});

describe('Registry: Deep Tree Cleanup', () => {
  test('cleanup comparison', async ({ bench }) => {
    await bench.compare(
      bench(
        'cleanup() - non-reactive 1000 elements tree scan',
        withContainer(($container) => {
          if ($container[0]) buildDeepTree($container[0], 5, 4);
          cleanup($container);
        })
      ),
      bench(
        'cleanup() - reactive 1000 elements tree (mixed bindings)',
        withContainer(($container) => {
          if ($container[0]) {
            const source = $.atom('reactive-text');
            buildDeepTree($container[0], 5, 4, (child, depthIndex, breadthIndex) => {
              if ((depthIndex + breadthIndex) % 2 === 0) {
                $(child).atomText(source);
              }
            });
          }
          cleanup($container);
        })
      ),
      microBenchOptions
    );
  });
});

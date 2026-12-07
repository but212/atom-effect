/**
 * @fileoverview Micro-benchmarks for jQuery bindings (one-way, two-way, form bindings).
 */

import { describe, test } from 'vitest';
import $ from '../../dist';
import { microBenchOptions, withContainer } from '../utils/setup';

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
          for (let i = 0; i < 100; i++) {
            $('<span></span>').appendTo($container).atomText(source);
          }
        })
      ),
      bench(
        'atom-effect: create 100 HTML bindings (atomHtml)',
        withContainer(($container) => {
          const source = $.atom('<em>hello</em>');
          for (let i = 0; i < 100; i++) {
            $('<div></div>').appendTo($container).atomHtml(source);
          }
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
          for (let i = 0; i < 100; i++) {
            $('<span></span>').appendTo($container).atomText(source);
          }
          for (let i = 0; i < 50; i++) {
            source.value = `update-${i}`;
          }
        })
      ),
      bench(
        'atom-effect: update html (100 elements x 20 updates)',
        withContainer(($container) => {
          const source = $.atom('<em>initial</em>');
          for (let i = 0; i < 100; i++) {
            $('<div></div>').appendTo($container).atomHtml(source);
          }
          for (let i = 0; i < 20; i++) {
            source.value = `<strong>update-${i}</strong>`;
          }
        })
      ),
      bench(
        'atom-effect: toggle class (100 elements x 100 toggles)',
        withContainer(($container) => {
          const condition = $.atom(false);
          for (let i = 0; i < 100; i++) {
            $('<div></div>').appendTo($container).atomClass('active', condition);
          }
          for (let i = 0; i < 100; i++) {
            condition.value = !condition.value;
          }
        })
      ),
      bench(
        'atom-effect: update CSS (100 elements x 50 updates)',
        withContainer(($container) => {
          const width = $.atom(100);
          for (let i = 0; i < 100; i++) {
            $('<div></div>').appendTo($container).atomCss('width', width, 'px');
          }
          for (let i = 0; i < 50; i++) {
            width.value = 100 + i;
          }
        })
      ),
      bench(
        'atom-effect: toggle visibility (100 elements x 50 toggles)',
        withContainer(($container) => {
          const visible = $.atom(true);
          for (let i = 0; i < 100; i++) {
            $('<div></div>').appendTo($container).atomShow(visible);
          }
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

  test('two-way and unified bindings comparison', async ({ bench }) => {
    await bench.compare(
      bench(
        'atom → DOM: input value (100 inputs x 100 updates)',
        withContainer(($container) => {
          const source = $.atom('initial');
          for (let i = 0; i < 100; i++) {
            $('<input type="text">').appendTo($container).atomVal(source);
          }
          for (const value of valueUpdates100) {
            source.value = value;
          }
        })
      ),
      bench(
        'checkbox toggle (100 elements x 100 toggles)',
        withContainer(($container) => {
          const checked = $.atom(false);
          for (let i = 0; i < 100; i++) {
            $('<input type="checkbox">').appendTo($container).atomChecked(checked);
          }
          for (let i = 0; i < 100; i++) {
            checked.value = !checked.value;
          }
        })
      ),
      bench(
        'textarea value (100 textareas x 100 updates)',
        withContainer(($container) => {
          const source = $.atom('initial');
          for (let i = 0; i < 100; i++) {
            $('<textarea></textarea>').appendTo($container).atomVal(source);
          }
          for (const value of valueUpdates100) {
            source.value = value;
          }
        })
      ),
      bench(
        'select single option (100 selects x 100 updates)',
        withContainer(($container) => {
          const source = $.atom('opt-1');
          for (let i = 0; i < 100; i++) {
            $('<select><option value="opt-1">O1</option><option value="opt-2">O2</option></select>')
              .appendTo($container)
              .atomVal(source);
          }
          for (let i = 0; i < 100; i++) {
            source.value = i % 2 === 0 ? 'opt-2' : 'opt-1';
          }
        })
      ),
      bench(
        'select multiple options (100 selects x 50 updates)',
        withContainer(($container) => {
          const source = $.atom<string[]>(['opt-1']);
          for (let i = 0; i < 100; i++) {
            $(
              '<select multiple><option value="opt-1">O1</option><option value="opt-2">O2</option><option value="opt-3">O3</option></select>'
            )
              .appendTo($container)
              .atomVal(source);
          }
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
          for (let i = 0; i < 100; i++) {
            $('<div></div>')
              .appendTo($container)
              .atomText(text)
              .atomClass('active', isActive)
              .atomCss('width', width, 'px')
              .atomShow(isActive);
          }
        })
      ),
      bench(
        'unified atomBind (text+class+css+show) x 100 elements',
        withContainer(($container) => {
          const text = $.atom('hello');
          const isActive = $.atom(true);
          const width = $.atom(100);
          for (let i = 0; i < 100; i++) {
            $('<div></div>')
              .appendTo($container)
              .atomBind({
                text,
                class: { active: isActive },
                css: { width: [width, 'px'] },
                show: isActive,
              });
          }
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

describe('Effect Factory: Binding Initialization', () => {
  test('map reactive binding setup', async ({ bench }) => {
    await bench(
      'Map reactive binding setup (atomClass with 5 keys x 20 elements)',
      withContainer(($container) => {
        const classMap = {
          'cls-a': $.atom(true),
          'cls-b': $.atom(false),
          'cls-c': $.atom(true),
          'cls-d': $.atom(false),
          'cls-e': $.atom(true),
        };
        for (let i = 0; i < 20; i++) {
          $('<div></div>').appendTo($container).atomClass(classMap);
        }
      })
    ).run(microBenchOptions);
  });

  test('asynchronous path updates', async ({ bench }) => {
    await bench(
      'Asynchronous path updates (10 elements x 50 updates)',
      withContainer(async ($container) => {
        const value = $.atom<string | Promise<string>>('async-value');
        for (let i = 0; i < 10; i++) {
          $('<span></span>').appendTo($container).atomText(value);
        }
        for (let i = 0; i < 50; i++) {
          value.value = Promise.resolve(`async-${i}`);
        }
        await $.nextTick();
      })
    ).run({ ...microBenchOptions, iterations: 50 });
  });
});

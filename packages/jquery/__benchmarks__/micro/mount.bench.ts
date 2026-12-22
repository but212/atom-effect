/**
 * @fileoverview Micro-benchmarks for component lifecycle and registry cleanup (atomMount / atomUnmount / cleanup).
 */

import { describe, test } from 'vitest';
import $, { cleanup } from '../../dist';
import { microBenchOptions, withContainer } from '../utils/setup';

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

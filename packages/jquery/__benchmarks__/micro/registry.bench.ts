import { describe, test } from 'vitest';
import $, { cleanup } from '../../dist';
import { buildDeepTree, microBenchOptions, withContainer } from '../utils/setup';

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

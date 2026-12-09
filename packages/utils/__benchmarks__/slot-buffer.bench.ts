import { describe, test } from 'vitest';
import { SlotBuffer } from '../dist';
import { keep, REPEATS } from './setup';

const LARGE_SIZE = 100;

describe('SlotBuffer', () => {
  const repeats = REPEATS;
  const _keep = keep;
  const BufferClass = SlotBuffer;

  test('push operations comparison', async ({ bench }) => {
    const largeCount = LARGE_SIZE * 10;

    await bench.compare(
      bench(`push (small, x${repeats})`, () => {
        const buffer = new BufferClass<number>();
        for (let i = 0; i < repeats; i++) {
          _keep(buffer.push(i));
        }
      }),
      bench(`push (large, x${largeCount})`, () => {
        const buffer = new BufferClass<number>();
        for (let i = 0; i < largeCount; i++) {
          _keep(buffer.push(i));
        }
      })
    );
  });

  test('read, iterate and scan operations', async ({ bench }) => {
    const filledBuffer = new BufferClass<number>();
    for (let i = 0; i < LARGE_SIZE; i++) filledBuffer.push(i);

    const isFive = (value: number) => value === 5;
    const isNinetyNine = (value: number) => value === 99;

    await bench.compare(
      bench(`has (x${repeats})`, () => {
        for (let i = 0; i < repeats; i++) {
          _keep(filledBuffer.has(50));
        }
      }),
      bench(`forEach (x${repeats})`, () => {
        let sum = 0;
        const add = (value: number) => {
          sum += value;
        };
        for (let i = 0; i < repeats; i++) {
          filledBuffer.forEach(add);
        }
        _keep(sum);
      }),
      bench(`some (early exit, x${repeats})`, () => {
        for (let i = 0; i < repeats; i++) {
          _keep(filledBuffer.some(isFive));
        }
      }),
      bench(`some (full scan, x${repeats})`, () => {
        for (let i = 0; i < repeats; i++) {
          _keep(filledBuffer.some(isNinetyNine));
        }
      })
    );
  });

  test('fragmentation, compaction and slot reallocation', async ({ bench }) => {
    await bench.compare(
      bench(`compact (small, x${repeats})`, () => {
        for (let i = 0; i < repeats; i++) {
          const buffer = new BufferClass<number>();
          for (let j = 0; j < 10; j++) buffer.push(j);
          buffer.setAt(2, null);
          buffer.setAt(5, null);
          buffer.setAt(8, null);
          buffer.compact();
          _keep(buffer.size);
        }
      }),
      bench(`interleaved remove and re-push (x${repeats})`, () => {
        const buffer = new BufferClass<{ id: number }>();
        const items = Array.from({ length: 50 }, (_, i) => ({ id: i }));
        for (const item of items) buffer.push(item);

        for (let i = 0; i < repeats; i++) {
          // Lock during batch removal so gaps are compacted once on unlock
          buffer.lock();
          for (let j = 0; j < 50; j += 2) {
            const item = items[j];
            if (item) buffer.remove(item);
          }
          buffer.unlock();
          // Re-insert new items
          for (let j = 0; j < 50; j += 2) {
            const nextItem = { id: j + i };
            items[j] = nextItem;
            buffer.push(nextItem);
          }
        }
        _keep(buffer.size);
      }),
      bench(`churn: fill and drain odd slots with compact (x${repeats})`, () => {
        for (let i = 0; i < repeats; i++) {
          const buffer = new BufferClass<{ id: number }>();
          const items = Array.from({ length: 100 }, (_, j) => ({ id: j }));
          for (const item of items) buffer.push(item);
          buffer.lock();
          for (let j = 1; j < 100; j += 2) {
            const item = items[j];
            if (item) buffer.remove(item);
          }
          buffer.unlock();
          _keep(buffer.size);
        }
      })
    );
  });
});

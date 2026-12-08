import { describe, expect, it } from 'vitest';
import { SlotBuffer } from '@/index';

describe('SlotBuffer', () => {
  describe('Initialization & Reset', () => {
    it('should have length and size of 0 initially', () => {
      const slotBuffer = new SlotBuffer<number>();
      expect(slotBuffer.length).toBe(0);
      expect(slotBuffer.size).toBe(0);
      expect(slotBuffer.at(0)).toBeNull();
    });

    it('clear() should reset state completely', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (const num of [1, 2, 3, 4, 5]) {
        slotBuffer.push(num);
      }
      expect(slotBuffer.size).toBe(5);

      slotBuffer.clear();
      expect(slotBuffer.size).toBe(0);
      expect(slotBuffer.length).toBe(0);
      expect(slotBuffer.at(0)).toBeNull();
      expect(slotBuffer.at(4)).toBeNull();
    });
  });

  describe('Retrieval & Search (at, has)', () => {
    it('at() should retrieve items or return null for empty/out-of-bounds slots', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.push(10);
      slotBuffer.push(20);
      expect(slotBuffer.at(0)).toBe(10);
      expect(slotBuffer.at(1)).toBe(20);
      expect(slotBuffer.at(2)).toBeNull();
    });

    it('has() should identify existence in fast lane and overflow, and return false when missing or nullish', () => {
      const emptyBuffer = new SlotBuffer<unknown>();
      expect(emptyBuffer.has(10)).toBe(false);

      const slotBuffer = new SlotBuffer<unknown>();
      slotBuffer.push('a');
      slotBuffer.push('b');
      expect(slotBuffer.has('a')).toBe(true);
      expect(slotBuffer.has('b')).toBe(true);
      expect(slotBuffer.has('c')).toBe(false);
      // Index 2 and 3 are empty fast-lane slots (internally null)
      expect(slotBuffer.has(null)).toBe(false);
      expect(slotBuffer.has(undefined)).toBe(false);

      slotBuffer.remove('a');
      expect(slotBuffer.has('a')).toBe(false);

      slotBuffer.push('c');
      slotBuffer.push('d');
      slotBuffer.push('e'); // index 4 (overflow)
      expect(slotBuffer.has('e')).toBe(true);
      expect(slotBuffer.has('f')).toBe(false);
    });
  });

  describe('Insertion (push)', () => {
    it('push() should append items to the tail', () => {
      const slotBuffer = new SlotBuffer<number>();
      const firstIndex = slotBuffer.push(10);
      const secondIndex = slotBuffer.push(20);
      expect(firstIndex).toBe(0);
      expect(secondIndex).toBe(1);
      expect(slotBuffer.length).toBe(2);
      expect(slotBuffer.size).toBe(2);
    });

    it('push() should append contiguously after unlocked remove compacts immediately', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (const num of [0, 1, 2]) {
        slotBuffer.push(num);
      }
      slotBuffer.remove(1); // Unlocked remove compacts immediately [0, 2]
      expect(slotBuffer.size).toBe(2);
      expect(slotBuffer.length).toBe(2);
      expect(slotBuffer.at(1)).toBe(2);

      slotBuffer.push(99); // Appends to tail [0, 2, 99]
      expect(slotBuffer.at(2)).toBe(99);
      expect(slotBuffer.size).toBe(3);
      expect(slotBuffer.length).toBe(3);
    });

    it('push() should append to contiguous tail after removals', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (let i = 0; i < 10; i++) {
        slotBuffer.push(i);
      }
      slotBuffer.remove(8);
      slotBuffer.remove(9);
      expect(slotBuffer.length).toBe(8);
      expect(slotBuffer.size).toBe(8);

      const firstIndex = slotBuffer.push(99);
      const secondIndex = slotBuffer.push(100);
      expect(firstIndex).toBe(8);
      expect(secondIndex).toBe(9);
      expect(slotBuffer.at(8)).toBe(99);
      expect(slotBuffer.at(9)).toBe(100);
    });

    it('push() should append while locked and compact on unlock', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.push(10);
      slotBuffer.push(20);

      slotBuffer.lock();
      slotBuffer.remove(10); // Locked removal creates hole at index 0
      expect(slotBuffer.at(0)).toBeNull();

      const pushedIndex = slotBuffer.push(30); // Pushed while locked
      expect(pushedIndex).toBe(2); // Appends to tail (index 2)
      expect(slotBuffer.at(2)).toBe(30);

      slotBuffer.unlock(); // Triggers deferred compact()
      expect(slotBuffer.length).toBe(2);
      expect(slotBuffer.size).toBe(2);
      expect(slotBuffer.at(0)).toBe(20);
      expect(slotBuffer.at(1)).toBe(30);
    });
  });

  describe('Removal (remove)', () => {
    it('remove() should remove items by identity and compact when unlocked', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.push(10);
      slotBuffer.push(20);

      const isSuccess = slotBuffer.remove(20);
      expect(isSuccess).toBe(true);
      expect(slotBuffer.length).toBe(1);
      expect(slotBuffer.size).toBe(1);
      expect(slotBuffer.at(0)).toBe(10);
      expect(slotBuffer.at(1)).toBeNull();
    });

    it('remove() should return false and preserve state for empty buffer, missing items, or nullish values', () => {
      const emptyBuffer = new SlotBuffer<number>();
      expect(emptyBuffer.remove(10)).toBe(false);

      const smallBuffer = new SlotBuffer<unknown>();
      smallBuffer.push('a');
      smallBuffer.push('b');
      expect(smallBuffer.remove('z')).toBe(false);
      expect(smallBuffer.remove(null)).toBe(false);
      expect(smallBuffer.remove(undefined)).toBe(false);
      expect(smallBuffer.size).toBe(2);
      expect(smallBuffer.length).toBe(2);

      smallBuffer.push('c');
      expect(smallBuffer.at(2)).toBe('c');

      const largeBuffer = new SlotBuffer<number>();
      for (let i = 0; i < 6; i++) {
        largeBuffer.push(i);
      }
      expect(largeBuffer.remove(99)).toBe(false);
      expect(largeBuffer.size).toBe(6);
      expect(largeBuffer.length).toBe(6);
    });

    it('remove() should shrink physical capacity when tail items are removed', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.push(0);
      slotBuffer.push(1);

      slotBuffer.remove(1); // Removed from tail
      expect(slotBuffer.at(1)).toBeNull();
      expect(slotBuffer.length).toBe(1);

      slotBuffer.push(2); // Should occupy index 1
      expect(slotBuffer.at(1)).toBe(2);
    });

    it('remove() should shrink physical capacity when tail overflow items are removed', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (let i = 0; i < 6; i++) {
        slotBuffer.push(i);
      }
      slotBuffer.remove(4); // Compacts immediately to [0, 1, 2, 3, 5]
      slotBuffer.remove(5); // Tail overflow item removed, length shrinks to 4

      expect(slotBuffer.length).toBe(4);
      expect(slotBuffer.size).toBe(4);
    });
  });

  describe('Manual Indexing (setAt)', () => {
    it('setAt() should allow sparse indexing', () => {
      const slotBuffer = new SlotBuffer<string>();
      slotBuffer.setAt(10, 'far');

      expect(slotBuffer.size).toBe(1);
      expect(slotBuffer.length).toBe(11);
      expect(slotBuffer.at(10)).toBe('far');
      expect(slotBuffer.at(0)).toBeNull();

      slotBuffer.setAt(10, null);
      expect(slotBuffer.size).toBe(0);
      expect(slotBuffer.length).toBe(0);
      expect(slotBuffer.at(10)).toBeNull();
    });

    it('setAt() should create manual gap without compacting until compact() is called', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.push(10);
      slotBuffer.push(20);

      slotBuffer.setAt(0, null);
      expect(slotBuffer.at(0)).toBeNull();
      expect(slotBuffer.size).toBe(1);
      expect(slotBuffer.length).toBe(2);

      const index = slotBuffer.push(30);
      expect(index).toBe(2);
      expect(slotBuffer.length).toBe(3);
      expect(slotBuffer.size).toBe(2);

      slotBuffer.compact();
      expect(slotBuffer.length).toBe(2);
      expect(slotBuffer.size).toBe(2);
      expect(slotBuffer.at(0)).toBe(20);
      expect(slotBuffer.at(1)).toBe(30);
    });

    it('setAt() should return early if value is unchanged', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.push(10);
      expect(slotBuffer.at(0)).toBe(10);

      slotBuffer.setAt(0, 10);
      expect(slotBuffer.size).toBe(1);
      expect(slotBuffer.at(0)).toBe(10);
    });

    it('setAt() should replace existing value without changing logical size', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.push(10);
      expect(slotBuffer.size).toBe(1);

      slotBuffer.setAt(0, 20);
      expect(slotBuffer.size).toBe(1);
      expect(slotBuffer.at(0)).toBe(20);
    });
  });

  describe('Truncation (truncateFrom)', () => {
    it('truncateFrom() should truncate items and reset boundaries', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (let i = 0; i < 10; i++) slotBuffer.push(i);

      slotBuffer.truncateFrom(5);
      expect(slotBuffer.size).toBe(5);
      expect(slotBuffer.length).toBe(5);
      expect(slotBuffer.at(4)).toBe(4);
      expect(slotBuffer.at(5)).toBeNull();
      expect(slotBuffer.at(9)).toBeNull();
    });

    it('truncateFrom() should handle holes in the truncated region', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (let i = 0; i < 10; i++) slotBuffer.push(i);

      slotBuffer.setAt(7, null); // index 7 (in overflow) becomes null
      expect(slotBuffer.size).toBe(9);
      expect(slotBuffer.length).toBe(10);

      slotBuffer.truncateFrom(5);
      expect(slotBuffer.size).toBe(5); // elements 0, 1, 2, 3, 4 remain (all non-null, size=5)
      expect(slotBuffer.length).toBe(5);
    });

    it('truncateFrom() should return early if index is out of bounds', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.push(10);
      slotBuffer.push(20);
      expect(slotBuffer.length).toBe(2);

      slotBuffer.truncateFrom(10);
      expect(slotBuffer.length).toBe(2);
      expect(slotBuffer.at(0)).toBe(10);
      expect(slotBuffer.at(1)).toBe(20);
    });
  });

  describe('Compaction (compact)', () => {
    it('compact() should eliminate holes and shift items forward', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (let i = 0; i < 5; i++) slotBuffer.push(i); // [0, 1, 2, 3, 4]

      slotBuffer.setAt(1, null); // [0, null, 2, 3, 4]
      slotBuffer.setAt(4, null); // [0, null, 2, 3] (tail trims to 4)

      expect(slotBuffer.size).toBe(3);
      expect(slotBuffer.length).toBe(4); // [0, null, 2, 3]

      slotBuffer.compact();

      expect(slotBuffer.size).toBe(3);
      expect(slotBuffer.length).toBe(3);
      expect(slotBuffer.at(0)).toBe(0);
      expect(slotBuffer.at(1)).toBe(2);
      expect(slotBuffer.at(2)).toBe(3);
      expect(slotBuffer.at(3)).toBeNull();
      expect(slotBuffer.at(4)).toBeNull();
    });

    it('compact() should be a no-op if no holes exist', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.push(1);
      slotBuffer.push(2);

      slotBuffer.compact();
      expect(slotBuffer.at(0)).toBe(1);
      expect(slotBuffer.at(1)).toBe(2);
    });

    it('compact() should correctly compact fast-lane gaps without data corruption', () => {
      const slotBuffer = new SlotBuffer<string>();
      slotBuffer.push('a'); // index 0
      slotBuffer.push('b'); // index 1

      slotBuffer.setAt(0, null); // [null, 'b']

      slotBuffer.compact();

      expect(slotBuffer.at(0)).toBe('b');
      expect(slotBuffer.size).toBe(1);
      expect(slotBuffer.length).toBe(1);

      const items: string[] = [];
      slotBuffer.forEach((item) => items.push(item));
      expect(items).toEqual(['b']);
      expect(slotBuffer.has('b')).toBe(true);
    });

    it('compact() should clear the buffer completely when compacting a buffer with no items left', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.push(1);
      slotBuffer.push(2);
      slotBuffer.lock();
      slotBuffer.setAt(0, null);
      slotBuffer.setAt(1, null);
      slotBuffer.unlock(); // No pending compact, so length remains 2 with size 0
      expect(slotBuffer.size).toBe(0);
      expect(slotBuffer.length).toBe(2);

      slotBuffer.compact();
      expect(slotBuffer.size).toBe(0);
      expect(slotBuffer.length).toBe(0);
    });

    it('compact() should truncate the overflow array length when elements still remain in overflow', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (let i = 0; i < 8; i++) slotBuffer.push(i);
      slotBuffer.setAt(1, null); // [0, null, 2, 3, 4, 5, 6, 7]
      slotBuffer.compact(); // [0, 2, 3, 4, 5, 6, 7] (7 items)
      expect(slotBuffer.size).toBe(7);
      expect(slotBuffer.length).toBe(7);
      expect(slotBuffer.at(6)).toBe(7);
    });
  });

  describe('Iteration (forEach)', () => {
    it('forEach() should iterate through non-null items in order', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (const num of [0, 1, 2, 3, 4]) {
        slotBuffer.push(num);
      }
      slotBuffer.setAt(1, null);
      slotBuffer.setAt(3, null);

      const collected: number[] = [];
      slotBuffer.forEach((item) => collected.push(item));

      expect(collected).toEqual([0, 2, 4]);
    });

    it('forEach() should traverse non-null items when holes exist in the overflow array', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (let i = 0; i < 6; i++) {
        slotBuffer.push(i);
      }
      slotBuffer.setAt(4, null); // index 4 (overflow) becomes null

      const collected: number[] = [];
      slotBuffer.forEach((item) => collected.push(item));

      expect(collected).toEqual([0, 1, 2, 3, 5]);
    });

    it('forEach() should not pass null to callback when items are removed during iteration', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.push(10);
      slotBuffer.push(20);

      const items: number[] = [];
      slotBuffer.forEach((item) => {
        items.push(item);
        if (item === 10) {
          slotBuffer.remove(20);
        }
      });

      expect(items).toEqual([10]);
    });

    it('forEach() should not corrupt iteration or pass null when compacted during iteration', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.push(10);
      slotBuffer.push(20);
      slotBuffer.push(30);
      slotBuffer.setAt(1, null); // [10, null, 30]

      const items: number[] = [];
      slotBuffer.forEach((item) => {
        items.push(item);
        if (item === 10) {
          slotBuffer.compact();
        }
      });

      expect(items).toEqual([10, 30]);
    });

    it('forEach() should visit items pushed into overflow during iteration', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (const num of [0, 1, 2, 3, 4]) {
        slotBuffer.push(num);
      }

      const collected: number[] = [];
      slotBuffer.forEach((item) => {
        collected.push(item);
        if (item === 4) {
          slotBuffer.push(5); // pushed while iterating inside overflow
        }
      });

      expect(collected).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it('forEach() should do nothing on empty buffer', () => {
      const slotBuffer = new SlotBuffer<number>();
      let count = 0;
      slotBuffer.forEach(() => {
        count++;
      });
      expect(count).toBe(0);
    });
  });

  describe('Conditional Check (some)', () => {
    it('some() should perform early-exit in fast-lane slots', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (let i = 0; i < 10; i++) slotBuffer.push(i);

      let fastLaneCount = 0;
      const isFastLaneFound = slotBuffer.some((value) => {
        fastLaneCount++;
        return value === 2; // Index 2 (s2)
      });
      expect(isFastLaneFound).toBe(true);
      expect(fastLaneCount).toBe(3); // 0, 1, 2
    });

    it('some() should perform early-exit in overflow array', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (let i = 0; i < 10; i++) slotBuffer.push(i);

      let counter = 0;
      const isFound = slotBuffer.some((value) => {
        counter++;
        return value === 5;
      });

      expect(isFound).toBe(true);
      expect(counter).toBe(6); // 0, 1, 2, 3, 4, 5
    });

    it('some() should return false when element is not found across empty, small, and large buffers', () => {
      const emptyBuffer = new SlotBuffer<number>();
      expect(emptyBuffer.some(() => true)).toBe(false);

      const smallBuffer = new SlotBuffer<number>();
      smallBuffer.push(10);
      smallBuffer.push(20);
      expect(smallBuffer.some((value) => value === 99)).toBe(false);

      const largeBuffer = new SlotBuffer<number>();
      for (let i = 0; i < 10; i++) largeBuffer.push(i);
      expect(largeBuffer.some((value) => value === 99)).toBe(false);
    });

    it('some() should check items pushed into overflow during iteration', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (const num of [0, 1, 2, 3, 4]) {
        slotBuffer.push(num);
      }

      const checked: number[] = [];
      const isFound = slotBuffer.some((item) => {
        checked.push(item);
        if (item === 4) {
          slotBuffer.push(5); // pushed while iterating inside overflow
        }
        return item === 5;
      });

      expect(isFound).toBe(true);
      expect(checked).toEqual([0, 1, 2, 3, 4, 5]);
    });
  });

  describe('Locking Mechanism', () => {
    it('should defer compaction when locked', () => {
      const slotBuffer = new SlotBuffer<number>();
      for (let i = 0; i < 5; i++) slotBuffer.push(i);

      slotBuffer.lock();
      expect(slotBuffer.isLocked).toBe(true);

      slotBuffer.remove(1); // [0, null, 2, 3, 4] while locked

      slotBuffer.compact(); // Deferred
      expect(slotBuffer.at(1)).toBeNull();
      expect(slotBuffer.size).toBe(4);
      expect(slotBuffer.length).toBe(5);

      slotBuffer.unlock();
      expect(slotBuffer.isLocked).toBe(false);
      expect(slotBuffer.at(1)).toBe(2); // Compacted
      expect(slotBuffer.at(3)).toBe(4);
      expect(slotBuffer.at(4)).toBeNull();
    });

    it('should handle nested locks', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.push(1);
      slotBuffer.push(2);

      slotBuffer.lock();
      slotBuffer.lock();
      slotBuffer.remove(1); // [null, 2] with pending compact

      slotBuffer.unlock();
      expect(slotBuffer.isLocked).toBe(true); // Still one lock left
      expect(slotBuffer.at(0)).toBeNull();
      expect(slotBuffer.length).toBe(2);

      slotBuffer.unlock();
      expect(slotBuffer.isLocked).toBe(false);
      expect(slotBuffer.at(0)).toBe(2); // Compacted only after final unlock
      expect(slotBuffer.length).toBe(1);
    });

    it('should not allow negative lockCount', () => {
      const slotBuffer = new SlotBuffer<number>();
      slotBuffer.unlock(); // unbalanced unlock

      expect(slotBuffer.isLocked).toBe(false);

      slotBuffer.lock();
      expect(slotBuffer.isLocked).toBe(true);
    });

    it('should safely handle negative indices for at(), setAt(), and truncateFrom()', () => {
      const slotBuffer = new SlotBuffer<string>();
      slotBuffer.push('a');
      slotBuffer.push('b');

      expect(slotBuffer.at(-1)).toBeNull();
      expect(slotBuffer.at(-99)).toBeNull();

      // setAt with negative index should be a no-op
      slotBuffer.setAt(-1, 'negative');
      expect(slotBuffer.size).toBe(2);
      expect(slotBuffer.length).toBe(2);
      expect(slotBuffer.at(3)).toBeNull();

      // truncateFrom with negative index clamps to 0 (clearing all)
      slotBuffer.truncateFrom(-5);
      expect(slotBuffer.size).toBe(0);
      expect(slotBuffer.length).toBe(0);
      expect(slotBuffer.at(0)).toBeNull();
    });
  });
});

/**
 * @fileoverview Dependency Graph Safety
 * @description Verifies specific graph topologies like cycles, diamonds, and infinite loops.
 */

import { describe, expect, it } from 'vitest';
import { aeNextTick, atom, ComputedError, computed, effect } from '@/index';

describe('Dependency Graph Safety', () => {
  describe('Cycle Detection', () => {
    it('throws ComputedError for a cycle between two computed nodes', () => {
      let computed1: ReturnType<typeof computed<number>>;
      let computed2: ReturnType<typeof computed<number>>;
      computed1 = computed(() => computed2.value + 1);
      computed2 = computed(() => computed1.value + 1);

      expect(() => computed1.value).toThrow(ComputedError);
      expect(() => computed1.value).toThrow(/circular dependency/i);
    });

    it('does not throw when a cyclic node has cyclePolicy fallback — uses errorFallback as recursive base case', () => {
      // c1 -> c2 -> c1: when c1 is RECOMPUTING and c2 tries to read c1,
      // c1 returns its errorFallback (0) immediately at re-entry without throwing,
      // without polluting c2 into REJECTED/DIRTY, and without mutual subscriptions.
      const box = { c2: null as ReturnType<typeof computed<number>> | null };
      const useCycle = atom(true);

      const computed1 = computed(() => (useCycle.value ? (box.c2?.value ?? 0) + 1 : 7), {
        errorFallback: 0,
        cyclePolicy: 'fallback',
      });
      box.c2 = computed(() => computed1.value + 1);

      expect(() => computed1.value).not.toThrow();
      // c2 receives c1's fallback (0) => 1; c1 receives c2 (1) => 2
      expect(computed1.value).toBe(2);
      expect(computed1.state).toBe('resolved');
      expect(computed1.lastError).toBeNull();
      expect(box.c2.state).toBe('resolved');
      expect(box.c2.subscriberCount()).toBe(1);
      // No mutual subscription from c2 back to c1 on re-entry collision
      expect(computed1.subscriberCount()).toBe(0);

      useCycle.value = false;
      expect(computed1.value).toBe(7);
      expect(computed1.lastError).toBeNull();
    });

    it('handles deep dependency chains without stack overflow', async () => {
      const depth = 1000;
      const start = atom(0);
      const atoms: (ReturnType<typeof atom<number>> | ReturnType<typeof computed<number>>)[] = [
        start,
      ];

      for (let i = 1; i <= depth; i++) {
        const previousNode = atoms[i - 1];
        if (!previousNode) throw new Error('Setup failed');
        atoms.push(computed(() => previousNode.value + 1));
      }

      const last = atoms[depth];
      if (!last) throw new Error('Setup failed');
      expect(last.value).toBe(depth);

      start.value = 1;
      await aeNextTick();

      expect(last.value).toBe(depth + 1);
    });
  });

  describe('Diamond Glitch Freedom', () => {
    it('computes diamond dependencies to a single consistent value', async () => {
      //      A(1)
      //     /   \
      //   B(2)  C(3)
      //     \   /
      //      D(5)
      const someAtom = atom(1);
      const computedB = computed(() => someAtom.value * 2);
      const computedC = computed(() => someAtom.value * 3);
      const computedD = computed(() => computedB.value + computedC.value);

      const observed: number[] = [];
      const stop = effect(() => {
        observed.push(computedD.value);
      });
      await aeNextTick();
      expect(observed).toEqual([5]);
      observed.length = 0;

      someAtom.value = 2;
      await aeNextTick();

      // Glitch would observe D=7 (4+3) or D=8 (2+6) — must emit only 10 once
      expect(observed).toEqual([10]);
      expect(computedD.value).toBe(10);
      stop.dispose();
    });
  });
});

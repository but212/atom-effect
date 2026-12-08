/**
 * @fileoverview Core Invariant Tests
 */

import { getNodeVersion } from '@tests/utils/test-helpers';
import { describe, expect, it, vi } from 'vitest';
import { aeNextTick, atom, computed, effect } from '@/index';

describe('Version Semantics', () => {
  it('atom version increments on change, stays on same-value assignment', () => {
    const someAtom = atom(0);
    const initialVersion = getNodeVersion(someAtom);

    someAtom.value = 1;
    expect(getNodeVersion(someAtom)).toBe(initialVersion + 1);

    const firstVersion = getNodeVersion(someAtom);
    someAtom.value = 1;
    expect(getNodeVersion(someAtom)).toBe(firstVersion);
  });

  it('computed version bumps only on resolution with changed value', () => {
    const source = atom(0);
    const computedInstance = computed(() => Math.floor(source.value / 10));
    computedInstance.value;
    const initialVersion = getNodeVersion(computedInstance);

    computedInstance.invalidate();
    expect(getNodeVersion(computedInstance)).toBe(initialVersion);

    source.value = 5;
    computedInstance.value;
    expect(getNodeVersion(computedInstance)).toBe(initialVersion);

    source.value = 99;
    computedInstance.invalidate();
    computedInstance.value;
    expect(getNodeVersion(computedInstance)).toBeGreaterThan(initialVersion);
  });
});

describe('Computed Error State', () => {
  it('bumps version when recovering from an error to the previously cached value', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const shouldFail = atom(false, { sync: true });
    const computedInstance = computed(
      () => {
        if (shouldFail.value) throw new Error('boom');
        return 7;
      },
      { defaultValue: -1 }
    );

    computedInstance.value;
    shouldFail.value = true;
    computedInstance.value;
    const rejectedVersion = getNodeVersion(computedInstance);

    shouldFail.value = false;
    expect(computedInstance.value).toBe(7);
    expect(getNodeVersion(computedInstance)).toBeGreaterThan(rejectedVersion);
    consoleError.mockRestore();
  });
});

describe('Push-Pull Propagation', () => {
  it('effect pulls computed value during dirty check', async () => {
    const source = atom(0);
    let computeCount = 0;
    const computedInstance = computed(() => {
      computeCount++;
      return source.value * 2;
    });

    const results: number[] = [];
    const effectInstance = effect(() => {
      results.push(computedInstance.value);
    });
    expect(computeCount).toBe(1);
    expect(results).toEqual([0]);

    source.value = 5;
    await aeNextTick();
    expect(results).toContain(10);
    expect(computeCount).toBeGreaterThanOrEqual(2);

    effectInstance.dispose();
  });
});

describe('Dependency Tracking', () => {
  it('tracks only accessed dependencies and prunes on branch switch', async () => {
    const toggle = atom(true);
    const firstAtom = atom('A');
    const secondAtom = atom('B');
    let runs = 0;
    const computedInstance = computed(() => {
      runs++;
      return toggle.value ? firstAtom.value : secondAtom.value;
    });

    expect(computedInstance.value).toBe('A');
    expect(runs).toBe(1);

    secondAtom.value = 'B2';
    await aeNextTick();
    computedInstance.invalidate();
    expect(computedInstance.value).toBe('A');
    expect(runs).toBe(2);

    toggle.value = false;
    computedInstance.invalidate();
    expect(computedInstance.value).toBe('B2');
    expect(runs).toBe(3);

    const runsAfterSwitch = runs;
    firstAtom.value = 'A2';
    await aeNextTick();
    expect(runs).toBe(runsAfterSwitch);
  });
});

describe('Disposal Finality', () => {
  it('all node types become unusable after dispose and dispose is idempotent', () => {
    const someAtom = atom(42);
    const computedInstance = computed(() => someAtom.value);
    computedInstance.value;
    const effectInstance = effect(() => {
      void computedInstance.value;
    });

    someAtom.dispose();
    computedInstance.dispose();
    effectInstance.dispose();

    expect(someAtom.value).toBeUndefined();
    expect(() => computedInstance.value).toThrow();
    expect(() => effectInstance.run()).toThrow();

    someAtom.dispose();
    computedInstance.dispose();
    effectInstance.dispose();
  });
});

describe('Subscription Protocol', () => {
  it('concurrent unsubscribe prevents notification in current batch', () => {
    const someAtom = atom(0, { sync: true });
    const calls: string[] = [];
    let unsub2: () => void;

    someAtom.subscribe(() => {
      calls.push('first');
      unsub2();
    });
    unsub2 = someAtom.subscribe(() => calls.push('second'));

    someAtom.value = 1;
    expect(calls).toEqual(['first']);
  });
});

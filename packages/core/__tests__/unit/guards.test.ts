import { describe, expect, it } from 'vitest';
import { isPromise } from '@/guards';
import { shallowEqual } from '@/lens';

const thenMethod = {
  then(resolve: () => void) {
    resolve();
  },
};

class CustomThenable {
  then(resolve: () => void) {
    resolve();
  }
}

describe('isPromise', () => {
  it.each<[string, unknown]>([
    ['native Promise.resolve', Promise.resolve(42)],
    ['native new Promise', new Promise((resolve) => resolve(42))],
    ['native caught rejection', Promise.reject(new Error('fail')).catch(() => {})],
    ['object with a then method', { ...thenMethod }],
    ['function with a then method', Object.assign(() => {}, thenMethod)],
    ['custom class with a then method', new CustomThenable()],
    ['array with a then method', Object.assign([], thenMethod)],
  ])('returns true for %s', (_label, value) => {
    expect(isPromise(value)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['undefined', undefined],
    ['number', 42],
    ['string', 'promise'],
    ['boolean', false],
    ['symbol', Symbol('test')],
    ['bigint', 10n],
    ['plain object without then', { a: 1 }],
    ['object with non-function then', { then: 42 }],
    ['array without then', [1, 2, 3]],
    ['plain function', () => {}],
    ['function with non-function then', Object.assign(() => {}, { then: 42 })],
    ['built-in object (Date)', new Date()],
  ])('returns false for %s', (_label, value) => {
    expect(isPromise(value)).toBe(false);
  });
});

describe('shallowEqual', () => {
  it.each<[string, unknown, unknown, boolean]>([
    ['identical number', 1, 1, true],
    ['identical undefined', undefined, undefined, true],
    ['identical null', null, null, true],
    ['different numbers', 1, 2, false],
    ['different strings', 'a', 'b', false],
    ['different booleans', true, false, false],
    ['null vs undefined', null, undefined, false],
    ['NaN vs NaN (Object.is)', Number.NaN, Number.NaN, true],
    ['+0 vs -0 (Object.is)', 0, -0, false],
    ['-0 vs +0 (Object.is)', -0, 0, false],
  ])('handles primitive comparison: %s', (_label, a, b, expected) => {
    expect(shallowEqual(a, b)).toBe(expected);
  });

  it('compares plain objects by own keys and Object.is values', () => {
    const shared = { a: 1 };
    expect(shallowEqual(shared, shared)).toBe(true);
    expect(shallowEqual({}, {})).toBe(true);
    expect(shallowEqual({ a: 1, b: 2 }, { a: 1, b: 2 })).toBe(true);
    expect(shallowEqual({ a: 1 }, { b: 1 })).toBe(false);
    expect(shallowEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(shallowEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(shallowEqual({ a: Number.NaN }, { a: Number.NaN })).toBe(true);
    expect(shallowEqual({ a: 0 }, { a: -0 })).toBe(false);
  });

  it('returns false for mixed object and primitive values', () => {
    expect(shallowEqual({ a: 1 }, 1)).toBe(false);
    expect(shallowEqual(1, { a: 1 })).toBe(false);
    expect(shallowEqual({}, null)).toBe(false);
  });
});

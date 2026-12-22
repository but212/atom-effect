import { assertType, describe, expect, it } from 'vitest';
import {
  type Equal,
  isPromise,
  type Merge,
  mergeValues,
  type Prettify,
  shallowEqual,
  type UnionToIntersection,
} from '@/index';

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

describe('Type Guards', () => {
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
});

describe('shallowEqual', () => {
  describe('primitive comparisons', () => {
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
    ])('should handle %s', (_label, a, b, expected) => {
      expect(shallowEqual(a, b)).toBe(expected);
    });
  });

  describe('object comparisons', () => {
    it('should return true for equal objects', () => {
      expect(shallowEqual({ a: 1, b: 2 }, { a: 1, b: 2 })).toBe(true);
      expect(shallowEqual({}, {})).toBe(true);
      const testObject = { a: 1 };
      expect(shallowEqual(testObject, testObject)).toBe(true);
    });

    it('should return false for objects with different keys', () => {
      expect(shallowEqual({ a: 1 }, { b: 1 })).toBe(false);
      expect(shallowEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    });

    it('should return false for objects with different values', () => {
      expect(shallowEqual({ a: 1 }, { a: 2 })).toBe(false);
    });

    it.each<[string, Record<string, unknown>, Record<string, unknown>, boolean]>([
      ['NaN values', { a: Number.NaN }, { a: Number.NaN }, true],
      ['signed zeros', { a: 0 }, { a: -0 }, false],
    ])('should handle %s in objects using Object.is', (_label, a, b, expected) => {
      expect(shallowEqual(a, b)).toBe(expected);
    });
  });

  describe('mixed type comparisons', () => {
    it('should return false if one is an object and the other is not', () => {
      expect(shallowEqual({ a: 1 }, 1)).toBe(false);
      expect(shallowEqual(1, { a: 1 })).toBe(false);
      expect(shallowEqual({}, null)).toBe(false);
    });
  });
});

describe('mergeValues', () => {
  it('should correctly merge object-based sources', () => {
    const first = { value: { x: 1 } };
    const second = { value: { y: 2 } };
    expect(mergeValues([first, second], (source) => source.value)).toEqual({ x: 1, y: 2 });
  });

  it('should fall back to indexed properties when merging primitive values', () => {
    expect(mergeValues([42, 'hello'], (v) => v)).toEqual({ '0': 42, '1': 'hello' });
  });

  it('should support custom reader strategies such as peek', () => {
    const source = { peek: () => ({ value: 1 }) };
    expect(mergeValues([source], (item) => item.peek())).toEqual({ value: 1 });
  });
});

describe('Type Utilities', () => {
  describe('Logic Primitives', () => {
    it('Equal should detect exact identity', () => {
      assertType<Equal<string, string>>(true);
      assertType<Equal<string, number>>(false);
      assertType<Equal<{ a: number }, { a: number }>>(true);

      // Strict cases
      assertType<Equal<ReturnType<typeof JSON.parse>, unknown>>(false);
      assertType<Equal<{ readonly a: number }, { a: number }>>(false);
    });
  });

  describe('Structural Utilities', () => {
    it('UnionToIntersection should convert unions to intersections', () => {
      type UnionType = { a: string } | { b: number };
      type IntersectionType = { a: string } & { b: number };
      assertType<Equal<UnionToIntersection<UnionType>, IntersectionType>>(true);
    });

    it('Prettify should resolve intersections into a single flat object', () => {
      type IntersectedType = { a: string } & { b: number };
      type PrettifiedType = Prettify<IntersectedType>;
      // Even though IntersectedType and PrettifiedType are structurally the same,
      // Prettify makes them a single object type.
      assertType<Equal<PrettifiedType, { a: string; b: number }>>(true);
    });

    it('Merge should flatten unions into a single intersected object type', () => {
      type UnionType = { a: string } | { b: number };
      type MergedType = Merge<UnionType>;
      assertType<Equal<MergedType, { a: string; b: number }>>(true);
    });
  });
});

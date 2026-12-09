/**
 * @fileoverview Symbol Branding Tests
 */

import { describe, expect, it } from 'vitest';
import {
  atom,
  BRAND,
  BrandFlags,
  computed,
  effect,
  isAtom,
  isComputed,
  isEffect,
  isPromise,
  isWritable,
} from '@/index';
import { mergeAtomValues, nextSmi } from '@/utils';

describe('Core Symbols & Branding', () => {
  describe('BRAND & BrandFlags', () => {
    it('uses Symbol.for to ensure stability across realms/versions', () => {
      expect(BRAND).toBe(Symbol.for('atom-effect/brand'));
    });

    it('defines distinct bitwise flags for each brand', () => {
      const flags = [BrandFlags.Atom, BrandFlags.Writable, BrandFlags.Computed, BrandFlags.Effect];
      const uniqueFlags = new Set(flags);
      expect(uniqueFlags.size).toBe(flags.length);

      let combined = 0;
      for (const flag of flags) {
        expect(combined & flag).toBe(0);
        combined |= flag;
      }
    });
  });

  describe('isAtom() / isWritable() / isComputed() / isEffect()', () => {
    it.each([
      {
        label: 'writable atoms with Atom and Writable flags',
        create: () => atom(42),
        expectedFlags: BrandFlags.Atom | BrandFlags.Writable,
        expectedAtom: true,
        expectedWritable: true,
        expectedComputed: false,
        expectedEffect: false,
      },
      {
        label: 'computed atoms with Atom and Computed flags',
        create: () => computed(() => 100),
        expectedFlags: BrandFlags.Atom | BrandFlags.Computed,
        expectedAtom: true,
        expectedWritable: false,
        expectedComputed: true,
        expectedEffect: false,
      },
      {
        label: 'effects with Effect flag only',
        create: () => effect(() => {}),
        expectedFlags: BrandFlags.Effect,
        expectedAtom: false,
        expectedWritable: false,
        expectedComputed: false,
        expectedEffect: true,
      },
    ])(
      'stamps $label',
      ({
        create,
        expectedFlags,
        expectedAtom,
        expectedWritable,
        expectedComputed,
        expectedEffect,
      }) => {
        const instance = create() as { [BRAND]: number; dispose?: () => void };
        expect(instance[BRAND]).toBe(expectedFlags);
        expect(isAtom(instance)).toBe(expectedAtom);
        expect(isWritable(instance)).toBe(expectedWritable);
        expect(isComputed(instance)).toBe(expectedComputed);
        expect(isEffect(instance)).toBe(expectedEffect);
        instance.dispose?.();
      }
    );

    it('does not identify plain objects as atoms even if they mimic the shape', () => {
      const fakeAtom = {
        value: 1,
        subscribe: () => () => {},
        peek: () => 1,
        subscriberCount: () => 0,
      };

      expect((fakeAtom as { [BRAND]?: unknown })[BRAND]).toBeUndefined();

      expect(isAtom(fakeAtom)).toBe(false);
      expect(isWritable(fakeAtom)).toBe(false);
      expect(isComputed(fakeAtom)).toBe(false);
      expect(isEffect(fakeAtom)).toBe(false);
    });
  });

  describe('brand edge cases', () => {
    it('rejects values with a non-numeric or undefined brand', () => {
      expect(isAtom({ [BRAND]: 'atom' })).toBe(false);
      expect(isAtom({ [BRAND]: undefined })).toBe(false);
      expect(isAtom({ [BRAND]: BrandFlags.Computed })).toBe(false);
      expect(isAtom(null)).toBe(false);
      expect(isAtom(1)).toBe(false);
      expect(isEffect(undefined)).toBe(false);
    });

    it.each([
      [Promise.resolve(), true, 'native promise'],
      [{ then: () => {} }, true, 'thenable'],
      [{}, false, 'plain object'],
    ])('isPromise returns %s for %s', (input, expected, _desc) => {
      expect(isPromise(input)).toBe(expected);
    });

    it('accepts branded functions', () => {
      const branded = Object.assign(() => {}, { [BRAND]: BrandFlags.Atom });
      expect(isAtom(branded)).toBe(true);
      expect(isWritable(branded)).toBe(false);
    });
  });

  describe('Utility Helpers', () => {
    describe('nextSmi', () => {
      it('should increment SMI values normally', () => {
        expect(nextSmi(1)).toBe(2);
      });

      it('should wrap around to 1 when next reaches 0 (overflow SMI_MAX)', () => {
        // SMI_MAX is 0x3fffffff
        expect(nextSmi(0x3fffffff)).toBe(1);
      });
    });

    describe('mergeAtomValues', () => {
      it('should correctly merge object-based atoms', () => {
        const firstAtom = atom({ x: 1 });
        const secondAtom = atom({ y: 2 });
        const mergedResult = mergeAtomValues([firstAtom, secondAtom]);
        expect(mergedResult).toEqual({ x: 1, y: 2 });
      });

      it('should fall back to indexed properties when merging primitive values', () => {
        const firstAtom = atom(42);
        const secondAtom = atom('hello');
        const mergedResult = mergeAtomValues([firstAtom, secondAtom]);
        expect(mergedResult).toEqual({ '0': 42, '1': 'hello' });
      });

      it('should use peek when peek parameter is true', () => {
        const someAtom = atom({ value: 1 });
        const mergedResult = mergeAtomValues([someAtom], true);
        expect(mergedResult).toEqual({ value: 1 });
      });
    });
  });
});

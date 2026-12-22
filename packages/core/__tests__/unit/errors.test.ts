/**
 * @fileoverview Error Handling System Tests
 */

import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { isSystemError, wrapError } from '@/errors';
import {
  AtomError,
  ComputedError,
  EffectError,
  getErrorChain,
  SchedulerError,
  serializeError,
} from '@/index';

describe('Error Handling System', () => {
  describe('Error classes (AtomError, ComputedError, etc.)', () => {
    const errorTypes = [
      { Class: AtomError, name: 'AtomError', recoverable: true },
      { Class: ComputedError, name: 'ComputedError', recoverable: true },
      { Class: EffectError, name: 'EffectError', recoverable: false },
      { Class: SchedulerError, name: 'SchedulerError', recoverable: false },
    ] as const;

    it.each(errorTypes)(
      '$name confirms inheritance, default state, and optional parameters',
      ({ Class, name, recoverable: defaultRecoverable }) => {
        const cause = new Error('root');

        const error = new Class('msg', { cause });
        expect(error).toBeInstanceOf(AtomError);
        expect(error.name).toBe(name);
        expect(error.recoverable).toBe(defaultRecoverable);
        expect(error.cause).toBe(cause);

        const custom = new Class('msg', {
          cause: null,
          recoverable: !defaultRecoverable,
          code: 'ERR_CODE',
        });
        expect(custom.recoverable).toBe(!defaultRecoverable);
        expect(custom.code).toBe('ERR_CODE');
      }
    );
  });

  describe('getErrorChain() / serializeError()', () => {
    it('getErrorChain handles falsy causes and prevents circular loops', () => {
      expect(getErrorChain(new AtomError('m', { cause: 0 }))[1]).toBe(0);

      const firstError = new AtomError('1');
      const secondError = new AtomError('2', { cause: firstError });
      Reflect.set(firstError, 'cause', secondError);

      const chain = getErrorChain(firstError);
      expect(chain).toHaveLength(2);
      expect(chain[chain.length - 1]).toBe(secondError);
    });

    it('deeply serializes complex error chains to JSON', () => {
      const topError = new AtomError('top', {
        cause: new ComputedError('mid', {
          cause: new TypeError('native'),
          recoverable: true,
          code: 'C1',
        }),
      });
      const json = serializeError(topError);

      expect(json.message).toBe('top');
      const mid = (json as { cause?: { code?: string; cause?: { name?: string; stack?: string } } })
        .cause;
      expect(mid?.code).toBe('C1');
      expect(mid?.cause?.name).toBe('TypeError');
      expect(mid?.cause?.stack).toBeDefined();
    });

    it('normalizes circular object graphs nested in an Error cause', () => {
      const cause: Record<string, unknown> = {};
      const shared = { value: 1 };
      const circularArray: unknown[] = [cause];
      cause.self = cause;
      cause.first = shared;
      cause.second = shared;
      cause.items = circularArray;

      const error = new Error('outer', { cause });
      const serialized = serializeError(error) as {
        cause: {
          self: { message: string };
          first: { value: number };
          second: { message: string };
          items: { message: string }[];
        };
      };

      expect(serialized.cause.first).toEqual({ value: 1 });
      expect(serialized.cause.first).not.toBe(shared);
      expect(serialized.cause.self.message).toBe('[Circular Reference]');
      expect(serialized.cause.second).toEqual({ value: 1 });
      expect(serialized.cause.second).not.toBe(shared);
      expect(serialized.cause.items[0]?.message).toBe('[Circular Reference]');
      expect(() => JSON.stringify(serialized)).not.toThrow();
    });

    it('serializeError normalizes non-Error values and guards circular plain objects', () => {
      const testObject = { x: 1 };
      expect(serializeError(testObject)).toEqual(testObject);
      expect(serializeError(123)).toBe(123);
      expect(serializeError('hello')).toBe('hello');

      const circularPlain: Record<string, unknown> = { a: 1 };
      circularPlain.self = circularPlain;
      const serialized = serializeError(circularPlain) as {
        a: number;
        self: { message: string };
      };
      expect(serialized.a).toBe(1);
      expect(serialized.self.message).toBe('[Circular Reference]');
      expect(() => JSON.stringify(serialized)).not.toThrow();
    });

    it('serializeError handles circular reference metadata correctly', () => {
      const circularErr = new Error('circular error');
      circularErr.name = 'MyCustomError';
      const circularErrExt = circularErr as unknown as Record<string, unknown>;
      circularErrExt.recoverable = false;
      circularErrExt.code = 'ERR_CODE';
      circularErrExt.cause = circularErr;

      const serialized = serializeError(circularErr);

      expect(serialized.cause).toEqual({
        name: 'MyCustomError',
        message: '[Circular Reference]',
        recoverable: false,
        code: 'ERR_CODE',
      });
    });
  });

  describe('wrapError() / isSystemError()', () => {
    it('does not special-case _tag-branded plain objects', () => {
      const wrapped = wrapError(
        { _tag: 'FooError', name: 'Foo', message: 'm', code: 'X' },
        AtomError,
        'ctx'
      );

      expect(wrapped.message).toBe('Unexpected error (ctx): [object Object]');
      expect(wrapped.recoverable).toBe(true);
      expect(wrapped.code).toBeUndefined();
    });

    it('should respect custom recoverable properties on standard Error objects', () => {
      const stdError = new Error('Some standard error');
      (stdError as { recoverable?: boolean }).recoverable = false;

      const wrapped = wrapError(stdError, AtomError, 'ctx');
      expect(wrapped.recoverable).toBe(false);
    });

    it('wrapError preserves EffectError default recoverable: false for standard errors', () => {
      const wrapped = wrapError(new TypeError('boom'), EffectError, 'Effect: run');
      expect(wrapped).toBeInstanceOf(EffectError);
      expect(wrapped.recoverable).toBe(false);
    });

    it('identifies cross-realm error objects correctly', () => {
      const context = vm.createContext();
      const crossRealmError = vm.runInContext('new Error("cross-realm")', context);

      expect(crossRealmError instanceof Error).toBe(false);
      const wrapped = wrapError(crossRealmError, AtomError, 'ctx');
      expect(wrapped.message).toBe('Error (ctx): cross-realm');
    });

    it('identifies cross-realm system errors (RangeError, ReferenceError, SyntaxError)', () => {
      const context = vm.createContext();
      const crossRangeError = vm.runInContext('new RangeError("oob")', context);
      const crossTypeError = vm.runInContext('new TypeError("type")', context);

      expect(crossRangeError instanceof RangeError).toBe(false);
      expect(isSystemError(crossRangeError)).toBe(true);
      expect(isSystemError(crossTypeError)).toBe(false);
    });

    it.each([
      ['null', null, ''],
      ['undefined', undefined, ''],
      ['number', 123, '123'],
      ['string', 'some raw error', 'some raw error'],
    ])('handles unexpected %s input for wrapError', (_label, input, expectedMessage) => {
      const wrapped = wrapError(input, AtomError, 'ctx');
      expect(wrapped.message).toBe(`Unexpected error (ctx): ${expectedMessage}`);
    });

    it('should handle Object.create(null) as input without throwing', () => {
      const nullProtoError = Object.create(null);
      nullProtoError.message = 'No prototype message';

      expect(() => {
        const wrapped = wrapError(nullProtoError, AtomError, 'ctx');
        expect(wrapped.message).toBe('Unexpected error (ctx): ');
      }).not.toThrow();
    });
  });
});

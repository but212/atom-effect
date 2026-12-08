import { describe, expect, it } from 'vitest';
import { Result } from '@/index';

// Logic: Shared test value that throws during string conversion to test error-handling robustness
const NON_STRINGIFIABLE = {
  get toString() {
    return null;
  },
};

describe('Result<T, E>', () => {
  describe('Factories & Constructors', () => {
    it('Result.ok() should wrap present values and reuse immutable VOID_SUCCESS singleton', () => {
      const successResult = Result.ok(10);
      expect(successResult).toMatchObject({ ok: true, value: 10 });

      const voidResult1 = Result.ok(undefined);
      const voidResult2 = Result.ok(undefined);
      expect(voidResult1).toBe(voidResult2);
      expect(() => {
        (voidResult1 as { value: unknown }).value = 1;
      }).toThrow();
    });

    it('Result.err() should wrap failure values into the Err variant', () => {
      const errorResult = Result.err('failure');
      expect(errorResult).toMatchObject({ ok: false, error: 'failure' });
    });
  });

  describe('Extraction', () => {
    it('Result.unwrap() should return the value or throw error', () => {
      expect(Result.unwrap(Result.ok(42))).toBe(42);
      expect(() => Result.unwrap(Result.err('fail'))).toThrow();
    });
  });

  describe('tryCatch()', () => {
    it('should capture synchronous success and failure', () => {
      const successResult = Result.tryCatch(() => 42);
      expect(successResult).toMatchObject(Result.ok(42));

      const error = new Error('fail');
      const errorResult = Result.tryCatch(() => {
        throw error;
      });
      expect(errorResult).toMatchObject(Result.err(error));
    });

    it.each<[string, unknown, string]>([
      ['string', 'not an error object', 'not an error object'],
      ['plain object', { key: 'value' }, '[object Object]'],
      ['null', null, 'Unknown error'],
      ['undefined', undefined, 'Unknown error'],
      ['non-stringifiable object', NON_STRINGIFIABLE, 'Unknown error'],
    ])(
      'should normalize thrown %s into Error and preserve cause',
      (_label, thrown, expectedMessage) => {
        const errorResult = Result.tryCatch(() => {
          throw thrown;
        });
        expect(errorResult.ok).toBe(false);
        if (!errorResult.ok) {
          expect(errorResult.error).toBeInstanceOf(Error);
          expect(errorResult.error.message).toBe(expectedMessage);
          expect(errorResult.error.cause).toBe(thrown);
        }
      }
    );
  });
});

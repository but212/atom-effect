import { describe, expect, it, vi } from 'vitest';
import { AsyncState, IS_DEV } from '@/index';

const DEV_INDICATORS = ['__ATOM_DEBUG__', '__DEV__', 'sessionStorage'] as const;

type GlobalValues = Record<string, unknown>;

function isolateDevIndicators(): () => void {
  const target = globalThis as GlobalValues;
  const snapshots = DEV_INDICATORS.map((key) => ({
    key,
    hadValue: Object.hasOwn(target, key),
    value: target[key],
  }));

  for (const key of DEV_INDICATORS) Reflect.deleteProperty(target, key);

  return () => {
    for (const snapshot of snapshots) {
      if (snapshot.hadValue) target[snapshot.key] = snapshot.value;
      else Reflect.deleteProperty(target, snapshot.key);
    }
  };
}

describe('Constants Integrity', () => {
  describe('AsyncState', () => {
    it('should expose exactly the four lifecycle states with distinct values', () => {
      expect(Object.keys(AsyncState).sort()).toEqual(['IDLE', 'PENDING', 'REJECTED', 'RESOLVED']);
      expect(new Set(Object.values(AsyncState)).size).toBe(4);
    });

    it('should be strictly frozen to prevent tampering', () => {
      expect(Object.isFrozen(AsyncState)).toBe(true);
    });
  });

  describe('IS_DEV', () => {
    it('should be correctly evaluated as a boolean', () => {
      expect(typeof IS_DEV).toBe('boolean');
    });

    const mockSessionStorage = {
      getItem: (key: string) => (key === '__ATOM_DEBUG__' ? 'true' : null),
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
      length: 1,
      key: () => null,
    };

    it.each([
      ['__ATOM_DEBUG__ is set on globalThis', '__ATOM_DEBUG__', true, true],
      ['sessionStorage has __ATOM_DEBUG__', 'sessionStorage', mockSessionStorage, true],
      ['__DEV__ is defined', '__DEV__', true, true],
      ['all dev indicators are missing', null, undefined, false],
    ] as const)(
      'should evaluate to %s when %s',
      async (_desc, globalKey, globalValue, expected) => {
        const originalDevFlag = import.meta.env?.DEV;
        const restoreDevIndicators = isolateDevIndicators();
        try {
          vi.resetModules();
          vi.stubEnv('NODE_ENV', 'production');
          if (import.meta.env) {
            // @ts-expect-error - modifying readonly property for testing
            import.meta.env.DEV = false;
          }

          if (globalKey !== null) {
            vi.stubGlobal(globalKey, globalValue);
          }
          const constantsModule = await import('../../src/constants');
          expect(constantsModule.IS_DEV).toBe(expected);
        } finally {
          vi.unstubAllEnvs();
          vi.unstubAllGlobals();
          if (import.meta.env) {
            // @ts-expect-error - restoring readonly property
            import.meta.env.DEV = originalDevFlag;
          }
          restoreDevIndicators();
        }
      }
    );
  });
});

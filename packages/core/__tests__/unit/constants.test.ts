import { describe, expect, it, vi } from 'vitest';
import { AsyncState } from '@/index';

const DEV_INDICATORS = ['__DEV__'] as const;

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
    it.each([
      ['__DEV__ is defined', 'production', '__DEV__', true, true],
      ['all dev indicators are missing', 'production', null, undefined, false],
      ['NODE_ENV is unset and no dev flags exist', undefined, null, undefined, false],
    ] as const)(
      'should evaluate IS_DEV when %s',
      async (_desc, nodeEnv, globalKey, globalValue, expectedIsDev) => {
        const originalDevFlag = import.meta.env?.DEV;
        const originalNodeEnv = process.env.NODE_ENV;
        const target = globalThis as Record<string, unknown>;
        const snapshots = DEV_INDICATORS.map((key) => ({
          key,
          hadValue: Object.hasOwn(target, key),
          value: target[key],
        }));
        for (const key of DEV_INDICATORS) Reflect.deleteProperty(target, key);
        try {
          vi.resetModules();
          if (nodeEnv === undefined) {
            delete process.env.NODE_ENV;
          } else {
            vi.stubEnv('NODE_ENV', nodeEnv);
          }
          if (import.meta.env) {
            // @ts-expect-error - modifying readonly property for testing
            import.meta.env.DEV = false;
          }

          if (globalKey !== null) {
            vi.stubGlobal(globalKey, globalValue);
          }
          const constantsModule = await import('../../src/internal/constants');
          expect(constantsModule.IS_DEV).toBe(expectedIsDev);
        } finally {
          vi.unstubAllEnvs();
          vi.unstubAllGlobals();
          if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
          else process.env.NODE_ENV = originalNodeEnv;
          if (import.meta.env) {
            // @ts-expect-error - restoring readonly property
            import.meta.env.DEV = originalDevFlag;
          }
          for (const snapshot of snapshots) {
            if (snapshot.hadValue) target[snapshot.key] = snapshot.value;
            else Reflect.deleteProperty(target, snapshot.key);
          }
        }
      }
    );
  });
});

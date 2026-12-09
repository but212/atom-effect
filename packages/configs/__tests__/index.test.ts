import type { LibraryOptions, UserConfig } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import type { ViteUserConfig } from 'vitest/config';

const { mockDts } = vi.hoisted(() => {
  return { mockDts: vi.fn().mockReturnValue({ name: 'unplugin-dts' }) };
});

vi.mock('unplugin-dts/vite', () => ({
  default: mockDts,
}));

import {
  baseCoverageExclusionPatterns,
  defineViteConfig,
  defineVitestBenchConfig,
  defineVitestConfig,
  getBaseViteConfig,
  getBaseVitestBenchmarkConfig,
  getBaseVitestConfig,
  getResolveConfig,
  toKebabCase,
} from '../src/index.js';

type ConfigFactory<T> = () => T | Promise<T>;

const runFactory = <T>(factory: unknown) => (factory as ConfigFactory<T>)();

const TEST_DIRECTORY_PATH = '/test/dir';
const TEST_PACKAGE_NAME = 'TestPackage';
const TEST_KEBAB_NAME = 'test-package';

describe('packages/configs', () => {
  describe('utility helpers', () => {
    describe('toKebabCase', () => {
      it.each([
        ['MyLibrary', 'my-library'],
        ['someCoolName', 'some-cool-name'],
        ['already-kebab', 'already-kebab'],
        ['lowercase', 'lowercase'],
        ['APIClient', 'api-client'],
        ['MyJSONParser', 'my-json-parser'],
        ['AtomEffectJQuery', 'atom-effect-jquery'],
      ])('should convert "%s" to "%s"', (input, expected) => {
        expect(toKebabCase(input)).toBe(expected);
      });
    });

    describe('getResolveConfig', () => {
      it('should generate resolve alias config pointing to package src', () => {
        expect(getResolveConfig(TEST_DIRECTORY_PATH)).toEqual({
          alias: {
            '@': `${TEST_DIRECTORY_PATH}/src`,
          },
        });
      });

      it('should normalize path separators to forward slashes on Windows', () => {
        const windowsPath = 'C:\\Users\\redog\\project\\atom-effect';
        const resolveConfig = getResolveConfig(windowsPath);
        expect(resolveConfig.alias['@']).toBe('C:/Users/redog/project/atom-effect/src');
      });
    });
  });

  describe('synchronous base config exports', () => {
    it('returns a Vite library config directly', () => {
      const config = getBaseViteConfig({
        packageDir: TEST_DIRECTORY_PATH,
        name: TEST_PACKAGE_NAME,
        buildTarget: 'lib',
      });
      expect(config.build?.lib).toMatchObject({ formats: ['es', 'cjs'] });
    });

    it('returns a Vitest coverage config directly', () => {
      expect(getBaseVitestConfig(TEST_DIRECTORY_PATH).test?.coverage?.provider).toBe('v8');
    });

    it('returns a Vitest benchmark config directly', () => {
      expect(getBaseVitestBenchmarkConfig(TEST_DIRECTORY_PATH).test?.benchmark?.include).toEqual([
        '__benchmarks__/**/*.bench.ts',
      ]);
    });
  });

  describe('vite config helpers', () => {
    describe('defineViteConfig base configuration', () => {
      it('should generate configuration with default parameters', async () => {
        const viteConfig = await runFactory<UserConfig>(
          defineViteConfig({
            packageDir: TEST_DIRECTORY_PATH,
            name: TEST_PACKAGE_NAME,
          })
        );

        expect(viteConfig.resolve?.alias).toEqual({ '@': `${TEST_DIRECTORY_PATH}/src` });
        expect(viteConfig.build?.target).toBe('ES2022');
        expect(viteConfig.build?.sourcemap).toBe(true);
        expect(viteConfig.build?.outDir).toBe('dist');

        const libraryOptions = viteConfig.build?.lib as LibraryOptions;
        expect(libraryOptions).toBeTypeOf('object');
        expect(libraryOptions.entry).toBe(`${TEST_DIRECTORY_PATH}/src/index.ts`);
        expect(libraryOptions.name).toBe(TEST_PACKAGE_NAME);
        expect(libraryOptions.formats).toEqual(['es']);
      });

      it.each([
        {
          label: 'uses kebab-case for UMD builds',
          options: { formats: ['umd'] as NonNullable<LibraryOptions['formats']> },
          cases: [
            ['umd', `${TEST_KEBAB_NAME}.min.js`],
            ['es', 'index.mjs'],
            ['cjs', 'index.cjs'],
          ] as const,
        },
        {
          label: 'applies custom libFileNames overrides',
          options: { libFileNames: { es: 'custom.js' } },
          cases: [
            ['es', 'custom.js'],
            ['umd', `${TEST_KEBAB_NAME}.min.js`],
          ] as const,
        },
      ])('should format fileName ($label)', async ({ options, cases }) => {
        const viteConfig = await runFactory<UserConfig>(
          defineViteConfig({
            packageDir: TEST_DIRECTORY_PATH,
            name: TEST_PACKAGE_NAME,
            ...options,
          })
        );

        const libraryOptions = viteConfig.build?.lib as LibraryOptions;
        expect(libraryOptions).toBeTypeOf('object');
        const getFileName = libraryOptions.fileName as (
          format: string,
          entryName: string
        ) => string;
        expect(getFileName).toBeTypeOf('function');
        for (const [format, expected] of cases) {
          expect(getFileName(format, 'index')).toBe(expected);
        }
      });

      describe('buildTarget options', () => {
        it.each([
          { buildTarget: 'bundle' as const, formats: ['umd'] },
          { buildTarget: 'lib' as const, formats: ['es', 'cjs'] },
        ])('should structure formats for $buildTarget target', async ({ buildTarget, formats }) => {
          const viteConfig = await runFactory<UserConfig>(
            defineViteConfig({
              packageDir: TEST_DIRECTORY_PATH,
              name: TEST_PACKAGE_NAME,
              buildTarget,
            })
          );

          const libraryOptions = viteConfig.build?.lib as LibraryOptions;
          expect(libraryOptions).toBeTypeOf('object');
          expect(libraryOptions.formats).toEqual(formats);
        });

        it('should configure settings and resolve tsconfigPath for types target', async () => {
          mockDts.mockClear();
          const viteConfig = await runFactory<UserConfig>(
            defineViteConfig({
              packageDir: TEST_DIRECTORY_PATH,
              name: TEST_PACKAGE_NAME,
              buildTarget: 'types',
            })
          );
          expect(viteConfig.build?.emptyOutDir).toBe(true);
          expect(viteConfig.plugins).toHaveLength(1);
          expect(mockDts).toHaveBeenCalledWith(
            expect.objectContaining({
              tsconfigPath: `${TEST_DIRECTORY_PATH}/tsconfig.build.json`,
            })
          );
        });
      });
    });

    describe('defineViteConfig', () => {
      it('should merge user overrides into the base configuration', async () => {
        const configFactory = defineViteConfig(
          { packageDir: TEST_DIRECTORY_PATH, name: TEST_PACKAGE_NAME },
          { build: { target: 'ES2020', minify: false } }
        );

        expect(typeof configFactory).toBe('function');
        const viteConfig = await runFactory<UserConfig>(configFactory);

        expect(viteConfig.build?.target).toBe('ES2020');
        expect(viteConfig.build?.minify).toBe(false);
        expect(viteConfig.resolve?.alias).toEqual({ '@': `${TEST_DIRECTORY_PATH}/src` });
      });

      it('should support an override factory function receiving BuildEnv', async () => {
        const configFactory = defineViteConfig(
          { packageDir: TEST_DIRECTORY_PATH, name: TEST_PACKAGE_NAME, buildTarget: 'bundle' },
          ({ isBundle }) => ({
            build: {
              minify: isBundle,
            },
          })
        );

        const viteConfig = await runFactory<UserConfig>(configFactory);
        expect(viteConfig.build?.minify).toBe(true);
      });

      it.each([
        { target: 'bundle', formats: ['umd'] },
        { target: undefined, formats: ['es'] },
      ])('shares one build target ($target)', async ({ target, formats }) => {
        const options = { packageDir: TEST_DIRECTORY_PATH, name: TEST_PACKAGE_NAME };
        vi.stubEnv('BUILD_TARGET', target);
        try {
          const viteConfig = await runFactory<UserConfig>(
            defineViteConfig(options, ({ isBundle }) => {
              vi.stubEnv('BUILD_TARGET', 'lib');
              return { build: { minify: isBundle } };
            })
          );

          expect(viteConfig.build?.minify).toBe(target === 'bundle');
          expect(viteConfig.build?.lib).toMatchObject({ formats });
        } finally {
          vi.unstubAllEnvs();
        }
      });

      it('should construct the base configuration after the override factory runs', async () => {
        const baseOptions = {
          packageDir: TEST_DIRECTORY_PATH,
          name: TEST_PACKAGE_NAME,
          buildTarget: 'lib',
          formats: ['es', 'cjs'] satisfies LibraryOptions['formats'],
        };
        const viteConfig = await runFactory<UserConfig>(
          defineViteConfig(baseOptions, () => {
            baseOptions.formats = ['es'];
            return {};
          })
        );

        expect(viteConfig.build?.lib).toEqual(expect.objectContaining({ formats: ['es'] }));
      });
    });
  });

  describe('defineVitestConfig', () => {
    it('should generate base vitest config with default coverage options', async () => {
      const vitestConfig = await runFactory<ViteUserConfig>(
        defineVitestConfig(TEST_DIRECTORY_PATH)
      );
      expect(vitestConfig.resolve?.alias).toEqual({ '@': `${TEST_DIRECTORY_PATH}/src` });
      expect(vitestConfig.test?.globals).toBe(true);
      expect(vitestConfig.test?.coverage?.provider).toBe('v8');
      expect(vitestConfig.test?.coverage?.exclude).toBe(baseCoverageExclusionPatterns);
    });

    it('should merge Vitest overrides successfully', async () => {
      const configFactory = defineVitestConfig(TEST_DIRECTORY_PATH, {
        test: {
          environment: 'jsdom',
          globals: false,
        },
      });

      expect(typeof configFactory).toBe('function');
      const vitestConfig = await runFactory<ViteUserConfig>(configFactory);

      expect(vitestConfig.test?.environment).toBe('jsdom');
      expect(vitestConfig.test?.globals).toBe(false);
      expect(vitestConfig.resolve?.alias).toEqual({ '@': `${TEST_DIRECTORY_PATH}/src` });
    });
  });

  describe('defineVitestBenchConfig', () => {
    it('should generate base benchmarking configurations', async () => {
      const vitestConfig = await runFactory<ViteUserConfig>(
        defineVitestBenchConfig(TEST_DIRECTORY_PATH)
      );
      expect(vitestConfig.resolve?.alias).toEqual({ '@': `${TEST_DIRECTORY_PATH}/src` });
      expect(vitestConfig.test?.benchmark?.include).toEqual(['__benchmarks__/**/*.bench.ts']);
    });

    it('should completely override the benchmark include array instead of concatenating it', async () => {
      const configFactory = defineVitestBenchConfig(TEST_DIRECTORY_PATH, {
        test: {
          benchmark: {
            include: ['my-bench.ts'],
          },
        },
      });

      expect(typeof configFactory).toBe('function');
      const vitestConfig = await runFactory<ViteUserConfig>(configFactory);
      expect(vitestConfig.test?.benchmark?.include).toEqual(['my-bench.ts']);
    });

    it('should merge other Vitest benchmark configuration properties successfully', async () => {
      const configFactory = defineVitestBenchConfig(TEST_DIRECTORY_PATH, {
        test: {
          benchmark: {
            exclude: ['**/custom-exclude/**'],
          },
        },
      });

      const vitestConfig = await runFactory<ViteUserConfig>(configFactory);
      expect(vitestConfig.test?.benchmark?.include).toEqual(['__benchmarks__/**/*.bench.ts']);
      expect(vitestConfig.test?.benchmark?.exclude).toContain('**/custom-exclude/**');
    });
  });
});

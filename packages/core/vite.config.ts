import { defineViteConfig } from '@but212/atom-effect-configs';

export default defineViteConfig(
  {
    packageDir: import.meta.dirname,
    name: 'AtomEffect',
    dtsOptions: {
      insertTypesEntry: true,
    },
  },
  ({ isBundle }) => ({
    ...(isBundle ? { define: { 'import.meta': '{}' } } : {}),
    build: {
      rollupOptions: {
        onwarn(warning, warn) {
          if (warning.code === 'EMPTY_IMPORT_META') return;
          warn(warning);
        },
        output: {
          preserveModules: false,
        },
      },
    },
  })
);

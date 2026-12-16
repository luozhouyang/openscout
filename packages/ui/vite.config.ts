import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite-plus';

export default defineConfig({
  resolve: {
    alias: {
      '@openscout/ui': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    maxWorkers: '75%',
    testTimeout: 15_000,
    hookTimeout: 15_000,
    environment: 'jsdom',
    setupFiles: ['../../tests/setup/dom.ts'],
  },
});

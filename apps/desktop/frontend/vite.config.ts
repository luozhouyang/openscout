import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import wails from '@wailsio/runtime/plugins/vite';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  plugins: [react(), tailwindcss(), wails('./bindings')],
  server: {
    host: '127.0.0.1',
    port: Number(process.env.WAILS_VITE_PORT) || 9245,
    strictPort: true,
  },
  resolve: {
    alias: {
      '@renderer': fileURLToPath(new URL('./src', import.meta.url)),
      '@openscout/ui/globals.css': fileURLToPath(
        new URL('../../../packages/ui/src/styles/globals.css', import.meta.url),
      ),
      '@openscout/ui': fileURLToPath(new URL('../../../packages/ui/src', import.meta.url)),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  test: {
    maxWorkers: '75%',
    testTimeout: 15_000,
    hookTimeout: 15_000,
    projects: [
      {
        test: {
          name: 'web',
          environment: 'jsdom',
          setupFiles: ['../../../tests/setup/dom.ts'],
          include: ['test/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
});

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite-plus';

const daemonTarget = process.env.OPEN_SCOUT_DAEMON_URL ?? 'http://127.0.0.1:47831';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@renderer': fileURLToPath(new URL('./src', import.meta.url)),
      '@openscout/ui/globals.css': fileURLToPath(
        new URL('../../packages/ui/src/styles/globals.css', import.meta.url),
      ),
      '@openscout/ui': fileURLToPath(new URL('../../packages/ui/src', import.meta.url)),
    },
  },
  server: {
    proxy: {
      '/api': { target: daemonTarget, changeOrigin: false },
      '/auth': { target: daemonTarget, changeOrigin: false },
      '/health': { target: daemonTarget, changeOrigin: false },
      '/ws': { target: daemonTarget, ws: true, changeOrigin: false },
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
          setupFiles: ['../../tests/setup/dom.ts'],
          include: ['test/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
});

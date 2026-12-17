import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    testTimeout: 15_000,
    hookTimeout: 15_000,
    projects: [
      {
        test: {
          name: 'desktop',
          environment: 'node',
          setupFiles: ['../../tests/setup/node.ts'],
          include: ['test/**/*.test.ts'],
        },
      },
    ],
  },
});

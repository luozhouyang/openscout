import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    maxWorkers: '75%',
    testTimeout: 15_000,
    hookTimeout: 15_000,
    projects: [
      {
        test: {
          name: 'server',
          environment: 'node',
          setupFiles: ['../../tests/setup/node.ts'],
          include: ['test/**/*.test.ts'],
        },
      },
    ],
  },
});

import { defineConfig } from '@playwright/test';

/**
 * Only `tests/e2e` contains Playwright specs; unit/integration tests use
 * Vitest and must not be picked up by Playwright's default test matcher.
 * Extension specs use the production loopback channel port (47831).
 */

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  workers: Number(process.env.PW_WORKERS ?? 2),
  timeout: 120_000,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
  },
});

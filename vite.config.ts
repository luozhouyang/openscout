import { defineConfig } from 'vite-plus';

export default defineConfig({
  lint: {
    ignorePatterns: [
      '**/dist/**',
      '**/dist-ssr/**',
      '**/out/**',
      '**/release/**',
      '**/coverage/**',
      // The Nimbus docs site is checked by `astro check` in its own package;
      // Astro's virtual modules (`astro:content`, `virtual:nimbus/*`) do not
      // resolve under this root type-aware lint pass.
      'apps/docs/**',
    ],
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {
    singleQuote: true,
    // Nimbus scaffolds its own formatting (double quotes, `.astro`/`.mdx`
    // layout). Leave the docs site to its own tooling rather than rewriting
    // generated files from the repository root.
    ignorePatterns: [
      'apps/docs/**',
      // Captured fixtures are machine-generated and hashed byte-for-byte in
      // their manifest; reformatting them would invalidate every SHA-256.
      'tests/fixtures/social/captured/**/*.json',
    ],
  },
  run: {
    cache: true,
  },
  test: {
    // Vitest defaults to very few workers here; the suite is dominated by
    // per-file jsdom setup, so parallel files are the main lever. Percentages
    // keep CI machines with fewer cores from over-subscribing.
    maxWorkers: '75%',
    // Parallel workers on a busy machine can starve a condition past the 1s
    // `vi.waitFor` default; keep the suite resilient without masking a hang.
    testTimeout: 15_000,
    hookTimeout: 15_000,
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          setupFiles: ['./tests/setup/node.ts'],
          // Renderer tests need jsdom (`window`, DOM events); the desktop
          // package config routes them to its `renderer` project. Keep the
          // root convenience projects consistent so a plain `.test.ts` under
          // `src/renderer` is not run in the node environment.
          exclude: ['**/node_modules/**', 'apps/desktop/src/renderer/**'],
          include: [
            'tests/**/*.test.ts',
            'packages/**/*.test.ts',
            'apps/desktop/**/*.test.ts',
            'tools/**/*.test.ts',
            'resources/**/*.test.ts',
          ],
        },
      },
      {
        test: {
          name: 'dom',
          environment: 'jsdom',
          setupFiles: ['./tests/setup/dom.ts'],
          include: [
            'packages/ui/**/*.test.{ts,tsx}',
            'apps/desktop/src/renderer/**/*.test.{ts,tsx}',
          ],
        },
      },
      {
        test: {
          name: 'extension',
          environment: 'jsdom',
          setupFiles: ['./tests/setup/extension.ts'],
          include: ['apps/extension/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
});

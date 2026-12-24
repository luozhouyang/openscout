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
      'apps/desktop/frontend/bindings/**',
      'apps/desktop/build/**',
      'apps/desktop/sqlc.yaml',
      'apps/desktop/internal/channel/testdata/**',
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
      'apps/desktop/frontend/bindings/**',
      'apps/desktop/build/**',
      'apps/desktop/sqlc.yaml',
      'apps/desktop/internal/channel/testdata/**',
      // Captured fixtures are machine-generated and hashed byte-for-byte in
      // their manifest; reformatting them would invalidate every SHA-256.
      'tests/fixtures/social/captured/**/*.json',
    ],
  },
  run: {
    cache: true,
  },
  test: {
    maxWorkers: '75%',
    testTimeout: 15_000,
    hookTimeout: 15_000,
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          setupFiles: ['./tests/setup/node.ts'],
          exclude: [
            '**/node_modules/**',
            'apps/desktop/frontend/**',
            'apps/extension/**',
            'packages/ui/**',
          ],
          include: [
            'tests/setup/**/*.test.ts',
            'tests/fixtures/**/*.test.ts',
            'tools/**/*.test.ts',
          ],
        },
      },
      {
        test: {
          name: 'dom',
          environment: 'jsdom',
          setupFiles: ['./tests/setup/dom.ts'],
          include: ['packages/ui/**/*.test.{ts,tsx}'],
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

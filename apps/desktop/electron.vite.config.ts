import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import { existsSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { Plugin } from 'vite';

import { productionContentSecurityPolicy } from './src/main/security/csp-policy';

/**
 * Workspace packages export raw TypeScript from `src/`. Externalizing them
 * would ship `.ts` files inside `app/node_modules` where Electron's Node
 * runtime cannot load them, so main/preload must bundle every one of them.
 *
 * The list covers every workspace package reachable from the main process,
 * including transitive ones (`platform-amazon`, `data-engine`, ...), because
 * bundling a parent package does not externalize its imports.
 */
const WORKSPACE_RUNTIME_PACKAGES = [
  '@product-scout/agent-runtime',
  '@product-scout/contracts',
  '@product-scout/core',
  '@product-scout/data-engine',
  '@product-scout/database',
  '@product-scout/intelligence',
  '@product-scout/mcp-client',
  '@product-scout/mcp-server',
  '@product-scout/profit-engine',
  '@product-scout/report-engine',
  '@product-scout/shared',
  '@product-scout/task-engine',
  '@product-scout/ui',
];

/**
 * The agent runtime imports the AI SDK statically. These packages are bundled
 * too: an external `from "ai"` would resolve against the app's hoisted
 * `node_modules`, which is not part of the packaged main bundle contract.
 */
const AI_RUNTIME_PACKAGES = [
  '@ai-sdk/anthropic',
  '@ai-sdk/mcp',
  '@ai-sdk/openai',
  '@ai-sdk/openai-compatible',
  '@modelcontextprotocol/sdk',
  'ai',
  'electron-updater',
  'guarded-fetch',
  'load-skills',
  'ollama-ai-provider-v2',
];

/** Everything `externalizeDepsPlugin` must keep inside the bundle. */
const BUNDLED_RUNTIME_PACKAGES = [...WORKSPACE_RUNTIME_PACKAGES, ...AI_RUNTIME_PACKAGES];

/**
 * `electron-updater` must be bundled too: the packaged `files` list only ships
 * `out/**`, so an external import would resolve to a missing node_modules entry.
 */
const EXTERNAL_RUNTIME_PACKAGES =
  /(?:from\s*|import\s*\(\s*|import\s+|require\s*\(\s*)["'](?:@product-scout\/[^"']+|electron-updater)["']/g;

/**
 * Every emitted main bundle, not just the entry: a split chunk can leak a
 * workspace import even when `index.js` is clean.
 */
function mainBundleFiles(): string[] {
  const directory = resolve('out/main');
  if (!existsSync(directory)) {
    throw new Error('desktop-no-workspace-runtime-imports: main output directory is missing');
  }
  return readdirSync(directory)
    .filter((file) => file.endsWith('.js') || file.endsWith('.mjs'))
    .map((file) => resolve(directory, file));
}

/**
 * Fails the main build if a workspace package is still an external runtime
 * import. This is the regression guard for the packaged boot failure where
 * `@product-scout/database` resolved to `src/index.ts`.
 */
function assertNoWorkspaceRuntimeImports(): Plugin {
  return {
    name: 'desktop-no-workspace-runtime-imports',
    apply: 'build',
    closeBundle() {
      const entry = resolve('out/main/index.js');
      if (!existsSync(entry)) {
        throw new Error('desktop-no-workspace-runtime-imports: main bundle is missing');
      }
      const leaks = new Set<string>();
      for (const bundle of mainBundleFiles()) {
        const source = readFileSync(bundle, 'utf8');
        for (const match of source.matchAll(EXTERNAL_RUNTIME_PACKAGES)) {
          leaks.add(`${basename(bundle)}: ${match[1] ?? match[0]}`);
        }
      }
      if (leaks.size > 0) {
        throw new Error(
          `desktop-no-workspace-runtime-imports: ${[...leaks].join(', ')} externalized in out/main`,
        );
      }
    },
  };
}

/**
 * electron-vite emits ESM main bundles as `index.mjs` because the package is
 * `"type": "module"`, while `package.json#main` and the smoke test both point at
 * `out/main/index.js`. Renaming keeps the documented entry point stable, and
 * failing loudly prevents shipping a package whose main entry is missing.
 */
function mainEntryWithJsExtension(): Plugin {
  return {
    name: 'desktop-main-entry-js',
    apply: 'build',
    writeBundle(options) {
      if (!options.dir) {
        throw new Error('desktop-main-entry-js: main build did not expose an output directory');
      }
      const deterministic = resolve(options.dir, 'index.js');
      const esmExtension = resolve(options.dir, 'index.mjs');
      if (existsSync(esmExtension)) {
        renameSync(esmExtension, deterministic);
      }
      if (!existsSync(deterministic)) {
        throw new Error(
          `desktop-main-entry-js: expected ${deterministic} (or index.mjs) to be emitted`,
        );
      }
    },
  };
}

/**
 * `file://` responses never pass through webRequest.onHeadersReceived, so the
 * production renderer would otherwise ship with no CSP at all. Inject the
 * production policy into the built HTML and fail the build if it is missing.
 */
function productionCspMeta(): Plugin {
  return {
    name: 'desktop-production-csp-meta',
    apply: 'build',
    transformIndexHtml() {
      return [
        {
          tag: 'meta',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: productionContentSecurityPolicy,
          },
          injectTo: 'head-prepend',
        },
      ];
    },
    closeBundle() {
      const htmlPath = resolve('out/renderer/index.html');
      const html = readFileSync(htmlPath, 'utf8');
      if (!html.includes('http-equiv="Content-Security-Policy"')) {
        throw new Error('desktop-production-csp-meta: built renderer HTML has no CSP meta tag');
      }
      // Vite escapes quotes in attribute values; decode before inspecting policy.
      const decoded = html.replaceAll('&#39;', "'").replaceAll('&quot;', '"');
      if (!decoded.includes("default-src 'self'")) {
        throw new Error('desktop-production-csp-meta: built renderer CSP is missing default-src');
      }
      if (decoded.includes('unsafe-eval')) {
        throw new Error('desktop-production-csp-meta: production renderer CSP allows unsafe-eval');
      }
    },
  };
}

export default defineConfig({
  main: {
    plugins: [
      // Bundle workspace TS, but keep native modules external so Electron can
      // load the addon that pnpm hoists beside the app.
      externalizeDepsPlugin({
        exclude: BUNDLED_RUNTIME_PACKAGES,
        include: ['better-sqlite3'],
      }),
      mainEntryWithJsExtension(),
      assertNoWorkspaceRuntimeImports(),
    ],
    resolve: { alias: { '@main': resolve('src/main') } },
  },
  preload: {
    plugins: [
      externalizeDepsPlugin({
        exclude: BUNDLED_RUNTIME_PACKAGES,
        include: ['better-sqlite3'],
      }),
    ],
    resolve: { alias: { '@preload': resolve('src/preload') } },
    build: {
      // Sandboxed preload scripts must be CommonJS, and the package is ESM.
      rolldownOptions: {
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    plugins: [react(), tailwindcss(), productionCspMeta()],
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@product-scout/ui/globals.css': resolve('../../packages/ui/src/styles/globals.css'),
        '@product-scout/ui': resolve('../../packages/ui/src'),
      },
    },
  },
});

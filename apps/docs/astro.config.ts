import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import nimbus, {
  defineConfig as defineNimbusConfig,
} from '@cloudflare/nimbus-docs';
import { tableScroll } from '@cloudflare/nimbus-docs/markdown';

const nimbusConfig = defineNimbusConfig({
  site: 'https://luozhouyang.github.io',
  title: 'OpenScout 文档',
  description:
    'OpenScout 的在线文档：本地优先的 AI 选品工作台，连接桌面端、浏览器扩展与可验证的分析引擎。',
  locale: 'zh-CN',
  github: 'https://github.com/luozhouyang/openscout',
  // `getEditUrl` substitutes each entry's `filePath` (`src/content/docs/...`
  // or `src/content/docs-en/...`), so the app root is the base here.
  editPattern: 'https://github.com/luozhouyang/openscout/edit/main/apps/docs/{path}',
  socialImageAlt: 'OpenScout documentation',
  // Nimbus only treats `docs-<version>` collections as primary, so `docs-en`
  // is not primary. Both locales are mounted in this structural tree; each
  // route selects its own subtree via `selectLocaleSidebar`.
  sidebar: {
    items: [
      'index',
      { autogenerate: { collection: 'docs' } },
      { label: 'English docs', autogenerate: { collection: 'docs-en' } },
    ],
  },
  // The GitHub Pages project site does not own the domain root.
  agents: { discovery: false },
});

export default defineConfig({
  site: 'https://luozhouyang.github.io',
  base: '/openscout',
  output: 'static',
  vite: {
    plugins: [tailwindcss()],
  },
  prefetch: {
    prefetchAll: true,
    defaultStrategy: 'hover',
  },
  integrations: [
    nimbus(nimbusConfig, {
      rules: {
        'nimbus/frontmatter-shape': 'error',
        'nimbus/internal-link': 'error',
      },
      markdown: {
        hastPlugins: [tableScroll()],
        features: { headingAttributes: true },
      },
    }),
  ],
});

import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'wxt';

import { PLATFORM_HOST_PERMISSIONS } from './src/platforms/platform-manifest.ts';
import { SOCIAL_OPTIONAL_HOST_PERMISSIONS } from './src/runtime/social/hosts.ts';

const extensionKey = (
  JSON.parse(readFileSync(new URL('./extension-key.json', import.meta.url), 'utf8')) as {
    key: string;
  }
).key;

/** Platform hosts come from the manifest; loopback is the local desktop channel. */
const HOST_PERMISSIONS = [...PLATFORM_HOST_PERMISSIONS, 'http://127.0.0.1:47831/*'];

export default defineConfig({
  // Chrome's "Load unpacked" picker hides dot-directories on macOS, so keep the
  // build in a visible folder. `dist/chrome-mv3` contains the loadable bundle.
  outDir: 'dist',
  modules: ['@wxt-dev/module-react'],
  vite: () => ({ plugins: [tailwindcss()] }),
  manifest: {
    name: 'OpenScout',
    description: '采集商品数据到 OpenScout 本地服务',
    key: extensionKey,
    permissions: ['tabs', 'scripting', 'storage', 'alarms', 'contextMenus'],
    host_permissions: HOST_PERMISSIONS,
    // Social hosts are optional-only: the popup requests the platform origin
    // from a click before a session starts (design §5.1). The static social
    // content scripts stay in the manifest for the reasons documented in
    // `social/permissions.ts`.
    optional_host_permissions: [...SOCIAL_OPTIONAL_HOST_PERMISSIONS],
    content_security_policy: {
      extension_pages:
        "script-src 'self'; object-src 'self'; connect-src 'self' http://127.0.0.1:47831 ws://127.0.0.1:47831",
    },
    action: { default_title: 'OpenScout' },
  },
});

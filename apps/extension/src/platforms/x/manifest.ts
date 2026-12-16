import type { PlatformManifest } from '@product-scout/contracts';

export const PLATFORM_MANIFEST: PlatformManifest = {
  id: 'x',
  name: 'X',
  kind: 'social',
  hosts: ['x.com', 'twitter.com'],
  matches: ['https://*.x.com/*', 'https://*.twitter.com/*'],
  capabilities: {},
  routes: {},
  extractorVersion: '1.0.0',
};

import type { PlatformManifest } from '@product-scout/platform-contract';

export const PLATFORM_MANIFEST: PlatformManifest = {
  id: 'pinterest',
  name: 'Pinterest',
  kind: 'social',
  hosts: ['pinterest.com'],
  matches: ['https://*.pinterest.com/*'],
  capabilities: {},
  routes: {},
  extractorVersion: '1.0.0',
};

import type { PlatformManifest } from '@product-scout/contracts';

export const PLATFORM_MANIFEST: PlatformManifest = {
  id: 'instagram',
  name: 'Instagram',
  kind: 'social',
  hosts: ['instagram.com'],
  matches: ['https://*.instagram.com/*'],
  capabilities: {},
  routes: {},
  extractorVersion: '1.0.0',
};

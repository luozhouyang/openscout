import type { PlatformManifest } from '@product-scout/platform-contract';

export const PLATFORM_MANIFEST: PlatformManifest = {
  id: 'youtube',
  name: 'YouTube',
  kind: 'social',
  hosts: ['youtube.com'],
  matches: ['https://*.youtube.com/*'],
  capabilities: {},
  routes: {},
  extractorVersion: '1.0.0',
};

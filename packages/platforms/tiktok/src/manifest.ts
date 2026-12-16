import type { PlatformManifest } from '@product-scout/platform-contract';

export const PLATFORM_MANIFEST: PlatformManifest = {
  id: 'tiktok',
  name: 'TikTok',
  kind: 'social',
  hosts: ['tiktok.com'],
  matches: ['https://*.tiktok.com/*'],
  capabilities: {},
  routes: {},
  extractorVersion: '1.0.0',
};

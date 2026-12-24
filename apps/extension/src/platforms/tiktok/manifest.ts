import type { PlatformManifest } from '@openscout/contracts';

export const PLATFORM_MANIFEST: PlatformManifest = {
  id: 'tiktok',
  name: 'TikTok',
  kind: 'social',
  hosts: ['tiktok.com'],
  matches: ['https://*.tiktok.com/*'],
  // Social capture capabilities come from createTiktokAdapter(); this
  // manifest declares the shared platform driver's operation surface.
  capabilities: {
    'social.normalizeResponse': true,
    'social.extractDomSnapshot': false,
  },
  routes: {
    'social.normalizeResponse': [{ transport: 'http', priority: 1 }],
  },
  extractorVersion: '1.0.0',
};

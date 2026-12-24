import type { PlatformManifest } from '@openscout/contracts';

export const PLATFORM_MANIFEST: PlatformManifest = {
  id: 'youtube',
  name: 'YouTube',
  kind: 'social',
  hosts: ['youtube.com'],
  matches: ['https://*.youtube.com/*'],
  // Social capture capabilities come from createYoutubeAdapter(); this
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

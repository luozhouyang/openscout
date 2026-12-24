import type { PlatformManifest } from '@openscout/contracts';

export const PLATFORM_MANIFEST: PlatformManifest = {
  id: 'instagram',
  name: 'Instagram',
  kind: 'social',
  hosts: ['instagram.com'],
  matches: ['https://*.instagram.com/*'],
  // Social capture capabilities come from createInstagramAdapter(); this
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

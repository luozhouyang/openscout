import type { PlatformManifest } from '@openscout/contracts';

export const PLATFORM_MANIFEST: PlatformManifest = {
  id: 'pinterest',
  name: 'Pinterest',
  kind: 'social',
  hosts: ['pinterest.com'],
  matches: ['https://*.pinterest.com/*'],
  // Social capture capabilities come from createPinterestAdapter(); this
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

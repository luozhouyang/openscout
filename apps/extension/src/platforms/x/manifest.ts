import type { PlatformManifest } from '@openscout/contracts';

export const PLATFORM_MANIFEST: PlatformManifest = {
  id: 'x',
  name: 'X',
  kind: 'social',
  hosts: ['x.com', 'twitter.com'],
  matches: ['https://*.x.com/*', 'https://*.twitter.com/*'],
  // Social capture capabilities come from createXAdapter(); this manifest
  // declares the shared platform driver's operation surface.
  capabilities: {
    'social.normalizeResponse': true,
    'social.extractDomSnapshot': false,
  },
  routes: {
    'social.normalizeResponse': [{ transport: 'http', priority: 1 }],
  },
  extractorVersion: '1.0.0',
};

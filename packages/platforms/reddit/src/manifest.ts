import type { PlatformManifest } from '@product-scout/platform-contract';

export const REDDIT_MANIFEST: PlatformManifest = {
  id: 'reddit',
  name: 'Reddit',
  kind: 'social',
  hosts: ['reddit.com'],
  matches: ['https://www.reddit.com/*'],
  capabilities: {
    'social.searchDiscussions': true,
    'social.normalizeResponse': true,
    'social.extractDomSnapshot': true,
  },
  routes: {
    'social.searchDiscussions': [{ transport: 'http', priority: 1 }],
  },
  extractorVersion: '1.0.0',
};

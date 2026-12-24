import type { PlatformManifest } from '@openscout/contracts';

export const REDDIT_MANIFEST: PlatformManifest = {
  id: 'reddit',
  name: 'Reddit',
  kind: 'social',
  hosts: ['reddit.com'],
  matches: ['https://www.reddit.com/*'],
  // Social search/detail/comments capabilities are declared by the adapter;
  // these entries cover the platform operations implemented by RedditPageDriver.
  capabilities: {
    'social.normalizeResponse': true,
    'social.extractDomSnapshot': true,
  },
  routes: {
    'social.normalizeResponse': [{ transport: 'http', priority: 1 }],
    'social.extractDomSnapshot': [{ transport: 'page', priority: 1 }],
  },
  extractorVersion: '1.0.0',
};

import type { PlatformManifest } from '@openscout/contracts';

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

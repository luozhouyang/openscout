import type { PlatformManifest } from '@product-scout/platform-contract';
import { describe, expect, it } from 'vitest';

import { assertManifestConformance } from './index.ts';

const manifest: PlatformManifest = {
  id: 'demo',
  name: 'Demo',
  kind: 'marketplace',
  hosts: [],
  matches: [],
  capabilities: { 'marketplace.search': true },
  routes: { 'marketplace.search': [{ transport: 'page', priority: 1 }] },
  extractorVersion: '1.0.0',
};

describe('assertManifestConformance', () => {
  it('passes when every declared route has a driver handler', () => {
    expect(() =>
      assertManifestConformance(manifest, {
        operations: ['marketplace.search'],
        check: (op) => op === 'marketplace.search',
      }),
    ).not.toThrow();
  });

  it('throws with the missing operation name', () => {
    expect(() =>
      assertManifestConformance(manifest, { operations: [], check: () => false }),
    ).toThrow(/marketplace\.search/);
  });
});

import { describe, expect, it } from 'vitest';

import { createPlatformRegistry, resolveRoute, type PlatformManifest } from './index.ts';

const amazon: PlatformManifest = {
  id: 'amazon',
  name: 'Amazon',
  kind: 'marketplace',
  hosts: ['amazon.com'],
  matches: ['https://www.amazon.com/*'],
  capabilities: { 'marketplace.search': true },
  routes: {
    'marketplace.search': [{ transport: 'page', priority: 1 }],
  },
  extractorVersion: '1.0.0',
};

describe('platform registry', () => {
  it('rejects duplicate platform ids', () => {
    expect(() => createPlatformRegistry([amazon, amazon])).toThrow(/duplicate/i);
  });

  it('resolves the highest-priority allowed route', () => {
    const manifest: PlatformManifest = {
      ...amazon,
      routes: {
        'marketplace.search': [
          { transport: 'page', priority: 2 },
          { transport: 'http', priority: 1 },
        ],
      },
    };
    expect(resolveRoute(manifest, 'marketplace.search')).toBe('http');
    expect(resolveRoute(manifest, 'marketplace.search', 'page')).toBe('page');
  });

  it('lists platforms by kind', () => {
    const registry = createPlatformRegistry([amazon]);
    expect(registry.listByKind('marketplace').map((m) => m.id)).toEqual(['amazon']);
    expect(registry.get('amazon')?.name).toBe('Amazon');
  });
});

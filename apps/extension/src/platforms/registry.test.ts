import { describe, expect, it } from 'vitest';

import { assertManifestConformance } from '../runtime/kit/testing/index.ts';
import {
  PAGE_DRIVERS,
  PLATFORM_ADAPTERS,
  PLATFORM_MANIFESTS,
  TASK_DRIVERS,
  platformRegistry,
} from './registry.ts';

const MARKETPLACE_IDS = ['amazon', 'etsy', 'temu'] as const;
const SOCIAL_IDS = ['reddit', 'pinterest', 'instagram', 'tiktok', 'x', 'youtube'] as const;

describe('extension platform registry', () => {
  it('registers every supported marketplace and social manifest exactly once', () => {
    expect(PLATFORM_MANIFESTS.map((manifest) => manifest.id)).toEqual([
      ...MARKETPLACE_IDS,
      ...SOCIAL_IDS,
    ]);
    expect(platformRegistry.listByKind('marketplace').map((manifest) => manifest.id)).toEqual([
      ...MARKETPLACE_IDS,
    ]);
    expect(platformRegistry.listByKind('social').map((manifest) => manifest.id)).toEqual([
      ...SOCIAL_IDS,
    ]);
    expect(PAGE_DRIVERS.size).toBe(MARKETPLACE_IDS.length);
  });

  it('attaches the matching manifest to every adapter', () => {
    for (const [id, adapter] of Object.entries(PLATFORM_ADAPTERS)) {
      expect(adapter.manifest.id, id).toBe(id);
      expect(platformRegistry.require(adapter.manifest.id), id).toBe(adapter.manifest);
    }
  });

  it('keeps every manifest route backed by a registered driver operation', () => {
    for (const manifest of PLATFORM_MANIFESTS) {
      const driver = TASK_DRIVERS.get(manifest.id);
      expect(driver, manifest.id).toBeDefined();
      if (driver === undefined) continue;
      expect(driver.platform, manifest.id).toBe(manifest.id);
      for (const [operation, routes] of Object.entries(manifest.routes)) {
        if (!routes || routes.length === 0) continue;
        expect(driver.operations, `${manifest.id}:${operation}`).toContain(operation);
      }
      assertManifestConformance(manifest, {
        operations: driver.operations,
        check: (operation) => manifest.capabilities[operation] === true,
      });
    }
  });

  it('keeps marketplace adapters aligned with their declared task operations', () => {
    for (const id of MARKETPLACE_IDS) {
      const manifest = platformRegistry.require(id);
      for (const [operation, supported] of Object.entries(manifest.capabilities)) {
        if (supported !== true) continue;
        expect(
          manifest.routes[operation as keyof typeof manifest.routes]?.length,
          `${id}:${operation}`,
        ).toBeGreaterThan(0);
        expect(TASK_DRIVERS.get(id)?.operations, `${id}:${operation}`).toContain(operation);
      }
    }
  });

  it('exposes DOM snapshot support only for adapters that implement it', () => {
    for (const id of SOCIAL_IDS) {
      const adapter = PLATFORM_ADAPTERS[id];
      const manifest = platformRegistry.require(id);
      expect(manifest.capabilities['social.normalizeResponse'], id).toBe(true);
      expect(manifest.capabilities['social.extractDomSnapshot'], id).toBe(
        typeof adapter.extractDomSnapshot === 'function',
      );
      expect(TASK_DRIVERS.get(id)?.operations, id).toContain('social.normalizeResponse');
      if (typeof adapter.extractDomSnapshot === 'function') {
        expect(TASK_DRIVERS.get(id)?.operations, id).toContain('social.extractDomSnapshot');
      }
    }
  });
});

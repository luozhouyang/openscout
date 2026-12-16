import { platformRegistry } from '../../../../apps/extension/src/platforms/manifests.ts';
import { describe, expect, it, vi } from 'vitest';

import { GatewayMarketplaceConnector } from './gateway-marketplace-connector.ts';

const AMAZON_MANIFEST = platformRegistry.require('amazon');

describe('GatewayMarketplaceConnector', () => {
  it('exposes manifest id and capabilities', () => {
    const connector = new GatewayMarketplaceConnector({ manifest: AMAZON_MANIFEST });
    expect(connector.id).toBe('amazon');
    expect(connector.platform).toBe('amazon');
  });

  it('returns unavailable without a gateway', async () => {
    const connector = new GatewayMarketplaceConnector({ manifest: AMAZON_MANIFEST });
    const result = await connector.searchProducts({ query: 'mug' });
    expect(result.status).toBe('unavailable');
  });

  it('delegates search to the gateway and maps records', async () => {
    const collect = vi.fn().mockResolvedValue({
      taskId: 't1',
      platform: 'amazon',
      pageUrl: 'https://www.amazon.com/s?k=mug',
      records: [],
      extractedAt: '2026-12-16T00:00:00.000Z',
      warnings: [],
    });
    const connector = new GatewayMarketplaceConnector({
      manifest: AMAZON_MANIFEST,
      gateway: { collect },
    });
    const result = await connector.searchProducts({ query: 'mug', limit: 5 });
    expect(collect).toHaveBeenCalledWith(
      expect.objectContaining({ platform: 'amazon', action: 'search', query: 'mug', maxItems: 5 }),
    );
    expect(result.status).toBe('success');
  });
});

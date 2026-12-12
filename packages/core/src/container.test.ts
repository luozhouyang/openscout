import type { CollectResultPayload } from '@product-scout/contracts';
import { ConnectorRegistry } from '@product-scout/connector-sdk';
import { afterEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '../../../tests/fixtures/database/seed.ts';
import { createCoreContainer, type CoreContainer } from './container.ts';

const NOW = '2026-12-07T00:00:00.000Z';

function searchPayload(): CollectResultPayload {
  return {
    taskId: 'task-1',
    platform: 'etsy',
    pageUrl: 'https://www.etsy.com/search?q=wall%20art',
    records: [
      {
        platform: 'etsy',
        externalId: 'listing-1',
        title: 'Handmade ceramic mug',
        url: 'https://www.etsy.com/listing/1/handmade-ceramic-mug',
        images: [],
        attributes: {},
        source: {
          sourceUrl: 'https://www.etsy.com/search?q=wall%20art',
          collectedAt: NOW,
          extractionMethod: 'dom-selector',
        },
      },
    ],
    extractedAt: NOW,
    warnings: [],
  };
}

let container: CoreContainer | undefined;

afterEach(() => {
  container?.close();
  container = undefined;
});

describe('createCoreContainer marketplace registration', () => {
  it('registers Etsy, Temu and Amazon in the shared connector registry', () => {
    const database = createTestDatabase();
    container = createCoreContainer({ database });

    try {
      expect(container.connectors.listMarketplaces()).toEqual(['etsy', 'temu', 'amazon']);
      expect(container.connectors.getMarketplace('etsy')?.capabilities).toMatchObject({
        searchProducts: true,
        getSellerDetail: true,
        getSalesMetrics: false,
      });
      expect(container.connectors.getMarketplace('temu')?.capabilities).toMatchObject({
        getSellerDetail: false,
        getSalesMetrics: false,
      });
      expect(container.connectors.getMarketplace('amazon')?.capabilities).toMatchObject({
        searchProducts: true,
        getProductDetail: true,
        getSellerDetail: false,
        getReviews: false,
        getSalesMetrics: false,
      });
    } finally {
      container.close();
      container = undefined;
      database.close();
    }
  });

  it('wires the injected collection gateway into the registered connectors', async () => {
    const database = createTestDatabase();
    const calls: string[] = [];
    container = createCoreContainer({
      database,
      marketplaceGateway: {
        async collect(input) {
          calls.push(`${input.platform}:${input.action}`);
          return searchPayload();
        },
      },
    });

    try {
      const etsy = container.connectors.getMarketplace('etsy');
      const result = await etsy?.searchProducts({ query: 'wall art' });

      expect(calls).toEqual(['etsy:search']);
      expect(result?.status).toBe('success');
      expect(result?.data?.[0]?.externalId).toBe('listing-1');
    } finally {
      container.close();
      container = undefined;
      database.close();
    }
  });

  it('forwards the injected clock to marketplace connectors', async () => {
    const database = createTestDatabase();
    container = createCoreContainer({ database, now: () => new Date(NOW) });

    try {
      const etsy = container.connectors.getMarketplace('etsy');
      const result = await etsy?.searchProducts({ query: 'wall art' });

      expect(result?.status).toBe('unavailable');
      expect(result?.source.retrievedAt).toBe(NOW);
    } finally {
      container.close();
      container = undefined;
      database.close();
    }
  });

  it('seeds the platform catalogue from the registered marketplaces', () => {
    const database = createTestDatabase();
    container = createCoreContainer({ database });

    try {
      expect(
        container.repositories.platforms.list().map((platform) => ({
          name: platform.name,
          displayName: platform.displayName,
          enabled: platform.enabled,
        })),
      ).toEqual([
        { name: 'etsy', displayName: 'Etsy', enabled: true },
        { name: 'temu', displayName: 'Temu', enabled: true },
        { name: 'amazon', displayName: 'Amazon', enabled: true },
      ]);
    } finally {
      container.close();
      container = undefined;
      database.close();
    }
  });

  it('keeps a renamed and disabled platform when the container is rebuilt', () => {
    const database = createTestDatabase();
    container = createCoreContainer({ database });
    container.repositories.platforms.setEnabled('etsy', false);
    container.repositories.platforms.updateDisplayName('etsy', 'Etsy US');
    container.close();
    container = undefined;

    container = createCoreContainer({ database });

    try {
      expect(container.repositories.platforms.findByName('etsy')).toMatchObject({
        displayName: 'Etsy US',
        enabled: false,
      });
      expect(container.repositories.platforms.list()).toHaveLength(3);
    } finally {
      container.close();
      container = undefined;
      database.close();
    }
  });

  it('constructs the review and keyword repositories on the shared database', () => {
    const database = createTestDatabase();
    container = createCoreContainer({ database });

    try {
      database.sqlite
        .prepare(
          `INSERT INTO reviews
             (id, listing_id, external_id, rating, content, created_at, collected_at, evidence_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run('review-1', 'listing-1', 'review-ext-1', 5, 'Lovely gift', NOW, NOW, 'evidence-1');
      database.sqlite
        .prepare(
          `INSERT INTO keywords (id, term, normalized_term, market_id, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run('keyword-1', 'Wall Art', 'wall art', 'US', NOW);

      expect(container.repositories.reviews.count()).toBe(1);
      expect(container.repositories.reviews.listAll()).toEqual([
        expect.objectContaining({ id: 'review-1', evidenceId: 'evidence-1' }),
      ]);
      expect(container.repositories.keywords.countKeywords('US')).toBe(1);
      expect(container.repositories.keywords.listKeywords('US')).toEqual([
        { id: 'keyword-1', term: 'Wall Art', normalizedTerm: 'wall art', marketId: 'US' },
      ]);
    } finally {
      container.close();
      container = undefined;
      database.close();
    }
  });
});

describe('createCoreContainer sourcing registration', () => {
  it('registers Alibaba and 1688 alongside the default marketplace connectors', async () => {
    const database = createTestDatabase();
    container = createCoreContainer({ database, now: () => new Date(NOW) });

    try {
      expect(container.connectors.listMarketplaces()).toEqual(['etsy', 'temu', 'amazon']);
      expect(container.connectors.listSourcing()).toEqual(['alibaba', '1688']);
      expect(container.connectors.getSourcing('alibaba')).toMatchObject({
        id: 'alibaba',
        source: 'alibaba',
      });
      expect(container.connectors.getSourcing('1688')).toMatchObject({
        id: '1688',
        source: '1688',
      });

      const suppliers = await container.connectors
        .getSourcing('alibaba')
        ?.searchSuppliers({ query: 'ceramic mug' });

      expect(suppliers).toMatchObject({ status: 'unavailable', source: { retrievedAt: NOW } });
      expect(suppliers?.data).toBeUndefined();
    } finally {
      container.close();
      container = undefined;
      database.close();
    }
  });

  it('leaves a caller-supplied registry untouched', () => {
    const database = createTestDatabase();
    const registry = new ConnectorRegistry();
    container = createCoreContainer({ database, connectors: registry });

    try {
      expect(container.connectors).toBe(registry);
      expect(registry.listMarketplaces()).toEqual([]);
      expect(registry.listSourcing()).toEqual([]);
    } finally {
      container.close();
      container = undefined;
      database.close();
    }
  });
});

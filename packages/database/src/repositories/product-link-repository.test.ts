import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { ProductLinkRepository } from './product-link-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let links: ProductLinkRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  links = new ProductLinkRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

describe('ProductLinkRepository', () => {
  it('keeps one keyword link and upgrades it to confirmed', () => {
    links.upsertKeyword({
      productId: 'p1',
      keywordId: 'k1',
      origin: 'derived',
      status: 'proposed',
      confidence: 0.7,
    });
    links.confirmKeyword('p1', 'k1');
    expect(links.listKeywords('p1')[0]).toMatchObject({ keywordId: 'k1', status: 'confirmed' });
  });

  it('stores competitor links; ownership is validated by the service', () => {
    expect(() =>
      links.upsertCompetitor({
        productId: 'p1',
        listingId: 'l1',
        origin: 'derived',
        status: 'proposed',
      }),
    ).not.toThrow();
  });

  it('lists linked product ids for an opportunity in product id order', () => {
    links.linkOpportunity({ productId: 'p2', opportunityId: 'opp-1', origin: 'promoted' });
    links.linkOpportunity({ productId: 'p1', opportunityId: 'opp-1', origin: 'promoted' });

    expect(links.listProductIdsByOpportunity('opp-1')).toEqual(['p1', 'p2']);
    expect(links.listProductIdsByOpportunity('opp-missing')).toEqual([]);
  });

  it('stores sourceKind, ignores links and does not resurrect them on derived upsert', () => {
    const created = links.upsertKeyword({
      productId: 'p1',
      keywordId: 'k1',
      origin: 'derived',
      status: 'proposed',
      sourceKind: 'title_extract',
    });
    expect(created.sourceKind).toBe('title_extract');
    expect(links.ignoreKeyword('p1', 'k1')?.status).toBe('ignored');
    expect(links.ignoreKeyword('p1', 'missing')).toBeUndefined();
    expect(links.listKeywords('p1')).toEqual([
      expect.objectContaining({ keywordId: 'k1', status: 'ignored' }),
    ]);

    links.upsertKeyword({
      productId: 'p1',
      keywordId: 'k1',
      origin: 'derived',
      status: 'proposed',
    });
    expect(links.listKeywords('p1')[0]).toMatchObject({
      status: 'ignored',
      sourceKind: 'search_query',
    });

    links.upsertKeyword({
      productId: 'p1',
      keywordId: 'k1',
      origin: 'manual',
      status: 'proposed',
    });
    expect(links.listKeywords('p1')[0]?.status).toBe('proposed');

    links.confirmKeyword('p1', 'k1');
    links.ignoreKeyword('p1', 'k1');
    links.upsertKeyword({
      productId: 'p1',
      keywordId: 'k1',
      origin: 'derived',
      status: 'confirmed',
    });
    expect(links.listKeywords('p1')[0]?.status).toBe('confirmed');
  });

  it('moves links into the target product and deduplicates', () => {
    links.upsertKeyword({
      productId: 'p1',
      keywordId: 'k1',
      origin: 'derived',
      status: 'proposed',
    });
    links.upsertKeyword({
      productId: 'p2',
      keywordId: 'k1',
      origin: 'manual',
      status: 'confirmed',
    });
    links.moveLinks('p2', ['p1']);
    expect(links.listKeywords('p2')).toEqual([
      expect.objectContaining({ keywordId: 'k1', origin: 'manual', status: 'confirmed' }),
    ]);
    expect(links.listKeywords('p1')).toEqual([]);
  });
});

import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_MAX_LISTINGS, DiscoveryService } from './discovery-service.ts';

const listing = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  platformId: 'etsy',
  externalId: id,
  url: `https://example.com/${id}`,
  title,
  imageUrls: [],
  attributes: {},
  firstSeenAt: '2026-12-01T00:00:00.000Z',
  lastSeenAt: '2026-12-01T00:00:00.000Z',
  ...extra,
});

const obs = (listingId: string, evidenceId?: string) => ({
  id: `o-${listingId}`,
  listingId,
  observedAt: '2026-12-01T00:00:00.000Z',
  reviewCount: 10,
  sourceId: 'etsy',
  ...(evidenceId === undefined ? {} : { evidenceId }),
});

function harness(overrides: Record<string, unknown> = {}) {
  const niches = new Map<string, any>();
  const opportunities = new Map<string, any>();
  const scores: any[] = [];
  const evidenceLinks: any[] = [];
  const linkedProducts: string[] = [];
  const linkDerivedOpportunity = vi.fn((productId: string, _opportunityId: string) => {
    linkedProducts.push(productId);
    return true;
  });
  const deps = {
    listings: {
      list: () => [
        listing('l1', 'Botanical wall art print A', { productId: 'p1' }),
        listing('l2', 'Botanical wall art print B', { productId: 'p2' }),
      ],
      findById: (id: string) =>
        id === 'l1'
          ? listing('l1', 'Botanical wall art print A', { productId: 'p1' })
          : id === 'l2'
            ? listing('l2', 'Botanical wall art print B', { productId: 'p2' })
            : undefined,
    },
    observations: {
      latestForListing: (id: string) => (id === 'l1' ? obs(id, 'ev-1') : obs(id, 'ev-2')),
    },
    reviews: { listAll: () => [] },
    niches: {
      upsert: (input: any) => {
        const record = {
          ...input,
          keywordIds: [],
          createdAt: input.createdAt ?? '2026-12-01T00:00:00.000Z',
        };
        niches.set(input.id, record);
        return record;
      },
      replaceKeywords: (id: string, ids: string[]) => {
        const record = niches.get(id);
        if (record) record.keywordIds = ids;
      },
      replaceListings: () => undefined,
      list: () => [...niches.values()],
      listListings: () => ['l1', 'l2'],
    } as never,
    opportunities: {
      upsert: (input: any) => {
        opportunities.set(input.id, input);
        return input;
      },
      saveScore: (input: any) => {
        scores.push(input);
        return input;
      },
      addEvidence: (input: any) => {
        evidenceLinks.push(input);
      },
      listByNiche: () => [...opportunities.values()],
    } as never,
    keywords: {
      ensureKeyword: (term: string, marketId?: string) => ({
        id: `kw-${term}`,
        term,
        normalizedTerm: term.toLowerCase(),
        ...(marketId === undefined ? {} : { marketId }),
      }),
      findById: (id: string) =>
        id.startsWith('kw-')
          ? { id, term: id.slice(3), normalizedTerm: id.slice(3).toLowerCase() }
          : undefined,
    } as never,
    products: { linkDerivedOpportunity } as never,
    now: () => '2026-12-15T00:00:00.000Z',
    createId: () => 'run-1',
    ...overrides,
  };
  const savedRuns: any[] = [];
  const runs = {
    save: (input: any) => {
      savedRuns.push(input);
    },
    findLatest: () => savedRuns.at(-1),
  };
  return {
    service: new DiscoveryService({ ...deps, runs } as never),
    deps,
    niches,
    opportunities,
    scores,
    evidenceLinks,
    linkDerivedOpportunity,
    savedRuns,
  };
}

describe('DiscoveryService', () => {
  it('runs deterministic local discovery without keyword, persists honest scores and links derived products', () => {
    const h = harness();

    const first = h.service.discover({});
    const second = h.service.discover({});

    expect(first.runId).toBe('run-1');
    expect(first.discoveredAt).toBe('2026-12-15T00:00:00.000Z');
    expect(first.scope).toMatchObject({
      listingCount: 2,
      evidenceCoverage: 1,
      localCorpusOnly: true,
    });
    expect(first.niches.length).toBeGreaterThan(0);
    const niche = first.niches[0]!;
    expect(niche.id).toMatch(/^niche-[0-9a-f]{16}$/);
    expect(niche.opportunityId).toMatch(/^opportunity-[0-9a-f]{16}$/);
    expect(niche.trendDirection).toBe('unknown');
    expect(niche.keywords.every((term) => term.length >= 3 && !/^\d+$/.test(term))).toBe(true);
    expect(niche.productIds).toEqual(expect.arrayContaining(['p1', 'p2']));
    expect(niche.opportunityScore).toBeUndefined();
    expect(niche.scoreStatus).toBe('insufficient_data');
    expect(niche.missingData).toEqual(
      expect.arrayContaining(['growth', 'competition', 'profitability']),
    );
    expect(first.warnings).toEqual(
      expect.arrayContaining([
        'local_corpus_only',
        'market_scope_required_for_trends',
        'reviews_unavailable',
      ]),
    );
    expect(first.stats).toMatchObject({
      listingsScanned: 2,
      listingsWithEvidence: 2,
      productLinksAdded: 2,
    });
    expect(h.opportunities.size).toBe(1);
    expect([...h.opportunities.values()][0]?.score).toBeUndefined();
    expect([...h.opportunities.values()][0]?.confidence).toBe(niche.confidence);
    expect(h.scores).toEqual([]);
    expect(h.evidenceLinks.length).toBeGreaterThan(0);
    expect(h.evidenceLinks.every((row) => row.dimension === 'demand')).toBe(true);

    expect(second.niches[0]?.id).toBe(niche.id);
    expect(second.niches[0]?.opportunityId).toBe(niche.opportunityId);

    const list = h.service.listNiches();
    expect(list[0]).toMatchObject({
      id: niche.id,
      name: niche.name,
      keywords: niche.keywords,
      listingCount: 2,
      productCount: 2,
      opportunityCount: 1,
    });
  });

  it('filters by platform and title substring and keeps listings without evidence with a warning', () => {
    const listings = [
      listing('l1', 'Ceramic mug blue'),
      listing('l2', 'Ceramic mug red', { platformId: 'amazon' }),
      listing('l3', 'Ceramic mug green'),
    ];
    const h = harness({
      listings: { list: () => listings, findById: () => undefined },
      observations: { latestForListing: () => undefined },
    });
    const filtered = h.service.discover({ platformId: 'etsy', query: 'mug', maxListings: 2 });
    expect(filtered.stats.listingsScanned).toBe(2);
    expect(filtered.stats.listingsWithEvidence).toBe(0);
    expect(filtered.scope.evidenceCoverage).toBe(0);
    expect(filtered.warnings).toContain('n_listings_without_evidence');

    const none = h.service.discover({ query: 'does-not-exist' });
    expect(none.niches).toEqual([]);
    expect(none.warnings).toContain('no_matching_listings');
  });

  it('injects market-scoped trend observations and derives a rising direction', () => {
    const getDiscoveryInput = vi.fn(() => ({
      keywordObservations: [],
      trendObservations: [
        {
          keyword: 'wall art',
          observedAt: '2026-01-01T00:00:00.000Z',
          value: 10,
          evidenceId: 'ev-trend-1',
        },
        {
          keyword: 'wall art',
          observedAt: '2026-02-01T00:00:00.000Z',
          value: 40,
          evidenceId: 'ev-trend-2',
        },
      ],
      warnings: [],
    }));
    const h = harness({ trends: { getDiscoveryInput } });

    const result = h.service.discover({ marketId: 'sg' });

    expect(getDiscoveryInput).toHaveBeenCalledWith({ marketId: 'SG' });
    expect(result.niches.length).toBeGreaterThan(0);
    expect(result.niches[0]?.trendDirection).toBe('rising');
    expect(result.warnings).not.toContain('market_scope_required_for_trends');
    expect(result.warnings).not.toContain('keyword_and_trend_observations_missing');
  });

  it('warns instead of querying trends when an explicit market cannot be resolved', () => {
    const getDiscoveryInput = vi.fn(() => ({
      keywordObservations: [],
      trendObservations: [],
      warnings: [],
    }));
    const h = harness({ trends: { getDiscoveryInput } });

    const result = h.service.discover({ marketId: 'ZZ' });

    expect(getDiscoveryInput).not.toHaveBeenCalled();
    expect(result.warnings).toContain('market_scope_unresolved');
  });

  it('reports explicit marketId as scope and does not guess target markets', () => {
    const withMarket = harness();
    const result = withMarket.service.discover({ query: 'wall art', marketId: 'SG' });
    expect(result.scope.marketId).toBe('SG');
    expect([...withMarket.opportunities.values()][0]?.targetMarkets).toEqual(['SG']);

    const withoutMarket = harness();
    withoutMarket.service.discover({ query: 'wall art' });
    expect([...withoutMarket.opportunities.values()][0]?.targetMarkets).toEqual([]);
  });

  it('collects per-niche target markets from listing marketIds and explicit input only', () => {
    const listingMarkets = [
      listing('l1', 'Botanical wall art print A', { productId: 'p1', marketId: 'ca' }),
      listing('l2', 'Botanical wall art print B', { productId: 'p2', marketId: 'CA' }),
    ];
    const canada = harness({
      listings: {
        list: () => listingMarkets,
        findById: (id: string) => listingMarkets.find((item) => item.id === id),
      },
    });
    const fromListings = canada.service.discover({});
    expect(fromListings.niches.length).toBeGreaterThan(0);
    expect([...canada.opportunities.values()][0]?.targetMarkets).toEqual(['CA']);
    expect([...canada.niches.values()][0]?.marketId).toBe('CA');

    const unmarked = harness();
    const noMarket = unmarked.service.discover({});
    expect(noMarket.niches.length).toBeGreaterThan(0);
    expect([...unmarked.opportunities.values()][0]?.targetMarkets).toEqual([]);

    const explicit = harness();
    const sg = explicit.service.discover({ marketId: 'sg' });
    expect(sg.niches.length).toBeGreaterThan(0);
    expect([...explicit.opportunities.values()][0]?.targetMarkets).toEqual(['SG']);
  });

  it('canonicalizes listing and explicit market ids, collapsing aliases and ignoring unknown ids', () => {
    const aliases = [
      listing('l1', 'Botanical wall art print A', { productId: 'p1', marketId: 'uk' }),
      listing('l2', 'Botanical wall art print B', { productId: 'p2', marketId: 'GB' }),
    ];
    const aliasHarness = harness({
      listings: {
        list: () => aliases,
        findById: (id: string) => aliases.find((item) => item.id === id),
      },
    });
    const aliasResult = aliasHarness.service.discover({});
    expect(aliasResult.niches.length).toBeGreaterThan(0);
    expect([...aliasHarness.opportunities.values()][0]?.targetMarkets).toEqual(['UK']);
    expect([...aliasHarness.niches.values()][0]?.marketId).toBe('UK');

    const mixed = [
      listing('l1', 'Botanical wall art print A', { productId: 'p1', marketId: 'CA' }),
      listing('l2', 'Botanical wall art print B', { productId: 'p2', marketId: 'XX' }),
    ];
    const mixedHarness = harness({
      listings: {
        list: () => mixed,
        findById: (id: string) => mixed.find((item) => item.id === id),
      },
    });
    const mixedResult = mixedHarness.service.discover({ marketId: 'sg' });
    expect(mixedResult.niches.length).toBeGreaterThan(0);
    expect([...mixedHarness.opportunities.values()][0]?.targetMarkets).toEqual(['SG', 'CA']);

    const unknownExplicit = harness();
    const unknownResult = unknownExplicit.service.discover({ query: 'wall art', marketId: 'ZZ' });
    expect(unknownResult.niches.length).toBeGreaterThan(0);
    expect([...unknownExplicit.opportunities.values()][0]?.targetMarkets).toEqual([]);
    expect(unknownResult.scope.marketId).toBe('ZZ');
  });

  it('keeps stable niche/opportunity ids across query changes and warns when listings are truncated', () => {
    const listings = [listing('l1', 'Ceramic mug blue'), listing('l2', 'Ceramic mug red')];
    const h = harness({ listings: { list: () => listings, findById: () => undefined } });
    const all = h.service.discover({});
    const filtered = h.service.discover({ query: 'mug' });
    expect(filtered.niches[0]?.id).toBe(all.niches[0]?.id);
    expect(filtered.niches[0]?.opportunityId).toBe(all.niches[0]?.opportunityId);

    const truncated = harness({ listings: { list: () => listings, findById: () => undefined } });
    const limited = truncated.service.discover({ maxListings: 1 });
    expect(limited.warnings).toContain('listings_truncated');
    expect(limited.stats.listingsScanned).toBe(1);
  });

  it('warns when listings are not grouped into products', () => {
    const listings = [listing('l1', 'Ceramic mug blue'), listing('l2', 'Ceramic mug red')];
    const h = harness({ listings: { list: () => listings, findById: () => undefined } });
    const result = h.service.discover({});
    expect(result.warnings).toContain('listings_without_product');
  });

  it('returns last run summary and null when no run was recorded', () => {
    const empty = harness();
    expect(empty.service.getLastRun()).toBeNull();

    const h = harness();
    const result = h.service.discover({ query: 'wall' });
    expect(h.service.getLastRun()).toEqual({
      runId: result.runId,
      discoveredAt: result.discoveredAt,
      scope: result.scope,
      stats: result.stats,
      warnings: result.warnings,
      nicheIds: result.niches.map((niche) => niche.id),
    });
  });

  it('counts zero added product links when the product link is already present', () => {
    const h = harness({ products: { linkDerivedOpportunity: vi.fn(() => false) } });
    const result = h.service.discover({});
    expect(result.stats.productLinksAdded).toBe(0);
    expect(result.niches.length).toBeGreaterThan(0);
  });

  it('keeps numeric and short tokens out of niche keywords', () => {
    const listings = [
      listing('l1', '2024 a Ceramic mug blue'),
      listing('l2', '2024 a Ceramic mug red'),
    ];
    const h = harness({ listings: { list: () => listings, findById: () => undefined } });
    const result = h.service.discover({});
    expect(result.niches.length).toBeGreaterThan(0);
    for (const keyword of result.niches[0]!.keywords) {
      expect(keyword.length).toBeGreaterThanOrEqual(3);
      expect(keyword).not.toMatch(/^\d+$/);
    }
  });

  it('omits niche confidence when there is no linked opportunity', () => {
    const h = harness();
    h.niches.set('niche-orphan', {
      id: 'niche-orphan',
      name: 'Orphan niche',
      keywordIds: [],
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    const list = h.service.listNiches();
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('confidence');
  });

  it('caps the local corpus at DEFAULT_MAX_LISTINGS and reads at most 1000 reviews', () => {
    expect(DEFAULT_MAX_LISTINGS).toBe(500);
    const listings = Array.from({ length: DEFAULT_MAX_LISTINGS + 5 }, (_, index) =>
      listing(`l${index}`, `Ceramic mug design ${index}`, { productId: `p${index}` }),
    );
    const reviews = Array.from({ length: 1000 }, (_, index) => ({
      id: `r${index}`,
      listingId: `l${index % DEFAULT_MAX_LISTINGS}`,
      rating: 4,
      content: 'Lovely ceramic mug',
      evidenceId: `rev-ev-${index}`,
      createdAt: '2026-12-01T00:00:00.000Z',
      collectedAt: '2026-12-01T00:00:00.000Z',
    }));
    const listAll = vi.fn(() => reviews);
    const h = harness({
      listings: {
        list: () => listings,
        findById: (id: string) => listings.find((item) => item.id === id),
      },
      observations: {
        latestForListing: (id: string) => obs(id, `ev-${id}`),
      },
      reviews: { listAll },
    });
    const started = Date.now();
    const result = h.service.discover({});
    const elapsed = Date.now() - started;
    expect(listAll).toHaveBeenCalledWith(1000);
    expect(result.stats.listingsScanned).toBe(500);
    expect(result.warnings).toContain('listings_truncated');
    expect(elapsed).toBeLessThan(5000);
  });
});

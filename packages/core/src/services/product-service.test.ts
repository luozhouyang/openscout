import {
  createDatabase,
  EvidenceRepository,
  KeywordRepository,
  ListingRepository,
  MatchRepository,
  NicheRepository,
  ObservationRepository,
  OpportunityRepository,
  ProductLinkRepository,
  ProductRepository,
  ProfitRepository,
  SellerRepository,
  SocialPostListingRepository,
  TrackingRepository,
} from '@product-scout/database';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ProductService, deriveProductId } from './product-service.ts';

let handle: ReturnType<typeof createDatabase>;
let service: ProductService;
let listings: ListingRepository;
let products: ProductRepository;
let links: ProductLinkRepository;
let matches: MatchRepository;
let keywords: KeywordRepository;
let niches: NicheRepository;
let opportunities: OpportunityRepository;
let observations: ObservationRepository;
let evidence: EvidenceRepository;
let profits: ProfitRepository;
let sellers: SellerRepository;
let socialLinks: SocialPostListingRepository;
let tracking: TrackingRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  products = new ProductRepository(handle.db);
  listings = new ListingRepository(handle.db);
  links = new ProductLinkRepository(handle.db);
  matches = new MatchRepository(handle.db);
  keywords = new KeywordRepository(handle.db);
  niches = new NicheRepository(handle.db);
  opportunities = new OpportunityRepository(handle.db);
  observations = new ObservationRepository(handle.db);
  evidence = new EvidenceRepository(handle.db);
  profits = new ProfitRepository(handle.db);
  sellers = new SellerRepository(handle.db);
  socialLinks = new SocialPostListingRepository(handle.db);
  tracking = new TrackingRepository(handle.db);
  service = new ProductService({
    db: handle.db,
    products,
    links,
    listings,
    matches,
    profits,
    evidence,
    opportunities,
    keywords,
    niches,
    observations,
    sellers,
    socialLinks,
    tracking,
  });
});

afterEach(() => {
  handle.close();
});

function seedListing(id: string, title = `Linen tote ${id}`, sellerId?: string) {
  return listings.upsert({
    id,
    platformId: 'etsy',
    externalId: `ext-${id}`,
    url: `https://www.etsy.com/listing/${id}`,
    title,
    price: 20,
    currency: 'USD',
    imageUrls: [],
    attributes: {},
    ...(sellerId === undefined ? {} : { sellerId }),
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-09T00:00:00.000Z',
  });
}

function seedOpportunity(id: string, name: string, nicheId?: string) {
  return opportunities.upsert({
    id,
    name,
    ...(nicheId === undefined ? {} : { nicheId }),
    targetMarkets: ['US'],
    platforms: ['etsy'],
    status: 'candidate',
    createdAt: '2026-12-01T00:00:00.000Z',
  });
}

function seedMatch(
  confidence = 0.8,
  matchType: 'same_product' | 'similar_product' = 'same_product',
) {
  return matches.upsert({
    sourceListingId: 'l1',
    targetListingId: 'l2',
    matchType,
    confidence,
    matchingMethod: 'attribute',
  });
}

function detailOf(id: string) {
  const detail = service.get(id);
  if (detail === undefined) {
    throw new Error(`expected product detail for ${id}`);
  }
  return detail;
}

describe('ProductService lifecycle', () => {
  it('derives a stable product id from platform and external id', () => {
    expect(deriveProductId('etsy', '123')).toBe(deriveProductId('etsy', '123'));
    expect(deriveProductId('etsy', '123')).not.toBe(deriveProductId('temu', '123'));
  });

  it('backfills every ungrouped listing exactly once', () => {
    seedListing('l1');
    seedListing('l2');
    const first = service.backfillFromListings();
    const second = service.backfillFromListings();
    expect(first.created).toBe(2);
    expect(second.created).toBe(0);
    expect(listings.findById('l1')?.productId).toBeDefined();
    expect(products.list({ limit: 10, offset: 0 }).total).toBe(2);
  });

  it('keeps an existing product link on re-collection', () => {
    const listing = seedListing('l1');
    const product = service.ensureProductForListing(listing);
    listings.upsert({ ...listing, productId: product.id });
    expect(service.ensureProductForListing(listings.findById('l1')!).id).toBe(product.id);
  });
});

describe('ProductService detail', () => {
  it('omits signals that were never measured instead of zero-filling them', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    const detail = detailOf(product.id);

    expect(detail.summary.listingCount).toBe(1);
    expect(detail.summary.priceRanges).toEqual([{ currency: 'USD', min: 20, max: 20, count: 1 }]);
    expect(detail.summary).not.toHaveProperty('reviewCount');
    expect(detail.summary).not.toHaveProperty('opportunityScore');
    expect(detail.summary).not.toHaveProperty('profitMargin');
    expect(detail.product.status).toBe('provisional');
  });

  it('summarizes the latest observation per listing', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    observations.insert({
      id: 'obs-1',
      listingId: 'l1',
      observedAt: '2026-12-05T00:00:00.000Z',
      reviewCount: 10,
      sourceId: 'etsy',
    });
    observations.insert({
      id: 'obs-2',
      listingId: 'l1',
      observedAt: '2026-12-08T00:00:00.000Z',
      reviewCount: 14,
      sourceId: 'etsy',
    });

    expect(detailOf(product.id).summary.reviewCount).toBe(14);
    expect(detailOf(product.id).summary.reviewCoverage).toBe(1);
  });

  it('aggregates listing, observation and social evidence newest first', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    evidence.insert({
      id: 'ev-1',
      sourceType: 'marketplace',
      sourceId: 'l1',
      collectedAt: '2026-12-05T00:00:00.000Z',
    });
    evidence.insert({
      id: 'ev-2',
      sourceType: 'third_party',
      sourceId: 'p1',
      collectedAt: '2026-12-10T00:00:00.000Z',
    });
    observations.insert({
      id: 'obs-1',
      listingId: 'l1',
      observedAt: '2026-12-06T00:00:00.000Z',
      sourceId: 'etsy',
      evidenceId: 'ev-1',
    });
    socialLinks.upsert({
      postId: 'p1',
      listingId: 'l1',
      mentionType: 'product_link',
      method: 'url',
      confidence: 0.9,
      evidenceId: 'ev-2',
    });

    expect(service.getEvidence(product.id).map((row) => row.id)).toEqual(['ev-2', 'ev-1']);
    expect(detailOf(product.id).evidenceIds).toEqual(['ev-1', 'ev-2']);
  });
});

describe('ProductService seller enrichment', () => {
  it('enriches product rows and detail listings with seller display names', () => {
    sellers.upsert({ id: 's1', platform: 'etsy', externalId: 'shop-1', name: 'Linen Lab' });
    seedListing('l1', 'Linen tote l1', 's1');
    const product = products.create({
      id: 'p1',
      canonicalName: 'Linen tote',
      productType: 'unknown',
      attributes: {},
      status: 'provisional',
      decision: 'undecided',
    });
    listings.upsert({ ...listings.findById('l1')!, productId: product.id });

    const rows = service.list({ limit: 10, offset: 0 });
    expect(rows.items.find((row) => row.id === product.id)?.sellers).toEqual([
      { id: 's1', platform: 'etsy', name: 'Linen Lab' },
    ]);

    const detail = service.get(product.id);
    expect(detail?.listings[0]?.seller).toEqual({ id: 's1', platform: 'etsy', name: 'Linen Lab' });
    expect(detail?.listings[0]?.sellerId).toBe('s1');
  });

  it('omits seller summaries when a product has none', () => {
    seedListing('l1');
    const product = products.create({
      id: 'p1',
      canonicalName: 'Linen tote',
      productType: 'unknown',
      attributes: {},
      status: 'provisional',
      decision: 'undecided',
    });
    listings.upsert({ ...listings.findById('l1')!, productId: product.id });

    expect(service.list({ limit: 10, offset: 0 }).items[0]?.sellers).toBeUndefined();
    expect(service.get(product.id)?.listings[0]?.seller).toBeUndefined();
  });
});

describe('ProductService collected listings', () => {
  it('links a search result product to the collected keyword', () => {
    seedListing('l1', 'Linen tote bag');

    service.linkCollectedListings({
      term: 'linen tote',
      marketId: 'US',
      platform: 'etsy',
      listingExternalIds: ['ext-l1'],
    });
    service.linkCollectedListings({
      term: 'linen tote',
      marketId: 'US',
      platform: 'etsy',
      listingExternalIds: ['ext-l1'],
    });

    const page = service.list({ limit: 10, offset: 0 });
    expect(page.total).toBe(1);
    const product = page.items[0];
    expect(product?.keywords).toEqual([
      expect.objectContaining({ term: 'linen tote', status: 'confirmed' }),
    ]);
    expect(service.get(product?.id ?? '')?.keywords[0]?.origin).toBe('derived');
    expect(service.listKeywordFacets()).toEqual([
      { keywordId: product?.keywords?.[0]?.keywordId, term: 'linen tote', productCount: 1 },
    ]);
  });

  it('keeps a weak title match on the collected keyword as proposed', () => {
    seedListing('l1', 'Ceramic mug');

    service.linkCollectedListings({
      term: 'linen tote',
      marketId: 'US',
      platform: 'etsy',
      listingExternalIds: ['ext-l1'],
    });

    const product = service.list({ limit: 10, offset: 0 }).items[0];
    expect(product?.keywords).toEqual([
      expect.objectContaining({ term: 'linen tote', status: 'proposed' }),
    ]);
  });

  it('matches singular and plural forms and skips stopword-only terms when linking', () => {
    seedListing('l1', 'Ceramic Mug');
    seedListing('l2', 'The best mugs');

    service.linkCollectedListings({
      term: 'mugs',
      marketId: 'US',
      platform: 'etsy',
      listingExternalIds: ['ext-l1', 'ext-l2'],
    });
    const page = service.list({ limit: 10, offset: 0 });
    expect(page.total).toBe(2);
    for (const product of page.items) {
      expect(product.keywords).toEqual([
        expect.objectContaining({ term: 'mugs', status: 'confirmed' }),
      ]);
      expect(detailOf(product.id).keywords[0]?.sourceKind).toBe('search_query');
    }

    seedListing('l3', 'Linen tote');
    service.linkCollectedListings({
      term: 'the and',
      marketId: 'US',
      platform: 'etsy',
      listingExternalIds: ['ext-l3'],
    });
    const stopwordProduct = service
      .list({ limit: 10, offset: 0 })
      .items.find((item) => item.id === deriveProductId('etsy', 'ext-l3'));
    expect(stopwordProduct?.keywords).toEqual([
      expect.objectContaining({ term: 'the and', status: 'proposed' }),
    ]);
  });

  it('projects the declared rating into list rows', () => {
    seedListing('l1', 'Linen tote');
    const product = service.ensureProductForListing(
      listings.findByPlatformExternalId('etsy', 'ext-l1')!,
    );
    observations.insert({
      id: 'obs-1',
      listingId: 'l1',
      observedAt: '2026-12-09T00:00:00.000Z',
      rating: 4.5,
      reviewCount: 12,
      sourceId: 'etsy',
    });

    const row = service.list({ limit: 10, offset: 0 }).items.find((item) => item.id === product.id);
    expect(row?.averageRating).toBe(4.5);
    expect(row?.ratingCoverage).toBe(1);
  });
});

describe('ProductService links', () => {
  it('adds, confirms and removes keywords from keyword ids', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    const keyword = keywords.ensureKeyword('linen tote', 'US');

    const added = service.updateKeywords({
      productId: product.id,
      add: [{ keywordId: keyword.id }],
    });
    expect(added[0]).toMatchObject({
      keywordId: keyword.id,
      term: 'linen tote',
      origin: 'manual',
      status: 'proposed',
      sourceKind: 'search_query',
    });

    const confirmed = service.updateKeywords({
      productId: product.id,
      confirm: [keyword.id],
    });
    expect(confirmed[0]?.status).toBe('confirmed');
    expect(detailOf(product.id).keywords).toHaveLength(1);

    expect(service.updateKeywords({ productId: product.id, remove: [keyword.id] })).toEqual([]);
  });

  it('ignores keyword links, hides them from detail and keeps derived proposals hidden', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    const keyword = keywords.ensureKeyword('linen tote bag', 'US');
    service.updateKeywords({
      productId: product.id,
      add: [{ keywordId: keyword.id }],
      confirm: [keyword.id],
    });
    links.upsertKeyword({
      productId: product.id,
      keywordId: keyword.id,
      origin: 'manual',
      status: 'confirmed',
      sourceKind: 'title_extract',
    });
    expect(detailOf(product.id).keywords[0]?.sourceKind).toBe('title_extract');

    const afterIgnore = service.updateKeywords({
      productId: product.id,
      ignore: [keyword.id],
    });
    expect(afterIgnore).toEqual([]);
    expect(detailOf(product.id).keywords).toEqual([]);
    expect(links.listKeywords(product.id)[0]?.status).toBe('ignored');

    service.linkCollectedListings({
      term: 'linen tote bag',
      marketId: 'US',
      platform: 'etsy',
      listingExternalIds: ['ext-l1'],
    });
    expect(links.listKeywords(product.id)[0]?.status).toBe('ignored');
    expect(detailOf(product.id).keywords).toEqual([]);
  });

  it('upserts free-text keyword terms and links them confirmed', () => {
    const product = service.ensureProductForListing(seedListing('l1'));

    const added = service.updateKeywords({
      productId: product.id,
      add: [{ term: '  Linen   Tote ', marketId: 'US' }],
    });
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      term: 'Linen   Tote',
      origin: 'manual',
      status: 'confirmed',
    });
    expect(keywords.listKeywords('US')).toHaveLength(1);

    const replayed = service.updateKeywords({
      productId: product.id,
      add: [{ term: 'linen tote', marketId: 'US' }],
    });
    expect(replayed).toHaveLength(1);
    expect(keywords.listKeywords('US')).toHaveLength(1);
  });

  it('excludes the product own listings from competitors', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    const competitor = seedListing('l9');

    const added = service.updateCompetitors({
      productId: product.id,
      add: [competitor.id],
      confirm: [competitor.id],
    });
    expect(added[0]).toMatchObject({
      listingId: competitor.id,
      title: competitor.title,
      platform: 'etsy',
      status: 'confirmed',
    });
    expect(detailOf(product.id).competitors).toHaveLength(1);

    expect(() => service.updateCompetitors({ productId: product.id, add: ['l1'] })).toThrow(
      /PRODUCT_COMPETITOR_OWN_LISTING/,
    );
  });

  it('suggests keywords found in its own titles, scoped by market', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    const us = keywords.ensureKeyword('linen tote', 'US');
    const de = keywords.ensureKeyword('linen', 'DE');
    keywords.ensureKeyword('ceramic mug', 'US');

    expect(service.suggestKeywords(product.id, 'US').map((s) => s.id)).toEqual([us.id]);
    expect(
      service
        .suggestKeywords(product.id)
        .map((s) => s.id)
        .sort(),
    ).toEqual([us.id, de.id].sort());

    links.upsertKeyword({
      productId: product.id,
      keywordId: us.id,
      origin: 'manual',
      status: 'confirmed',
    });
    expect(service.suggestKeywords(product.id, 'US')).toEqual([]);
  });

  it('returns no keyword suggestions for a product without listings', () => {
    products.create({ id: 'empty', canonicalName: 'Empty product' });
    keywords.ensureKeyword('linen tote', 'US');
    expect(service.suggestKeywords('empty')).toEqual([]);
  });

  it('suggests similar competitor listings and excludes own or linked ones', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    seedListing('l2');
    seedListing('l3', 'Ceramic mug');

    const suggestions = service.suggestCompetitors(product.id, 'US');
    expect(suggestions.map((suggestion) => suggestion.id)).toEqual(['l2']);
    expect(suggestions[0]?.label).toBe('Linen tote l2');
    expect(suggestions[0]?.confidence).toBe(0.5);

    service.updateCompetitors({ productId: product.id, add: ['l2'] });
    expect(service.suggestCompetitors(product.id, 'US')).toEqual([]);
  });

  it('returns no competitor suggestions without other listings', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    expect(service.suggestCompetitors(product.id, 'US')).toEqual([]);
  });

  it('adds and removes opportunity links', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    seedOpportunity('op-link', 'Botanical wall art');

    expect(
      service.updateOpportunities({ productId: product.id, add: ['op-link'] })[0],
    ).toMatchObject({ opportunityId: 'op-link', origin: 'manual', name: 'Botanical wall art' });

    expect(service.updateOpportunities({ productId: product.id, remove: ['op-link'] })).toEqual([]);
  });
});

describe('ProductService delete', () => {
  function rowCount(table: string, where: string, ...params: unknown[]): number {
    const row = handle.db.$client
      .prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`)
      .get(...params) as { count: number } | undefined;
    return row?.count ?? 0;
  }

  it('physically deletes a product, its listings and every product-owned row', () => {
    const target = service.ensureProductForListing(seedListing('l1'));
    const other = service.ensureProductForListing(seedListing('l2'));
    const opportunity = seedOpportunity('op1', 'Linen niche');
    const keyword = keywords.ensureKeyword('linen tote');
    const sharedEvidence = evidence.insert({
      id: 'ev-shared',
      sourceType: 'marketplace',
      collectedAt: '2026-12-01T00:00:00.000Z',
    });
    const mergedSource = products.create({ id: 'merged-source', canonicalName: 'Merged source' });
    products.update(mergedSource.id, { status: 'archived', mergedIntoId: target.id });

    links.upsertKeyword({ productId: target.id, keywordId: keyword.id, origin: 'manual' });
    links.upsertCompetitor({
      productId: target.id,
      listingId: 'l2',
      origin: 'manual',
      status: 'confirmed',
    });
    links.upsertCompetitor({
      productId: other.id,
      listingId: 'l1',
      origin: 'manual',
      status: 'confirmed',
    });
    links.linkOpportunity({
      productId: target.id,
      opportunityId: opportunity.id,
      origin: 'manual',
    });
    seedMatch();

    observations.insert({
      id: 'obs-1',
      listingId: 'l1',
      observedAt: '2026-12-05T00:00:00.000Z',
      reviewCount: 10,
      sourceId: 'etsy',
    });
    handle.db.$client
      .prepare(
        `INSERT INTO reviews (id, listing_id, external_id, rating, content, created_at, collected_at)
         VALUES ('review-1', 'l1', 'ext-review-1', 5, 'Soft linen', ?, ?)`,
      )
      .run('2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
    handle.db.$client
      .prepare(
        `INSERT INTO social_post_listings (post_id, listing_id, mention_type, method, confidence, created_at)
         VALUES ('post-1', 'l1', 'mention', 'manual', 0.8, ?)`,
      )
      .run('2026-12-01T00:00:00.000Z');
    handle.db.$client
      .prepare('INSERT INTO niche_listings (niche_id, listing_id, created_at) VALUES (?, ?, ?)')
      .run('niche-1', 'l1', '2026-12-01T00:00:00.000Z');
    handle.db.$client
      .prepare(
        `INSERT INTO keyword_serp_snapshots
           (id, keyword_id, platform_id, query_text, observed_at, created_at)
         VALUES ('snap-1', ?, 'etsy', 'linen tote', ?, ?)`,
      )
      .run(keyword.id, '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z');
    handle.db.$client
      .prepare(
        `INSERT INTO keyword_serp_results
           (id, snapshot_id, position, result_type, listing_id, platform, listing_external_id, created_at)
         VALUES ('serp-1', 'snap-1', 1, 'organic', 'l1', 'etsy', 'ext-l1', ?)`,
      )
      .run('2026-12-05T00:00:00.000Z');
    handle.db.$client
      .prepare(
        `INSERT INTO opportunity_dimension_assessments
           (opportunity_id, product_id, dimension, score, evidence_ids_json, method, assessed_at, updated_at)
         VALUES (?, ?, 'growth', 70, '["ev-shared"]', 'growth_rate_centered_50', ?, ?)`,
      )
      .run(opportunity.id, target.id, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    handle.db.$client
      .prepare(
        `INSERT INTO product_tracking_settings (product_id, created_at, updated_at)
         VALUES (?, ?, ?)`,
      )
      .run(target.id, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    handle.db.$client
      .prepare(
        `INSERT INTO supplier_quotes
           (id, supplier_id, product_id, unit_price, currency, minimum_order_quantity, evidence_id, created_at)
         VALUES ('quote-1', 'supplier-1', ?, 4, 'USD', 10, 'ev-shared', ?)`,
      )
      .run(target.id, '2026-12-01T00:00:00.000Z');
    handle.db.$client
      .prepare(
        `INSERT INTO cost_profiles (id, product_id, currency, created_at)
         VALUES ('cost-1', ?, 'USD', ?)`,
      )
      .run(target.id, '2026-12-01T00:00:00.000Z');
    handle.db.$client
      .prepare(
        `INSERT INTO profit_scenarios (id, name, product_id, input_json, result_json, created_at)
         VALUES ('scenario-1', 'Base', ?, '{}', '{}', ?)`,
      )
      .run(target.id, '2026-12-01T00:00:00.000Z');

    expect(service.delete(target.id)).toBe(true);

    expect(products.findById(target.id)).toBeUndefined();
    expect(listings.findById('l1')).toBeUndefined();
    expect(rowCount('listing_observations', 'listing_id = ?', 'l1')).toBe(0);
    expect(rowCount('reviews', 'listing_id = ?', 'l1')).toBe(0);
    expect(rowCount('social_post_listings', 'listing_id = ?', 'l1')).toBe(0);
    expect(rowCount('niche_listings', 'listing_id = ?', 'l1')).toBe(0);
    expect(rowCount('keyword_serp_results', 'listing_id = ?', 'l1')).toBe(0);
    expect(rowCount('keyword_serp_snapshots', 'id = ?', 'snap-1')).toBe(1);
    expect(
      rowCount('product_matches', 'source_listing_id = ? OR target_listing_id = ?', 'l1', 'l1'),
    ).toBe(0);
    expect(rowCount('product_keywords', 'product_id = ?', target.id)).toBe(0);
    expect(rowCount('product_competitors', 'product_id = ?', target.id)).toBe(0);
    // Another product must not keep a competitor link to a deleted listing.
    expect(rowCount('product_competitors', 'product_id = ?', other.id)).toBe(0);
    expect(rowCount('product_opportunities', 'product_id = ?', target.id)).toBe(0);
    expect(rowCount('product_tracking_settings', 'product_id = ?', target.id)).toBe(0);
    expect(rowCount('opportunity_dimension_assessments', 'product_id = ?', target.id)).toBe(0);
    expect(rowCount('supplier_quotes', 'product_id = ?', target.id)).toBe(0);
    expect(rowCount('cost_profiles', 'product_id = ?', target.id)).toBe(0);
    expect(rowCount('profit_scenarios', 'product_id = ?', target.id)).toBe(0);

    // Shared and unrelated rows survive.
    expect(products.findById(other.id)).toBeDefined();
    expect(listings.findById('l2')).toBeDefined();
    expect(opportunities.findById(opportunity.id)).toBeDefined();
    expect(rowCount('keywords', 'id = ?', keyword.id)).toBe(1);
    expect(evidence.findByIds([sharedEvidence.id])).toHaveLength(1);
    expect(products.findById(mergedSource.id)?.mergedIntoId).toBeUndefined();

    // Repeating the delete is a no-op instead of an error.
    expect(service.delete(target.id)).toBe(false);
  });

  it('deletes archived products that still have listings', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    products.update(product.id, { status: 'archived' });

    expect(service.delete(product.id)).toBe(true);
    expect(listings.findById('l1')).toBeUndefined();
  });
});

describe('ProductService status guards', () => {
  it('requires a listing before a product can be confirmed', () => {
    products.create({ id: 'empty', canonicalName: 'Empty product' });
    expect(() => service.update('empty', { status: 'confirmed' })).toThrow(/PRODUCT_CONFIRM_EMPTY/);
  });

  it('confirms a product that owns a listing', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    expect(service.update(product.id, { status: 'confirmed' }).status).toBe('confirmed');
  });

  it('refuses to archive a product through update while it owns listings', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    expect(() => service.update(product.id, { status: 'archived' })).toThrow(/PRODUCT_ARCHIVED/);
  });

  it('refuses to change an archived product', () => {
    products.create({ id: 'empty', canonicalName: 'Empty product' });
    service.archive('empty');
    expect(() => service.update('empty', { status: 'provisional' })).toThrow(/PRODUCT_ARCHIVED/);
  });

  it('refuses metadata and decision edits on an archived product', () => {
    products.create({ id: 'empty', canonicalName: 'Empty product' });
    service.archive('empty');
    expect(() => service.update('empty', { decision: 'pursue' })).toThrow(/PRODUCT_ARCHIVED/);
    expect(() => service.update('empty', { canonicalName: 'Renamed' })).toThrow(/PRODUCT_ARCHIVED/);
  });

  it('archives only products without their own listings', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    expect(() => service.archive(product.id)).toThrow(/PRODUCT_ARCHIVED/);

    const promoted = service.promoteOpportunity(seedOpportunity('op-empty', 'Empty idea').id);
    expect(service.archive(promoted.id).status).toBe('archived');
  });
});

describe('ProductService merge', () => {
  it('merges source products into a target and archives the sources', () => {
    const a = service.ensureProductForListing(seedListing('l1'));
    const b = service.ensureProductForListing(seedListing('l2'));
    service.merge(a.id, [b.id]);

    expect(listings.findById('l2')?.productId).toBe(a.id);
    expect(service.get(b.id)?.product.status).toBe('archived');
    expect(service.get(b.id)?.product.mergedIntoId).toBe(a.id);
  });

  it('moves links, profit rows and marks merged matches reviewed', () => {
    const a = service.ensureProductForListing(seedListing('l1'));
    const b = service.ensureProductForListing(seedListing('l2'));
    const keyword = keywords.ensureKeyword('linen tote');
    seedOpportunity('op-1', 'Botanical wall art');
    const competitor = seedListing('l9');

    links.upsertKeyword({
      productId: b.id,
      keywordId: keyword.id,
      origin: 'manual',
      status: 'confirmed',
    });
    links.upsertCompetitor({
      productId: b.id,
      listingId: competitor.id,
      origin: 'manual',
      status: 'confirmed',
    });
    links.linkOpportunity({ productId: b.id, opportunityId: 'op-1', origin: 'promoted' });
    profits.upsertQuote({
      id: 'quote-1',
      supplierId: 'supplier-1',
      productId: b.id,
      unitPrice: 6,
      currency: 'USD',
      minimumOrderQuantity: 10,
    });
    profits.upsertCostProfile({
      id: 'cost-1',
      profile: {
        productId: b.id,
        purchaseCost: 6,
        productionCost: 0,
        packagingCost: 0,
        inboundShipping: 0,
        outboundShipping: 0,
        platformFees: 0,
        paymentFees: 0,
        advertisingCost: 0,
        refundAllowance: 0,
        taxCost: 0,
        otherCosts: 0,
        currency: 'USD',
      },
    });
    handle.sqlite
      .prepare(
        `INSERT INTO profit_scenarios (id, name, product_id, input_json, result_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run('scenario-1', 'Base case', b.id, '{}', '{"netMargin":0.31}', '2026-12-02T00:00:00.000Z');
    const match = seedMatch();

    service.merge(a.id, [b.id]);

    expect(links.listKeywords(a.id).map((link) => link.keywordId)).toEqual([keyword.id]);
    expect(links.listCompetitors(a.id).map((link) => link.listingId)).toEqual([competitor.id]);
    expect(links.listOpportunities(a.id).map((link) => link.opportunityId)).toEqual(['op-1']);
    expect(profits.listQuotesByProduct(a.id).map((quote) => quote.id)).toEqual(['quote-1']);
    expect(
      handle.sqlite.prepare('SELECT product_id FROM cost_profiles WHERE id = ?').get('cost-1'),
    ).toEqual({ product_id: a.id });
    expect(
      handle.sqlite
        .prepare('SELECT product_id FROM profit_scenarios WHERE id = ?')
        .get('scenario-1'),
    ).toEqual({ product_id: a.id });
    expect(matches.findById(match.id)?.reviewedAt).toBeDefined();
    expect(detailOf(a.id).summary.listingCount).toBe(2);
  });

  it('refuses to merge a product into itself or an archived source', () => {
    const a = service.ensureProductForListing(seedListing('l1'));
    expect(() => service.merge(a.id, [a.id])).toThrow(/PRODUCT_MERGE_EMPTY/);

    const promoted = service.promoteOpportunity(seedOpportunity('op-x', 'Idea').id);
    service.archive(promoted.id);
    expect(() => service.merge(a.id, [promoted.id])).toThrow(/PRODUCT_ARCHIVED/);
  });
});

describe('ProductService tracking lifecycle', () => {
  it('resets cadence when leaving watch and records startedAt when returning', () => {
    products.create({ id: 'tracked', canonicalName: 'Tracked product' });
    service.update('tracked', { decision: 'watch' });
    expect(tracking.find('tracked')).toMatchObject({ cadence: 'manual' });
    expect(tracking.find('tracked')?.startedAt).toBeDefined();

    tracking.upsert({
      productId: 'tracked',
      cadence: 'daily',
      primaryListingId: 'l1',
      nextRefreshAt: '2026-12-16T00:00:00.000Z',
      lastRefreshStatus: 'running',
      lastRefreshTaskId: 'task-1',
    });
    service.update('tracked', { decision: 'undecided' });
    expect(tracking.find('tracked')).toMatchObject({ cadence: 'manual' });
    expect(tracking.find('tracked')?.nextRefreshAt).toBeUndefined();
    expect(tracking.find('tracked')?.primaryListingId).toBeUndefined();
    expect(tracking.find('tracked')?.lastRefreshTaskId).toBeUndefined();
    expect(tracking.find('tracked')?.startedAt).toBeUndefined();

    service.update('tracked', { decision: 'watch' });
    expect(tracking.find('tracked')).toMatchObject({ cadence: 'manual' });
    expect(tracking.find('tracked')?.startedAt).toBeDefined();
  });

  it('resets tracking settings when a product is archived', () => {
    products.create({ id: 'archive-me', canonicalName: 'Archive me' });
    service.update('archive-me', { decision: 'pursue' });
    tracking.upsert({
      productId: 'archive-me',
      cadence: 'weekly',
      nextRefreshAt: '2026-12-22T00:00:00.000Z',
    });

    service.archive('archive-me');

    expect(tracking.find('archive-me')).toMatchObject({ cadence: 'manual' });
    expect(tracking.find('archive-me')?.nextRefreshAt).toBeUndefined();
    expect(tracking.find('archive-me')?.startedAt).toBeUndefined();
  });

  it('moves tracking settings from merged sources onto the target', () => {
    const a = service.ensureProductForListing(seedListing('l1'));
    const b = service.ensureProductForListing(seedListing('l2'));
    tracking.upsert({ productId: a.id, cadence: 'manual', startedAt: '2026-12-01T00:00:00.000Z' });
    tracking.upsert({
      productId: b.id,
      cadence: 'daily',
      primaryListingId: 'l2',
      startedAt: '2026-12-02T00:00:00.000Z',
      nextRefreshAt: '2026-12-16T00:00:00.000Z',
    });

    service.merge(a.id, [b.id]);

    expect(tracking.find(b.id)).toBeUndefined();
    expect(tracking.find(a.id)).toMatchObject({
      cadence: 'daily',
      primaryListingId: 'l2',
      startedAt: '2026-12-01T00:00:00.000Z',
      nextRefreshAt: '2026-12-16T00:00:00.000Z',
    });
  });
});

describe('ProductService split', () => {
  it('refuses to split the last listing', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    expect(() => service.split(product.id, 'l1')).toThrow(
      /PRODUCT_SPLIT_LAST_LISTING|last listing/,
    );
  });

  it('moves a listing into a new provisional product', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    service.ensureProductForListing(seedListing('l2'));
    listings.upsert({ ...listings.findById('l2')!, productId: product.id });

    const created = service.split(product.id, 'l2');

    expect(created.status).toBe('provisional');
    expect(created.id).not.toBe(product.id);
    expect(listings.findById('l2')?.productId).toBe(created.id);
    expect(detailOf(product.id).summary.listingCount).toBe(1);
  });

  it('refuses a listing that belongs to another product', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    service.ensureProductForListing(seedListing('l2'));
    expect(() => service.split(product.id, 'l2')).toThrow(/PRODUCT_SPLIT_FOREIGN_LISTING/);
  });
});

describe('ProductService promotion', () => {
  it('inherits niche keywords and listings once when promoting', () => {
    const niche = niches.upsert({ id: 'niche-1', name: 'Botanical', marketId: 'US' });
    const keyword = keywords.ensureKeyword('botanical wall art', 'US');
    const competitor = seedListing('l9');
    niches.replaceKeywords(niche.id, [keyword.id]);
    niches.replaceListings(niche.id, [competitor.id]);
    const opportunity = seedOpportunity('op-niche', 'Botanical wall art', niche.id);

    const product = service.promoteOpportunity(opportunity.id);
    const detail = detailOf(product.id);

    expect(detail.keywords).toEqual([
      {
        productId: product.id,
        sourceKind: 'search_query',
        keywordId: keyword.id,
        term: 'botanical wall art',
        origin: 'inherited',
        status: 'confirmed',
      },
    ]);
    expect(detail.competitors).toEqual([
      {
        productId: product.id,
        listingId: competitor.id,
        title: competitor.title,
        platform: 'etsy',
        url: competitor.url,
        origin: 'inherited',
        status: 'confirmed',
      },
    ]);

    expect(service.promoteOpportunity(opportunity.id).id).toBe(product.id);
    expect(detailOf(product.id).keywords).toHaveLength(1);
    expect(detailOf(product.id).competitors).toHaveLength(1);
  });

  it('promotes an opportunity whose niche no longer exists without inventing links', () => {
    const product = service.promoteOpportunity(
      seedOpportunity('op-ghost-niche', 'Ghost niche idea', 'niche-missing').id,
    );
    const detail = detailOf(product.id);

    expect(detail.keywords).toEqual([]);
    expect(detail.competitors).toEqual([]);
    expect(detail.opportunities).toHaveLength(1);
  });

  it('promotes an opportunity idempotently', () => {
    const opportunity = seedOpportunity('op-1', 'Botanical wall art');

    const first = service.promoteOpportunity(opportunity.id);
    const second = service.promoteOpportunity(opportunity.id);
    expect(second.id).toBe(first.id);
    expect(first.status).toBe('confirmed');
    expect(service.get(first.id)?.opportunities).toHaveLength(1);
  });
});

describe('ProductService match review', () => {
  it('groups pending matches by product pair', () => {
    const a = service.ensureProductForListing(seedListing('l1'));
    const b = service.ensureProductForListing(seedListing('l2'));
    seedMatch(0.6);
    seedMatch(0.9, 'similar_product');

    const result = service.listMatches({ limit: 10 });

    expect(result.total).toBe(1);
    const [group] = result.groups;
    if (group === undefined) {
      throw new Error('expected one match group');
    }
    expect([group.left.id, group.right.id].sort()).toEqual([a.id, b.id].sort());
    expect(group.matches).toHaveLength(2);
    expect(group.highestConfidence).toBe(0.9);
  });

  it('rejects a match by only marking it reviewed', () => {
    const b = service.ensureProductForListing(seedListing('l2'));
    service.ensureProductForListing(seedListing('l1'));
    const match = seedMatch();

    expect(service.resolveMatch({ matchId: match.id, action: 'reject' })).toEqual({
      merged: false,
    });
    expect(matches.findById(match.id)?.reviewedAt).toBeDefined();
    expect(listings.findById('l2')?.productId).toBe(b.id);
    expect(service.listMatches()).toEqual({ groups: [], total: 0 });
  });

  it('requires a target product to merge a match', () => {
    service.ensureProductForListing(seedListing('l1'));
    service.ensureProductForListing(seedListing('l2'));
    const match = seedMatch();

    expect(() => service.resolveMatch({ matchId: match.id, action: 'merge' })).toThrow(
      /PRODUCT_RESOLVE_TARGET_REQUIRED/,
    );
  });

  it('merges both matched products into the chosen target', () => {
    const a = service.ensureProductForListing(seedListing('l1'));
    service.ensureProductForListing(seedListing('l2'));
    const match = seedMatch();

    expect(
      service.resolveMatch({ matchId: match.id, action: 'merge', targetProductId: a.id }),
    ).toEqual({ merged: true });
    expect(listings.findById('l2')?.productId).toBe(a.id);
    expect(matches.findById(match.id)?.reviewedAt).toBeDefined();
    expect(service.listMatches()).toEqual({ groups: [], total: 0 });
  });
});

describe('ProductService collected keyword backfill', () => {
  it('estimates keyword and link stats in dryRun without writing any rows', () => {
    const l1 = seedListing('l1', 'Linen tote bag');
    const l2 = seedListing('l2', 'Ceramic mug');
    seedListing('l3', 'Linen tote extra');
    const p1 = service.ensureProductForListing(l1);
    const p2 = service.ensureProductForListing(l2);

    const stats = service.linkCollectedListings({
      term: 'linen tote',
      marketId: 'US',
      platform: 'etsy',
      listingExternalIds: ['ext-l1', 'ext-l2', 'ext-l3', 'ext-missing'],
      dryRun: true,
    });

    expect(stats).toEqual({
      listingsScanned: 3,
      keywordsCreated: 1,
      linksCreated: 2,
      linksConfirmed: 1,
      linksProposed: 1,
    });
    expect(keywords.countKeywords()).toBe(0);
    expect(service.list({ limit: 20, offset: 0 }).total).toBe(2);
    expect(detailOf(p1.id).keywords).toEqual([]);
    expect(detailOf(p2.id).keywords).toEqual([]);
    expect(listings.findById('l1')?.productId).toBe(p1.id);
    expect(listings.findById('l2')?.productId).toBe(p2.id);
    expect(listings.findById('l3')?.productId).toBeUndefined();
  });

  it('writes keyword links once and reports zero new work on replay', () => {
    seedListing('l1', 'Linen tote bag');

    const first = service.linkCollectedListings({
      term: 'linen tote',
      marketId: 'US',
      platform: 'etsy',
      listingExternalIds: ['ext-l1', 'ext-l1'],
    });
    expect(first).toEqual({
      listingsScanned: 1,
      keywordsCreated: 1,
      linksCreated: 1,
      linksConfirmed: 1,
      linksProposed: 0,
    });

    const second = service.linkCollectedListings({
      term: 'linen tote',
      marketId: 'US',
      platform: 'etsy',
      listingExternalIds: ['ext-l1'],
    });
    expect(second).toEqual({
      listingsScanned: 1,
      keywordsCreated: 0,
      linksCreated: 0,
      linksConfirmed: 0,
      linksProposed: 0,
    });

    expect(keywords.countKeywords()).toBe(1);
    const product = service.list({ limit: 10, offset: 0 }).items[0];
    expect(product?.keywords).toEqual([
      expect.objectContaining({ term: 'linen tote', status: 'confirmed' }),
    ]);
    expect(detailOf(product?.id ?? '').keywords).toHaveLength(1);
  });
});

describe('ProductService collected keyword link status transitions', () => {
  it('previews an upgrade of a proposed link and confirms it once on execute', () => {
    const listing = seedListing('l1', 'Linen tote bag');
    const product = service.ensureProductForListing(listing);
    const keyword = keywords.ensureKeyword('linen tote', 'US');
    links.upsertKeyword({
      productId: product.id,
      keywordId: keyword.id,
      origin: 'derived',
      status: 'proposed',
    });

    const preview = service.linkCollectedListings({
      term: 'linen tote',
      marketId: 'US',
      platform: 'etsy',
      listingExternalIds: ['ext-l1'],
      dryRun: true,
    });
    expect(preview).toEqual({
      listingsScanned: 1,
      keywordsCreated: 0,
      linksCreated: 0,
      linksConfirmed: 1,
      linksProposed: 0,
    });
    expect(detailOf(product.id).keywords[0]?.status).toBe('proposed');

    const executed = service.linkCollectedListings({
      term: 'linen tote',
      marketId: 'US',
      platform: 'etsy',
      listingExternalIds: ['ext-l1'],
    });
    expect(executed).toEqual({
      listingsScanned: 1,
      keywordsCreated: 0,
      linksCreated: 0,
      linksConfirmed: 1,
      linksProposed: 0,
    });
    expect(detailOf(product.id).keywords[0]?.status).toBe('confirmed');

    const replay = service.linkCollectedListings({
      term: 'linen tote',
      marketId: 'US',
      platform: 'etsy',
      listingExternalIds: ['ext-l1'],
    });
    expect(replay).toEqual({
      listingsScanned: 1,
      keywordsCreated: 0,
      linksCreated: 0,
      linksConfirmed: 0,
      linksProposed: 0,
    });
  });
});

describe('ProductService derived opportunity links', () => {
  it('links a derived opportunity once and reports whether the link was added', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    seedOpportunity('op-derived', 'Botanical wall art');

    expect(service.linkDerivedOpportunity(product.id, 'op-derived')).toBe(true);
    expect(service.linkDerivedOpportunity(product.id, 'op-derived')).toBe(false);

    const detail = detailOf(product.id);
    expect(detail.opportunities).toEqual([
      {
        productId: product.id,
        opportunityId: 'op-derived',
        name: 'Botanical wall art',
        origin: 'derived',
        status: 'candidate',
      },
    ]);
  });

  it('skips archived and rejected products without writing links', () => {
    const promoted = service.promoteOpportunity(seedOpportunity('op-a', 'Archived idea').id);
    service.archive(promoted.id);
    seedOpportunity('op-b', 'Rejected idea');
    const rejected = service.promoteOpportunity(seedOpportunity('op-c', 'Rejected idea two').id);
    service.update(rejected.id, { decision: 'reject' });

    expect(service.linkDerivedOpportunity(promoted.id, 'op-b')).toBe(false);
    expect(service.linkDerivedOpportunity(rejected.id, 'op-b')).toBe(false);
    expect(links.listOpportunities(promoted.id).some((link) => link.opportunityId === 'op-b')).toBe(
      false,
    );
    expect(links.listOpportunities(rejected.id).some((link) => link.opportunityId === 'op-b')).toBe(
      false,
    );
  });

  it('throws PRODUCT_OPPORTUNITY_NOT_FOUND when the opportunity does not exist', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    expect(() => service.linkDerivedOpportunity(product.id, 'missing-op')).toThrow(
      /PRODUCT_OPPORTUNITY_NOT_FOUND/,
    );
  });
});

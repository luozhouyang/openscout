import {
  createDatabase,
  EvidenceRepository,
  KeywordRepository,
  ListingRepository,
  MatchRepository,
  ObservationRepository,
  OpportunityRepository,
  ProductLinkRepository,
  ProductRepository,
  ProfitRepository,
  SocialPostListingRepository,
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
let opportunities: OpportunityRepository;
let observations: ObservationRepository;
let evidence: EvidenceRepository;
let profits: ProfitRepository;
let socialLinks: SocialPostListingRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  products = new ProductRepository(handle.db);
  listings = new ListingRepository(handle.db);
  links = new ProductLinkRepository(handle.db);
  matches = new MatchRepository(handle.db);
  keywords = new KeywordRepository(handle.db);
  opportunities = new OpportunityRepository(handle.db);
  observations = new ObservationRepository(handle.db);
  evidence = new EvidenceRepository(handle.db);
  profits = new ProfitRepository(handle.db);
  socialLinks = new SocialPostListingRepository(handle.db);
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
    observations,
    socialLinks,
  });
});

afterEach(() => {
  handle.close();
});

function seedListing(id: string) {
  return listings.upsert({
    id,
    platformId: 'etsy',
    externalId: `ext-${id}`,
    url: `https://www.etsy.com/listing/${id}`,
    title: `Linen tote ${id}`,
    price: 20,
    currency: 'USD',
    imageUrls: [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-09T00:00:00.000Z',
  });
}

function seedOpportunity(id: string, name: string) {
  return opportunities.upsert({
    id,
    name,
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
    });

    const confirmed = service.updateKeywords({
      productId: product.id,
      confirm: [keyword.id],
    });
    expect(confirmed[0]?.status).toBe('confirmed');
    expect(detailOf(product.id).keywords).toHaveLength(1);

    expect(service.updateKeywords({ productId: product.id, remove: [keyword.id] })).toEqual([]);
  });

  it('defers free-text keyword terms to the later upsert seam', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    expect(() =>
      service.updateKeywords({ productId: product.id, add: [{ term: 'linen tote' }] }),
    ).toThrow(/PRODUCT_KEYWORD_TERM_DEFERRED/);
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

  it('adds and removes opportunity links', () => {
    const product = service.ensureProductForListing(seedListing('l1'));
    seedOpportunity('op-link', 'Botanical wall art');

    expect(
      service.updateOpportunities({ productId: product.id, add: ['op-link'] })[0],
    ).toMatchObject({ opportunityId: 'op-link', origin: 'manual', name: 'Botanical wall art' });

    expect(service.updateOpportunities({ productId: product.id, remove: ['op-link'] })).toEqual([]);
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

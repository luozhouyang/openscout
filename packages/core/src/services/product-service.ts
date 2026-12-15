import { createHash } from 'node:crypto';

import type {
  Evidence,
  ListingSellerSummary,
  PlatformListing,
  ProductCompetitorLink,
  ProductDetail,
  ProductKeywordLink,
  ProductMatch,
  ProductMatchListResult,
  ProductListResult,
  ProductOpportunityLink,
  ProductRecord,
  ProductResolveMatchInput,
  ProductStatus,
  ProductSuggestion,
  ProductSummary,
  ProductType,
  ProductUpdateCompetitorsInput,
  ProductUpdateInput,
  ProductUpdateKeywordsInput,
  ProductUpdateOpportunitiesInput,
} from '@product-scout/contracts';
import {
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
  ReviewRepository,
  SellerRepository,
  SocialPostListingRepository,
  type DatabaseClient,
  type TrackingRepository,
  type ListingRecord,
  type ProductListQuery,
  type ProductListRowRecord,
  type ProductRecord as StoredProductRecord,
  type SellerRecord,
} from '@product-scout/database';
import { keywordTokens } from '@product-scout/intelligence';
import { AppError, newId } from '@product-scout/shared';

import {
  suggestCompetitorLinks,
  suggestKeywordLinks,
  type CompetitorSuggestionCandidate,
} from './product-link-suggestions.ts';

/** Stable product id derived from the listing that first grouped it. */
export function deriveProductId(platformId: string, externalId: string): string {
  const hash = createHash('sha256').update(`${platformId}\u0000${externalId}`).digest('hex');
  return `product-${hash.slice(0, 32)}`;
}

/** Repository and clock dependencies; optional ones default to the same database. */
export interface ProductServiceDeps {
  db: DatabaseClient;
  products: ProductRepository;
  links: ProductLinkRepository;
  listings: ListingRepository;
  matches: MatchRepository;
  profits: ProfitRepository;
  evidence: EvidenceRepository;
  opportunities: OpportunityRepository;
  keywords?: KeywordRepository;
  niches?: NicheRepository;
  observations?: ObservationRepository;
  reviews?: ReviewRepository;
  sellers?: SellerRepository | undefined;
  socialLinks?: SocialPostListingRepository;
  tracking?: Pick<TrackingRepository, 'ensureTracked' | 'resetForUntracked' | 'mergeSettings'>;
  now?: () => string;
  createId?: () => string;
}

/** Product list filters with pagination defaults applied by the service. */
export type ProductListOptions = Omit<ProductListQuery, 'limit' | 'offset'> & {
  limit?: number | undefined;
  offset?: number | undefined;
};

/** Editable product fields; the id travels separately. */
export type ProductUpdatePatch = Omit<ProductUpdateInput, 'id'>;

export interface BackfillResult {
  /** Ungrouped listings considered in this pass. */
  scanned: number;
  /** Products created for previously ungrouped listings. */
  created: number;
  /** Listings whose derived product already existed. */
  skipped: number;
}

/** Keyword/link counts reported by `linkCollectedListings`. */
export interface CollectedKeywordLinkResult {
  listingsScanned: number;
  keywordsCreated: number;
  linksCreated: number;
  linksConfirmed: number;
  linksProposed: number;
}

/** Pending matches are scanned with this cap before grouping by product pair. */
const LIST_MATCHES_SCAN_LIMIT = 1000;

/** Default product detail evidence id budget, matching the evidence endpoint. */
const PRODUCT_EVIDENCE_LIMIT = 200;

/** Maximum number of keyword or competitor suggestions returned in one call. */
const PRODUCT_SUGGESTION_LIMIT = 10;

/** Per-listing bound on the match-candidate scan behind competitor suggestions. */
const PRODUCT_MATCH_CANDIDATE_LIMIT = 50;

const PRODUCT_TYPES: readonly ProductType[] = ['physical', 'digital', 'handmade', 'pod', 'unknown'];

/**
 * Product lifecycle over the persisted product workspace.
 *
 * A listing is grouped under a provisional product deterministically from its
 * platform and external id, so replaying collection never duplicates products.
 * Merging, splitting and opportunity promotion are the only ways a product's
 * membership changes; every merge runs in one transaction that moves listings,
 * links, supplier quotes, cost profiles and profit scenarios before archiving
 * the sources.
 *
 * The service validates transitions (a confirmed product needs a listing, an
 * archived product is read-only, only empty products can be archived) and
 * enriches link rows for the detail view, dropping rows whose target vanished
 * and reporting a warning instead of inventing data.
 */
export class ProductService {
  private readonly db: DatabaseClient;
  private readonly products: ProductRepository;
  private readonly links: ProductLinkRepository;
  private readonly listings: ListingRepository;
  private readonly matches: MatchRepository;
  private readonly profits: ProfitRepository;
  private readonly evidence: EvidenceRepository;
  private readonly opportunities: OpportunityRepository;
  private readonly keywords: KeywordRepository;
  private readonly niches: NicheRepository;
  private readonly observations: ObservationRepository;
  private readonly reviews: ReviewRepository;
  private readonly sellers: SellerRepository;
  private readonly socialLinks: SocialPostListingRepository;
  private readonly tracking:
    | Pick<TrackingRepository, 'ensureTracked' | 'resetForUntracked' | 'mergeSettings'>
    | undefined;
  private readonly now: () => string;
  private readonly createId: () => string;

  constructor(deps: ProductServiceDeps) {
    this.db = deps.db;
    this.products = deps.products;
    this.links = deps.links;
    this.listings = deps.listings;
    this.matches = deps.matches;
    this.profits = deps.profits;
    this.evidence = deps.evidence;
    this.opportunities = deps.opportunities;
    this.keywords = deps.keywords ?? new KeywordRepository(deps.db);
    this.niches = deps.niches ?? new NicheRepository(deps.db);
    this.observations = deps.observations ?? new ObservationRepository(deps.db);
    this.reviews = deps.reviews ?? new ReviewRepository(deps.db);
    this.sellers = deps.sellers ?? new SellerRepository(deps.db);
    this.socialLinks = deps.socialLinks ?? new SocialPostListingRepository(deps.db);
    this.tracking = deps.tracking;
    this.now = deps.now ?? (() => new Date().toISOString());
    this.createId = deps.createId ?? newId;
  }

  /** List rows with the archived view hidden unless the query opts in. */
  list(options: ProductListOptions = {}): ProductListResult {
    const result = this.products.list({
      ...options,
      limit: options.limit ?? 50,
      offset: options.offset ?? 0,
    });

    const sellersByProduct = new Map<string, ListingSellerSummary[]>();
    for (const row of this.listings.listSellerSummariesByProductIds(
      result.items.map((item) => item.id),
    )) {
      const current = sellersByProduct.get(row.productId);
      if (current === undefined) {
        sellersByProduct.set(row.productId, [row.seller]);
      } else {
        current.push(row.seller);
      }
    }

    return {
      items: result.items.map((row) => {
        const sellers = sellersByProduct.get(row.id);
        return {
          ...toSummary(row),
          ...(sellers === undefined ? {} : { sellers }),
        };
      }),
      total: result.total,
    };
  }

  /**
   * Groups listings just ingested by a search collection task and records the
   * search term as a derived keyword link on each resulting product.
   *
   * The link is grounded in the collection context, not invented: a title that
   * contains every keyword token is confirmed automatically, while a looser
   * result stays proposed for the user to confirm. Replays are idempotent
   * through the keyword/link upserts.
   *
   * With `dryRun: true` no keyword, product or link row is written and the
   * returned counts are the work the call would perform.
   */
  linkCollectedListings(input: {
    term: string;
    marketId?: string | undefined;
    platform: string;
    listingExternalIds: readonly string[];
    dryRun?: boolean | undefined;
  }): CollectedKeywordLinkResult {
    const result: CollectedKeywordLinkResult = {
      listingsScanned: 0,
      keywordsCreated: 0,
      linksCreated: 0,
      linksConfirmed: 0,
      linksProposed: 0,
    };
    const term = input.term.trim();
    if (term.length === 0 || input.listingExternalIds.length === 0) {
      return result;
    }

    const dryRun = input.dryRun === true;
    const existingKeyword = this.keywords.findByTerm(term, input.marketId);
    let keywordId: string;
    if (dryRun) {
      if (existingKeyword === undefined) {
        result.keywordsCreated = 1;
      }
      // An absent keyword cannot have links yet; dry-run still counts the
      // links that a real run would create without inventing an id to write.
      keywordId = existingKeyword?.id ?? '';
    } else {
      const keyword = this.keywords.ensureKeyword(term, input.marketId);
      if (existingKeyword === undefined) {
        result.keywordsCreated = 1;
      }
      keywordId = keyword.id;
    }

    const termTokens = [...new Set(keywordTokens(term))];
    const keywordKey = keywordId === '' ? '__pending_keyword__' : keywordId;
    const linkStatuses = new Map<string, Map<string, 'proposed' | 'confirmed' | 'ignored'>>();
    const linksFor = (productId: string): Map<string, 'proposed' | 'confirmed' | 'ignored'> => {
      const cached = linkStatuses.get(productId);
      if (cached !== undefined) {
        return cached;
      }
      const current = new Map<string, 'proposed' | 'confirmed' | 'ignored'>();
      if (keywordId !== '') {
        for (const row of this.links.listKeywords(productId)) {
          if (row.keywordId === keywordId) {
            current.set(row.keywordId, row.status);
          }
        }
      }
      linkStatuses.set(productId, current);
      return current;
    };

    for (const externalId of new Set(input.listingExternalIds)) {
      const listing = this.listings.findByPlatformExternalId(input.platform, externalId);
      if (listing === undefined) {
        continue;
      }
      result.listingsScanned += 1;
      const product = dryRun
        ? this.findExistingStoredProduct(listing)
        : this.ensureStoredProduct(listing);
      if (product === undefined) {
        continue;
      }
      const titleTokens = new Set(keywordTokens(listing.title));
      const matched = termTokens.filter((token) => titleTokens.has(token)).length;
      const confirmed = termTokens.length > 0 && matched === termTokens.length;
      const confidence =
        termTokens.length === 0 ? 0 : Math.round((matched / termTokens.length) * 10000) / 10000;

      const currentLinks = linksFor(product.id);
      const existingStatus = currentLinks.get(keywordKey);
      if (existingStatus === undefined) {
        result.linksCreated += 1;
        if (confirmed) {
          result.linksConfirmed += 1;
        } else {
          result.linksProposed += 1;
        }
      } else if (existingStatus === 'ignored') {
        // An ignored link stays ignored through a derived upsert; it is not
        // counted as new work or as a confirmation.
      } else if (existingStatus !== 'confirmed' && confirmed) {
        result.linksConfirmed += 1;
      }
      currentLinks.set(
        keywordKey,
        existingStatus === 'ignored'
          ? 'ignored'
          : existingStatus === 'confirmed' || confirmed
            ? 'confirmed'
            : 'proposed',
      );

      if (dryRun) {
        continue;
      }

      this.links.upsertKeyword({
        productId: product.id,
        keywordId,
        origin: 'derived',
        status: confirmed ? 'confirmed' : 'proposed',
        sourceKind: 'search_query',
        confidence,
      });
    }

    return result;
  }

  /** Keyword facets for the product list filter, most-used first. */
  listKeywordFacets(): Array<{ keywordId: string; term: string; productCount: number }> {
    return this.products.listKeywordFacets();
  }

  /** Detail view, or undefined when the product does not exist. */
  get(id: string): ProductDetail | undefined {
    const product = this.products.findById(id);
    if (product === undefined) {
      return undefined;
    }

    const warnings: string[] = [];
    const listings = this.listings.listByProduct(id);

    const sellerIds = [
      ...new Set(
        listings
          .map((listing) => listing.sellerId)
          .filter((sellerId): sellerId is string => sellerId !== undefined),
      ),
    ];
    const sellerSummaries = new Map(
      this.sellers
        .findByIds(sellerIds)
        .map((seller) => [seller.id, toListingSellerSummary(seller)]),
    );
    const enrichedListings = listings.map((listing) =>
      toPlatformListing(
        listing,
        listing.sellerId === undefined ? undefined : sellerSummaries.get(listing.sellerId),
      ),
    );

    return {
      product: toProductRecord(product),
      listings: enrichedListings,
      keywords: this.keywordLinks(id, warnings),
      competitors: this.competitorLinks(id, warnings),
      opportunities: this.opportunityLinks(id, warnings),
      pendingMatches: this.pendingMatchesFor(listings),
      summary: this.summarize(product),
      evidenceIds: this.evidenceIdsFor(id).sort(compareText),
      warnings,
    };
  }

  /** Persisted provided evidence for one product, newest collected first. */
  getEvidence(productId: string, limit = PRODUCT_EVIDENCE_LIMIT): Evidence[] {
    this.requireProduct(productId);
    const evidence = this.evidence.findByIds(this.evidenceIdsFor(productId));

    return evidence
      .sort((left, right) => {
        const byCollected = right.collectedAt.localeCompare(left.collectedAt);
        return byCollected === 0 ? compareText(right.id, left.id) : byCollected;
      })
      .slice(0, Math.max(0, limit));
  }

  /**
   * Applies the supplied fields after validating the status transition.
   *
   * Confirming needs at least one listing, archiving is only for empty
   * products, and an archived product is terminal until it is merged into.
   */
  update(id: string, patch: ProductUpdatePatch): ProductRecord {
    const product = this.requireProduct(id);
    if (product.status === 'archived') {
      throw new AppError('INVALID_INPUT', `PRODUCT_ARCHIVED: product ${id} is archived`);
    }
    if (patch.status !== undefined) {
      this.assertStatusChange(product, patch.status);
    }

    const updated = this.db.transaction(() => {
      const row = this.products.update(id, patch);
      if (row === undefined) {
        throw new AppError('INTERNAL_ERROR', `product ${id} disappeared during update`);
      }
      if (patch.decision !== undefined && patch.decision !== product.decision) {
        const nowTracked = patch.decision === 'watch' || patch.decision === 'pursue';
        const wasTracked = product.decision === 'watch' || product.decision === 'pursue';
        if (nowTracked) {
          this.tracking?.ensureTracked(id, this.now());
        } else if (wasTracked) {
          this.tracking?.resetForUntracked(id);
        }
      }
      return row;
    });
    return toProductRecord(updated);
  }

  /**
   * Groups every ungrouped listing under its derived provisional product.
   *
   * Listings are read once, then processed in batches; each batch creates
   * products and rewrites listing membership in one transaction, so a crash
   * leaves no listing pointing at a product that was never written.
   */
  backfillFromListings(batchSize = 200): BackfillResult {
    const ungrouped = this.listings.list().filter((listing) => listing.productId === undefined);
    const size = Math.max(1, Math.trunc(batchSize));
    let created = 0;
    let skipped = 0;

    for (let start = 0; start < ungrouped.length; start += size) {
      const batch = ungrouped.slice(start, start + size);
      this.db.transaction(() => {
        for (const listing of batch) {
          const derivedId = deriveProductId(listing.platformId, listing.externalId);
          const existing = this.products.findById(derivedId);
          let productId = derivedId;

          if (existing === undefined) {
            this.products.create({
              id: derivedId,
              canonicalName: listing.title,
              productType: 'unknown',
              status: 'provisional',
            });
            created += 1;
          } else {
            productId = this.followMerged(existing).id;
            skipped += 1;
          }

          this.writeListingProduct(listing.id, productId);
        }
      });
    }

    return { scanned: ungrouped.length, created, skipped };
  }

  /**
   * Returns the product a listing belongs to, creating a provisional product
   * on first sight and writing the membership back to the listing.
   */
  ensureProductForListing(listing: ListingRecord): ProductRecord {
    return toProductRecord(this.ensureStoredProduct(listing));
  }

  /**
   * Merges every source product into the target and archives the sources.
   *
   * One transaction moves listings, keyword/competitor/opportunity links,
   * supplier quotes, cost profiles and profit scenarios, then marks the
   * matches between the merged listings reviewed. Nothing merges implicitly:
   * only an explicit, validated call rewrites membership.
   */
  merge(targetId: string, sourceIds: readonly string[]): ProductRecord {
    const target = this.requireProduct(targetId);
    if (target.status === 'archived') {
      throw new AppError('INVALID_INPUT', `PRODUCT_ARCHIVED: product ${targetId} is archived`);
    }

    const anonymous = [...new Set(sourceIds)].filter((id) => id !== targetId);
    if (anonymous.length === 0) {
      throw new AppError('INVALID_INPUT', 'PRODUCT_MERGE_EMPTY: a merge needs at least one source');
    }

    const sources: StoredProductRecord[] = [];
    for (const sourceId of anonymous) {
      const source = this.requireProduct(sourceId);
      if (source.status === 'archived') {
        throw new AppError(
          'INVALID_INPUT',
          `PRODUCT_ARCHIVED: source product ${sourceId} is archived`,
        );
      }
      sources.push(source);
    }

    const sourceIdSet = new Set(sources.map((source) => source.id));
    if (this.ancestry(target).some((ancestorId) => sourceIdSet.has(ancestorId))) {
      throw new AppError(
        'INVALID_INPUT',
        'PRODUCT_MERGE_CYCLE: the target product descends from one of the sources',
      );
    }
    for (const source of sources) {
      if (this.ancestry(source).includes(targetId)) {
        throw new AppError(
          'INVALID_INPUT',
          `PRODUCT_MERGE_CYCLE: source product ${source.id} descends from the target`,
        );
      }
    }

    const mergedListingIds = [
      ...this.listings.listByProduct(targetId).map((listing) => listing.id),
      ...sources.flatMap((source) =>
        this.listings.listByProduct(source.id).map((listing) => listing.id),
      ),
    ];

    this.db.transaction(() => {
      for (const source of sources) {
        this.reassignListings(targetId, source.id);
      }
      this.links.moveLinks(
        targetId,
        sources.map((source) => source.id),
      );
      for (const source of sources) {
        this.reassignProfitRows(targetId, source.id);
        this.products.update(source.id, { status: 'archived', mergedIntoId: targetId });
      }
      this.tracking?.mergeSettings(
        targetId,
        sources.map((source) => source.id),
      );
      this.markMatchesReviewed(mergedListingIds, this.now());
    });

    return toProductRecord(this.requireProduct(targetId));
  }

  /**
   * Detaches one listing from a product into a fresh provisional product.
   * The last listing cannot be split off, and a foreign listing is refused.
   */
  split(productId: string, listingId: string): ProductRecord {
    this.requireProduct(productId);
    const listing = this.listings.findById(listingId);
    if (listing === undefined) {
      throw new AppError('INVALID_INPUT', `PRODUCT_LISTING_NOT_FOUND: listing ${listingId}`);
    }
    if (listing.productId !== productId) {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_SPLIT_FOREIGN_LISTING: listing ${listingId} does not belong to product ${productId}`,
      );
    }
    if (this.listings.listByProduct(productId).length < 2) {
      throw new AppError(
        'INVALID_INPUT',
        'PRODUCT_SPLIT_LAST_LISTING: cannot split the last listing of a product',
      );
    }

    return toProductRecord(
      this.db.transaction(() => {
        const created = this.products.create({
          id: this.createId(),
          canonicalName: listing.title,
          productType: 'unknown',
          status: 'provisional',
        });
        this.writeListingProduct(listing.id, created.id);
        return created;
      }),
    );
  }

  /**
   * Promotes an opportunity into a confirmed product exactly once.
   *
   * A promoted link whose product is still live is reused, so replaying the
   * action returns the same product and never re-runs inheritance. When the
   * opportunity belongs to a persisted niche, the niche's keywords and listings
   * are copied in as inherited, confirmed links; the upserts keep the copy
   * idempotent and nothing is invented for a missing niche or listing.
   */
  promoteOpportunity(opportunityId: string): ProductRecord {
    const opportunity = this.opportunities.findById(opportunityId);
    if (opportunity === undefined) {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_OPPORTUNITY_NOT_FOUND: opportunity ${opportunityId}`,
      );
    }

    const promotedId = this.promotedProductId(opportunityId);
    if (promotedId !== undefined) {
      return toProductRecord(this.requireProduct(promotedId));
    }

    return toProductRecord(
      this.db.transaction(() => {
        const created = this.products.create({
          id: this.createId(),
          canonicalName: opportunity.name,
          ...(opportunity.description === undefined
            ? {}
            : { description: opportunity.description }),
          productType: 'unknown',
          status: 'confirmed',
        });
        this.links.linkOpportunity({
          productId: created.id,
          opportunityId,
          origin: 'promoted',
        });
        this.inheritNicheLinks(created.id, opportunity.nicheId);
        return created;
      }),
    );
  }

  /**
   * Resolves one pending match: a merge folds both side products into the
   * named target, a reject only records the review decision.
   */
  resolveMatch(input: ProductResolveMatchInput): { merged: boolean } {
    const match = this.matches.findById(input.matchId);
    if (match === undefined) {
      throw new AppError('INVALID_INPUT', `PRODUCT_MATCH_NOT_FOUND: match ${input.matchId}`);
    }

    if (input.action === 'reject') {
      this.matches.markReviewed(match.id);
      return { merged: false };
    }

    if (input.targetProductId === undefined) {
      throw new AppError(
        'INVALID_INPUT',
        'PRODUCT_RESOLVE_TARGET_REQUIRED: a merge needs targetProductId',
      );
    }

    const left = this.requireListing(match.sourceListingId);
    const right = this.requireListing(match.targetListingId);
    const leftProductId = this.ensureStoredProduct(left).id;
    const rightProductId = this.ensureStoredProduct(right).id;
    const targetId = input.targetProductId;

    if (targetId !== leftProductId && targetId !== rightProductId) {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_RESOLVE_TARGET_INVALID: product ${targetId} is not one of the matched products`,
      );
    }

    const sources = [...new Set([leftProductId, rightProductId])].filter((id) => id !== targetId);
    if (sources.length > 0) {
      this.merge(targetId, sources);
    }
    this.matches.markReviewed(match.id);

    return { merged: sources.length > 0 };
  }

  /**
   * Pending matches grouped by product pair for the merge review queue.
   *
   * A group is skipped when either listing is ungrouped, one side product is
   * missing, or either product is archived; totals count groups, not matches.
   */
  listMatches(
    input: { limit?: number | undefined; offset?: number | undefined } = {},
  ): ProductMatchListResult {
    const limit = Math.max(1, Math.trunc(input.limit ?? 50));
    const offset = Math.max(0, Math.trunc(input.offset ?? 0));
    const pending = this.matches.listPending(LIST_MATCHES_SCAN_LIMIT);
    const groups = new Map<
      string,
      { left: StoredProductRecord; right: StoredProductRecord; matches: ProductMatch[] }
    >();

    for (const match of pending) {
      const leftListing = this.listings.findById(match.sourceListingId);
      const rightListing = this.listings.findById(match.targetListingId);
      if (leftListing?.productId === undefined || rightListing?.productId === undefined) {
        continue;
      }
      if (leftListing.productId === rightListing.productId) {
        continue;
      }

      const [leftId, rightId] =
        leftListing.productId <= rightListing.productId
          ? [leftListing.productId, rightListing.productId]
          : [rightListing.productId, leftListing.productId];
      const left = this.products.findById(leftId);
      const right = this.products.findById(rightId);
      if (left === undefined || right === undefined) {
        continue;
      }
      if (left.status === 'archived' || right.status === 'archived') {
        continue;
      }

      const key = `${leftId}\u0000${rightId}`;
      const existing = groups.get(key);
      if (existing === undefined) {
        groups.set(key, { left, right, matches: [match] });
      } else {
        existing.matches.push(match);
      }
    }

    const rows = [...groups.values()]
      .map((group) => ({
        left: this.summarize(group.left),
        right: this.summarize(group.right),
        matches: group.matches,
        highestConfidence: group.matches.reduce(
          (highest, match) => (match.confidence > highest ? match.confidence : highest),
          0,
        ),
      }))
      .sort(
        (left, right) =>
          right.highestConfidence - left.highestConfidence ||
          compareText(left.left.id, right.left.id) ||
          compareText(left.right.id, right.right.id),
      );

    return { groups: rows.slice(offset, offset + limit), total: rows.length };
  }

  /**
   * Physically deletes a product and every row that only exists for it.
   *
   * A product owns its listings, so the listing-derived observations, reviews,
   * social/niche links and matches go with it. Product-level keyword,
   * competitor, opportunity, tracking, sourcing, profit and scoring rows are
   * removed too. Shared entities (keywords, sellers, opportunities, evidence,
   * social posts and historical reports) stay; products that were merged into
   * this one keep their archived row but lose the dangling mergedIntoId.
   *
   * The operation is a single transaction and is idempotent: deleting an id
   * that no longer exists returns false without touching anything.
   */
  delete(id: string): boolean {
    if (this.products.findById(id) === undefined) {
      return false;
    }

    const listingsOfProduct = 'SELECT id FROM platform_listings WHERE product_id = ?';

    this.db.transaction(() => {
      // Listing-owned rows must go before the listings themselves.
      for (const table of [
        'listing_observations',
        'reviews',
        'social_post_listings',
        'niche_listings',
        'keyword_serp_results',
        'product_competitors',
      ]) {
        this.db.$client
          .prepare(`DELETE FROM ${table} WHERE listing_id IN (${listingsOfProduct})`)
          .run(id);
      }
      this.db.$client
        .prepare(
          `DELETE FROM product_matches
            WHERE source_listing_id IN (${listingsOfProduct})
               OR target_listing_id IN (${listingsOfProduct})`,
        )
        .run(id, id);

      // Product-owned rows and links.
      for (const table of [
        'product_keywords',
        'product_competitors',
        'product_opportunities',
        'product_tracking_settings',
        'opportunity_dimension_assessments',
        'supplier_quotes',
        'cost_profiles',
        'profit_scenarios',
      ]) {
        this.db.$client.prepare(`DELETE FROM ${table} WHERE product_id = ?`).run(id);
      }

      // Archived merge sources may still point at this product.
      this.db.$client
        .prepare('UPDATE products SET merged_into_id = NULL WHERE merged_into_id = ?')
        .run(id);
      this.db.$client.prepare('DELETE FROM platform_listings WHERE product_id = ?').run(id);
      this.db.$client.prepare('DELETE FROM products WHERE id = ?').run(id);
    });

    return true;
  }

  /** Archives an empty product, or a source that was already merged away. */
  archive(id: string): ProductRecord {
    const product = this.requireProduct(id);
    if (product.status === 'archived') {
      this.tracking?.resetForUntracked(id);
      return toProductRecord(product);
    }

    if (this.listings.listByProduct(id).length > 0) {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_ARCHIVED: product ${id} still owns listings and cannot be archived`,
      );
    }

    const updated = this.db.transaction(() => {
      const row = this.products.update(id, { status: 'archived' });
      if (row === undefined) {
        throw new AppError('INTERNAL_ERROR', `product ${id} disappeared during archive`);
      }
      this.tracking?.resetForUntracked(id);
      return row;
    });
    return toProductRecord(updated);
  }

  /**
   * Adds, confirms and removes keyword links.
   *
   * A keyword id must already exist and is linked as a proposal; a free-text
   * term is upserted through the keyword repository first and linked confirmed,
   * because the user typed it deliberately.
   */
  updateKeywords(input: ProductUpdateKeywordsInput): ProductKeywordLink[] {
    this.requireActiveProduct(input.productId);

    for (const item of input.add ?? []) {
      if ('term' in item) {
        const keyword = this.keywords.ensureKeyword(item.term, item.marketId);
        this.links.upsertKeyword({
          productId: input.productId,
          keywordId: keyword.id,
          origin: 'manual',
          status: 'confirmed',
        });
        continue;
      }
      if (this.keywords.findById(item.keywordId) === undefined) {
        throw new AppError('INVALID_INPUT', `PRODUCT_KEYWORD_NOT_FOUND: keyword ${item.keywordId}`);
      }
      this.links.upsertKeyword({
        productId: input.productId,
        keywordId: item.keywordId,
        origin: 'manual',
        status: 'proposed',
      });
    }

    for (const keywordId of input.confirm ?? []) {
      this.links.confirmKeyword(input.productId, keywordId);
    }
    for (const keywordId of input.remove ?? []) {
      this.links.removeKeyword(input.productId, keywordId);
    }
    for (const keywordId of input.ignore ?? []) {
      this.links.ignoreKeyword(input.productId, keywordId);
    }

    return this.keywordLinks(input.productId, []);
  }

  /**
   * Suggests persisted keywords that the product's own listing titles contain.
   *
   * Only stored data is matched: with no titles or no keywords the result is
   * empty, and already linked keywords are omitted. Passing a market narrows
   * the keyword corpus to that market; omitting it considers every keyword.
   */
  suggestKeywords(productId: string, marketId?: string): ProductSuggestion[] {
    this.requireProduct(productId);
    const titles = this.listings.listByProduct(productId).map((listing) => listing.title);

    return suggestKeywordLinks({
      titles,
      keywords: this.keywords.listKeywords(marketId),
      existingKeywordIds: this.links.listKeywords(productId).map((link) => link.keywordId),
      limit: PRODUCT_SUGGESTION_LIMIT,
    });
  }

  /**
   * Suggests competitor listings by title similarity to the product's titles.
   *
   * Candidates come from the listing repository's match-candidate query, own
   * and already linked listings are excluded, and no candidates means no
   * suggestions. The market id is part of the IPC contract; listings carry no
   * market column yet, so it does not narrow the candidate corpus.
   */
  suggestCompetitors(productId: string, marketId: string): ProductSuggestion[] {
    this.requireProduct(productId);
    const own = this.listings.listByProduct(productId);
    const candidates = new Map<string, CompetitorSuggestionCandidate>();

    for (const listing of own) {
      const matches = this.listings.findMatchCandidates({
        listingId: listing.id,
        ...(listing.category === undefined ? {} : { category: listing.category }),
        limit: PRODUCT_MATCH_CANDIDATE_LIMIT,
      });
      for (const candidate of matches) {
        if (!candidates.has(candidate.id)) {
          candidates.set(candidate.id, { id: candidate.id, title: candidate.title });
        }
      }
    }

    return suggestCompetitorLinks({
      ownListingIds: own.map((listing) => listing.id),
      ownTitles: own.map((listing) => listing.title),
      candidates: [...candidates.values()],
      existingListingIds: this.links.listCompetitors(productId).map((link) => link.listingId),
      limit: PRODUCT_SUGGESTION_LIMIT,
    });
  }

  /**
   * Adds, confirms and removes competitor links. A listing already owned by
   * the product is refused: a product cannot compete with itself.
   */
  updateCompetitors(input: ProductUpdateCompetitorsInput): ProductCompetitorLink[] {
    this.requireActiveProduct(input.productId);

    for (const listingId of input.add ?? []) {
      const listing = this.listings.findById(listingId);
      if (listing === undefined) {
        throw new AppError(
          'INVALID_INPUT',
          `PRODUCT_COMPETITOR_LISTING_NOT_FOUND: listing ${listingId}`,
        );
      }
      if (listing.productId === input.productId) {
        throw new AppError(
          'INVALID_INPUT',
          `PRODUCT_COMPETITOR_OWN_LISTING: listing ${listingId} belongs to the product`,
        );
      }
      this.links.upsertCompetitor({
        productId: input.productId,
        listingId,
        origin: 'manual',
        status: 'proposed',
      });
    }

    for (const listingId of input.confirm ?? []) {
      this.links.confirmCompetitor(input.productId, listingId);
    }
    for (const listingId of input.remove ?? []) {
      this.links.removeCompetitor(input.productId, listingId);
    }

    return this.competitorLinks(input.productId, []);
  }

  /** Adds and removes opportunity links for one product. */
  updateOpportunities(input: ProductUpdateOpportunitiesInput): ProductOpportunityLink[] {
    this.requireActiveProduct(input.productId);

    for (const opportunityId of input.add ?? []) {
      if (this.opportunities.findById(opportunityId) === undefined) {
        throw new AppError(
          'INVALID_INPUT',
          `PRODUCT_OPPORTUNITY_NOT_FOUND: opportunity ${opportunityId}`,
        );
      }
      this.links.linkOpportunity({
        productId: input.productId,
        opportunityId,
        origin: 'manual',
      });
    }
    for (const opportunityId of input.remove ?? []) {
      this.links.unlinkOpportunity(input.productId, opportunityId);
    }

    return this.opportunityLinks(input.productId, []);
  }

  /** Idempotently links a discovered opportunity to a product as derived. */
  linkDerivedOpportunity(productId: string, opportunityId: string): boolean {
    const product = this.products.findById(productId);
    if (product === undefined || product.status === 'archived' || product.decision === 'reject') {
      return false;
    }
    if (this.opportunities.findById(opportunityId) === undefined) {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_OPPORTUNITY_NOT_FOUND: opportunity ${opportunityId}`,
      );
    }
    return this.links.linkOpportunity({ productId, opportunityId, origin: 'derived' });
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  /** Read-only product resolution for dry runs; never writes membership. */
  private findExistingStoredProduct(listing: ListingRecord): StoredProductRecord | undefined {
    if (listing.productId !== undefined) {
      const existing = this.products.findById(listing.productId);
      if (existing !== undefined) {
        return this.followMerged(existing);
      }
    }

    const derivedId = deriveProductId(listing.platformId, listing.externalId);
    const existing = this.products.findById(derivedId);
    return existing === undefined ? undefined : this.followMerged(existing);
  }

  private ensureStoredProduct(listing: ListingRecord): StoredProductRecord {
    if (listing.productId !== undefined) {
      const existing = this.products.findById(listing.productId);
      if (existing !== undefined) {
        const resolved = this.followMerged(existing);
        if (resolved.id !== listing.productId) {
          this.writeListingProduct(listing.id, resolved.id);
        }
        return resolved;
      }
    }

    const derivedId = deriveProductId(listing.platformId, listing.externalId);
    const existing = this.products.findById(derivedId);
    if (existing !== undefined) {
      const resolved = this.followMerged(existing);
      this.writeListingProduct(listing.id, resolved.id);
      return resolved;
    }

    return this.db.transaction(() => {
      const created = this.products.create({
        id: derivedId,
        canonicalName: listing.title,
        productType: 'unknown',
        status: 'provisional',
      });
      this.writeListingProduct(listing.id, created.id);
      return created;
    });
  }

  /** Follows `mergedIntoId` to the live product a merged row now designates. */
  private followMerged(product: StoredProductRecord): StoredProductRecord {
    let current = product;
    const seen = new Set<string>([product.id]);
    while (current.mergedIntoId !== undefined && !seen.has(current.mergedIntoId)) {
      const next = this.products.findById(current.mergedIntoId);
      if (next === undefined) {
        break;
      }
      seen.add(next.id);
      current = next;
    }
    return current;
  }

  private ancestry(product: StoredProductRecord): string[] {
    const ancestors: string[] = [];
    let current = product.mergedIntoId;
    while (current !== undefined && !ancestors.includes(current)) {
      ancestors.push(current);
      current = this.products.findById(current)?.mergedIntoId;
    }
    return ancestors;
  }

  private requireProduct(id: string): StoredProductRecord {
    const product = this.products.findById(id);
    if (product === undefined) {
      throw new AppError('INVALID_INPUT', `PRODUCT_NOT_FOUND: product ${id} does not exist`);
    }
    return product;
  }

  private requireActiveProduct(id: string): StoredProductRecord {
    const product = this.requireProduct(id);
    if (product.status === 'archived') {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_ARCHIVED: product ${id} is archived and read-only`,
      );
    }
    return product;
  }

  private requireListing(id: string): ListingRecord {
    const listing = this.listings.findById(id);
    if (listing === undefined) {
      throw new AppError('INVALID_INPUT', `PRODUCT_LISTING_NOT_FOUND: listing ${id}`);
    }
    return listing;
  }

  private assertStatusChange(product: StoredProductRecord, status: ProductStatus): void {
    if (status === product.status) {
      return;
    }
    if (product.status === 'archived') {
      throw new AppError('INVALID_INPUT', `PRODUCT_ARCHIVED: product ${product.id} is archived`);
    }
    const listingCount = this.listings.listByProduct(product.id).length;
    if (status === 'confirmed' && listingCount === 0) {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_CONFIRM_EMPTY: product ${product.id} needs a listing before it can be confirmed`,
      );
    }
    if (status === 'archived' && listingCount > 0) {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_ARCHIVED: product ${product.id} still owns listings and cannot be archived`,
      );
    }
  }

  private writeListingProduct(listingId: string, productId: string): void {
    this.db.$client
      .prepare('UPDATE platform_listings SET product_id = ? WHERE id = ?')
      .run(productId, listingId);
  }

  /** Moves every listing of one product to another inside the caller's transaction. */
  private reassignListings(targetId: string, sourceId: string): void {
    this.db.$client
      .prepare('UPDATE platform_listings SET product_id = ? WHERE product_id = ?')
      .run(targetId, sourceId);
  }

  /** Moves supplier quotes, cost profiles and profit scenarios together. */
  private reassignProfitRows(targetId: string, sourceId: string): void {
    for (const table of ['supplier_quotes', 'cost_profiles', 'profit_scenarios']) {
      this.db.$client
        .prepare(`UPDATE ${table} SET product_id = ? WHERE product_id = ?`)
        .run(targetId, sourceId);
    }
  }

  /** Marks the matches whose both sides now belong to the merged product reviewed. */
  private markMatchesReviewed(listingIds: readonly string[], reviewedAt: string): void {
    const ids = [...new Set(listingIds)];
    if (ids.length === 0) {
      return;
    }
    const placeholders = ids.map(() => '?').join(', ');
    this.db.$client
      .prepare(
        `UPDATE product_matches
            SET reviewed_at = ?
          WHERE reviewed_at IS NULL
            AND source_listing_id IN (${placeholders})
            AND target_listing_id IN (${placeholders})`,
      )
      .run(reviewedAt, ...ids, ...ids);
  }

  /**
   * Copies a niche's keywords and listings onto a freshly promoted product.
   *
   * Called inside the promotion transaction. Links are written as inherited
   * and confirmed, and the repository upserts make a repeat a no-op. Missing
   * keywords or listings are skipped instead of being invented.
   */
  private inheritNicheLinks(productId: string, nicheId: string | undefined): void {
    if (nicheId === undefined) {
      return;
    }
    const niche = this.niches.findById(nicheId);
    if (niche === undefined) {
      return;
    }

    for (const keywordId of niche.keywordIds) {
      if (this.keywords.findById(keywordId) === undefined) {
        continue;
      }
      this.links.upsertKeyword({
        productId,
        keywordId,
        origin: 'inherited',
        status: 'confirmed',
      });
    }

    for (const listingId of this.niches.listListings(niche.id)) {
      const listing = this.listings.findById(listingId);
      if (listing === undefined || listing.productId === productId) {
        continue;
      }
      this.links.upsertCompetitor({
        productId,
        listingId,
        origin: 'inherited',
        status: 'confirmed',
      });
    }
  }

  private promotedProductId(opportunityId: string): string | undefined {
    const row = this.db.$client
      .prepare(
        `SELECT po.product_id AS product_id
           FROM product_opportunities po
           JOIN products p ON p.id = po.product_id
          WHERE po.opportunity_id = ?
            AND po.origin = 'promoted'
            AND p.status <> 'archived'
          ORDER BY po.created_at ASC, po.product_id ASC
          LIMIT 1`,
      )
      .get(opportunityId) as { product_id: string } | undefined;

    return row?.product_id;
  }

  private pendingMatchesFor(listings: readonly ListingRecord[]): ProductMatch[] {
    const seen = new Set<string>();
    const pending: ProductMatch[] = [];
    for (const listing of listings) {
      for (const match of this.matches.listForListing(listing.id, { pendingOnly: true })) {
        if (seen.has(match.id)) {
          continue;
        }
        seen.add(match.id);
        pending.push(match);
      }
    }
    return pending.sort((left, right) => compareText(left.id, right.id));
  }

  private evidenceIdsFor(productId: string): string[] {
    const listings = this.listings.listByProduct(productId);
    const ids = new Set<string>();

    for (const listing of listings) {
      for (const observation of this.observations.listByListing(listing.id)) {
        if (observation.evidenceId !== undefined) {
          ids.add(observation.evidenceId);
        }
      }
      for (const review of this.reviews.listByListing(listing.id)) {
        if (review.evidenceId !== undefined) {
          ids.add(review.evidenceId);
        }
      }
    }

    const links = this.socialLinks.listByListingIds(listings.map((listing) => listing.id));
    for (const link of links) {
      if (link.evidenceId !== undefined) {
        ids.add(link.evidenceId);
      }
    }

    return [...ids];
  }

  private keywordLinks(productId: string, warnings: string[]): ProductKeywordLink[] {
    const links: ProductKeywordLink[] = [];
    for (const link of this.links.listKeywords(productId)) {
      if (link.status === 'ignored') {
        continue;
      }
      const keyword = this.keywords.findById(link.keywordId);
      if (keyword === undefined) {
        warnings.push(`keyword ${link.keywordId} is missing; the link was skipped`);
        continue;
      }
      links.push({
        productId: link.productId,
        keywordId: link.keywordId,
        term: keyword.term,
        origin: link.origin,
        status: link.status,
        sourceKind: link.sourceKind,
        ...(link.confidence === undefined ? {} : { confidence: link.confidence }),
      });
    }
    return links;
  }

  private competitorLinks(productId: string, warnings: string[]): ProductCompetitorLink[] {
    const links: ProductCompetitorLink[] = [];
    for (const link of this.links.listCompetitors(productId)) {
      const listing = this.listings.findById(link.listingId);
      if (listing === undefined) {
        warnings.push(`competitor listing ${link.listingId} is missing; the link was skipped`);
        continue;
      }
      links.push({
        productId: link.productId,
        listingId: link.listingId,
        title: listing.title,
        platform: listing.platformId,
        url: listing.url,
        origin: link.origin,
        status: link.status,
        ...(link.confidence === undefined ? {} : { confidence: link.confidence }),
      });
    }
    return links;
  }

  private opportunityLinks(productId: string, warnings: string[]): ProductOpportunityLink[] {
    const links: ProductOpportunityLink[] = [];
    for (const link of this.links.listOpportunities(productId)) {
      const opportunity = this.opportunities.findById(link.opportunityId);
      if (opportunity === undefined) {
        warnings.push(`opportunity ${link.opportunityId} is missing; the link was skipped`);
        continue;
      }
      links.push({
        productId: link.productId,
        opportunityId: link.opportunityId,
        name: opportunity.name,
        ...(opportunity.score === undefined ? {} : { score: opportunity.score }),
        status: opportunity.status,
        origin: link.origin,
      });
    }
    return links;
  }

  /**
   * One product's list-row projection.
   *
   * Signal fields stay absent when unmeasured (no observation, no scored
   * opportunity, no profit scenario) and are never reported as zero.
   */
  private summarize(product: StoredProductRecord): ProductSummary {
    const listings = this.listings.listByProduct(product.id);

    const priceRanges = new Map<
      string,
      { currency: string; min: number; max: number; count: number }
    >();
    let reviewCount: number | undefined;
    let reviewsCovered = 0;

    for (const listing of listings) {
      if (listing.price !== undefined && listing.currency !== undefined) {
        const range = priceRanges.get(listing.currency);
        if (range === undefined) {
          priceRanges.set(listing.currency, {
            currency: listing.currency,
            min: listing.price,
            max: listing.price,
            count: 1,
          });
        } else {
          range.min = Math.min(range.min, listing.price);
          range.max = Math.max(range.max, listing.price);
          range.count += 1;
        }
      }

      const observation = this.observations.latestForListing(listing.id);
      if (observation?.reviewCount !== undefined) {
        reviewCount = (reviewCount ?? 0) + observation.reviewCount;
        reviewsCovered += 1;
      }
    }

    let opportunityScore: number | undefined;
    for (const link of this.links.listOpportunities(product.id)) {
      const score = this.opportunities.findById(link.opportunityId)?.score;
      if (score !== undefined && (opportunityScore === undefined || score > opportunityScore)) {
        opportunityScore = score;
      }
    }

    const profitMargin = this.latestProfitMargin(product.id);
    const firstSeenAt = listings
      .map((listing) => listing.firstSeenAt)
      .reduce<string | undefined>(
        (earliest, seen) => (earliest === undefined || seen < earliest ? seen : earliest),
        undefined,
      );
    const lastSeenAt = listings
      .map((listing) => listing.lastSeenAt)
      .reduce<string | undefined>(
        (latest, seen) => (latest === undefined || seen > latest ? seen : latest),
        undefined,
      );

    return {
      id: product.id,
      canonicalName: product.canonicalName,
      status: product.status,
      decision: product.decision,
      platforms: [...new Set(listings.map((listing) => listing.platformId))],
      listingCount: listings.length,
      priceRanges: [...priceRanges.values()].sort((left, right) =>
        compareText(left.currency, right.currency),
      ),
      ...(reviewCount === undefined ? {} : { reviewCount }),
      reviewCoverage: listings.length === 0 ? 0 : reviewsCovered / listings.length,
      ...(opportunityScore === undefined ? {} : { opportunityScore }),
      ...(profitMargin === undefined ? {} : { profitMargin }),
      ...(firstSeenAt === undefined ? {} : { firstSeenAt }),
      ...(lastSeenAt === undefined ? {} : { lastSeenAt }),
    };
  }

  private latestProfitMargin(productId: string): number | undefined {
    const row = this.db.$client
      .prepare(
        `SELECT result_json AS result_json
           FROM profit_scenarios
          WHERE product_id = ?
          ORDER BY created_at DESC, id DESC
          LIMIT 1`,
      )
      .get(productId) as { result_json: string } | undefined;
    if (row === undefined) {
      return undefined;
    }

    try {
      const parsed = JSON.parse(row.result_json) as { netMargin?: unknown };
      return typeof parsed.netMargin === 'number' ? parsed.netMargin : undefined;
    } catch {
      return undefined;
    }
  }
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

function toProductType(value: string): ProductType {
  return PRODUCT_TYPES.some((type) => type === value) ? (value as ProductType) : 'unknown';
}

function toProductRecord(product: StoredProductRecord): ProductRecord {
  return {
    id: product.id,
    canonicalName: product.canonicalName,
    ...(product.description === undefined ? {} : { description: product.description }),
    ...(product.categoryId === undefined ? {} : { categoryId: product.categoryId }),
    attributes: product.attributes,
    productType: toProductType(product.productType),
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
    status: product.status,
    decision: product.decision,
    ...(product.mergedIntoId === undefined ? {} : { mergedIntoId: product.mergedIntoId }),
    ...(product.notes === undefined ? {} : { notes: product.notes }),
  };
}

function toPlatformListing(listing: ListingRecord, seller?: ListingSellerSummary): PlatformListing {
  return {
    id: listing.id,
    ...(listing.productId === undefined ? {} : { productId: listing.productId }),
    platform: listing.platformId,
    externalId: listing.externalId,
    url: listing.url,
    title: listing.title,
    ...(listing.description === undefined ? {} : { description: listing.description }),
    ...(listing.price === undefined ? {} : { price: listing.price }),
    ...(listing.currency === undefined ? {} : { currency: listing.currency }),
    ...(listing.sellerId === undefined ? {} : { sellerId: listing.sellerId }),
    ...(seller === undefined ? {} : { seller }),
    ...(listing.category === undefined ? {} : { category: listing.category }),
    imageUrls: listing.imageUrls,
    attributes: listing.attributes,
    firstSeenAt: listing.firstSeenAt,
    lastSeenAt: listing.lastSeenAt,
  };
}

function toSummary(row: ProductListRowRecord): ProductSummary {
  return {
    id: row.id,
    canonicalName: row.canonicalName,
    status: row.status,
    decision: row.decision,
    platforms: row.platforms,
    listingCount: row.listingCount,
    priceRanges: row.priceRanges,
    keywords: row.keywords,
    ...(row.thumbnailUrl === undefined ? {} : { thumbnailUrl: row.thumbnailUrl }),
    ...(row.reviewCount === undefined ? {} : { reviewCount: row.reviewCount }),
    reviewCoverage: row.reviewCoverage,
    ...(row.averageRating === undefined ? {} : { averageRating: row.averageRating }),
    ratingCoverage: row.ratingCoverage,
    ...(row.opportunityScore === undefined ? {} : { opportunityScore: row.opportunityScore }),
    ...(row.profitMargin === undefined ? {} : { profitMargin: row.profitMargin }),
    ...(row.firstSeenAt === undefined ? {} : { firstSeenAt: row.firstSeenAt }),
    ...(row.lastSeenAt === undefined ? {} : { lastSeenAt: row.lastSeenAt }),
  };
}

/** Display projection of a persisted seller, absent fields staying absent. */
function toListingSellerSummary(seller: SellerRecord): ListingSellerSummary {
  return {
    id: seller.id,
    ...(seller.platform === undefined ? {} : { platform: seller.platform }),
    ...(seller.name === undefined ? {} : { name: seller.name }),
    ...(seller.shopUrl === undefined ? {} : { shopUrl: seller.shopUrl }),
    ...(seller.logoUrl === undefined ? {} : { logoUrl: seller.logoUrl }),
  };
}

import type { Market } from '@product-scout/contracts';
import {
  type KeywordRepository,
  type ListingRecord,
  type NicheRepository,
  type ObservationRepository,
  type OpportunityRepository,
  type ProductCompetitorLinkRecord,
  type ProductKeywordLinkRecord,
  type ProductLinkRepository,
  type ProductRecord,
  type ProductRepository,
  type ReviewRecord,
  type ReviewRepository,
  type ListingRepository,
  type SocialCommentRecord,
  type SocialCommentRepository,
  type SocialPostListingRepository,
  type SocialPostRecord,
  type SocialPostRepository,
} from '@product-scout/database';
import type {
  analyzeCompetition,
  analyzeCustomerSegmentsDetailed,
  extractReviewThemes,
  validateMarket,
} from '@product-scout/intelligence';
import { AppError } from '@product-scout/shared';

/**
 * Keyword reads needed to align a product's keyword cohort with a market.
 * The market lookup is optional so lightweight callers (and tests) can supply
 * only the observation reads; without it links are taken as already scoped.
 */
export type ProductAnalysisKeywordPort = Pick<KeywordRepository, 'listTrends'> & {
  listObservations: KeywordRepository['listObservations'];
  findById?: KeywordRepository['findById'];
};

/** Deterministic engines consumed by the ordered analysis tabs. */
export interface ProductAnalysisIntelligence {
  validateMarket: typeof validateMarket;
  analyzeCompetition: typeof analyzeCompetition;
  extractReviewThemes: typeof extractReviewThemes;
  analyzeCustomerSegmentsDetailed: typeof analyzeCustomerSegmentsDetailed;
}

/** Persistence and engine dependencies of {@link ProductAnalysisService}. */
export interface ProductAnalysisDeps {
  products: ProductRepository;
  links: ProductLinkRepository;
  listings: ListingRepository;
  reviews: ReviewRepository;
  keywords: ProductAnalysisKeywordPort;
  /** Newest listing observation per listing, for review counts and evidence. */
  observations?: ObservationRepository;
  socialPostListings?: SocialPostListingRepository;
  socialPosts?: SocialPostRepository;
  socialComments?: SocialCommentRepository;
  /** Linked opportunities and their niches; used by competition analysis. */
  opportunities?: OpportunityRepository;
  niches?: NicheRepository;
  intelligence: ProductAnalysisIntelligence;
}

/** Resolved inputs shared by demand, competition and customer analysis. */
export interface ProductAnalysisScope {
  product: ProductRecord;
  market: Market;
  period: { start: string; end: string };
  ownListings: ListingRecord[];
  keywords: {
    confirmed: ProductKeywordLinkRecord[];
    proposed: ProductKeywordLinkRecord[];
  };
  competitors: {
    confirmed: ProductCompetitorLinkRecord[];
    proposed: ProductCompetitorLinkRecord[];
  };
  ownReviews: ReviewRecord[];
  competitorReviews: ReviewRecord[];
  socialPosts: SocialPostRecord[];
  comments: SocialCommentRecord[];
  warnings: string[];
  evidenceIds: string[];
}

export interface ProductAnalysisScopeInput {
  productId: string;
  market: Market;
  period: { start: string; end: string };
}

/** Warning codes; the renderer maps them through its i18n catalog. */
export const PRODUCT_ANALYSIS_WARNINGS = {
  noOwnListings: 'product.noOwnListings',
  keywordsMissing: 'product.keywordsMissing',
  keywordNotTaggedToMarket: 'product.keywordNotTaggedToMarket',
  competitorsMissing: 'product.competitorsMissing',
  reviewsMissing: 'product.reviewsMissing',
} as const;

/**
 * Resolves the evidence-scoped inputs of product-level analysis.
 *
 * Only confirmed keyword and competitor links feed the engines; proposed links
 * stay visible in the scope but are never treated as facts. Own listings are
 * always excluded from the competitor set, and every returned evidence id comes
 * from a persisted row rather than being generated.
 */
export class ProductAnalysisService {
  private readonly deps: ProductAnalysisDeps;

  constructor(deps: ProductAnalysisDeps) {
    this.deps = deps;
  }

  async resolveScope(input: ProductAnalysisScopeInput): Promise<ProductAnalysisScope> {
    const product = this.deps.products.findById(input.productId);
    if (product === undefined) {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_NOT_FOUND: product ${input.productId} does not exist`,
        { context: { productId: input.productId } },
      );
    }

    const warnings: string[] = [];

    const ownListings = this.deps.listings.listByProduct(product.id);
    const ownListingIds = new Set(ownListings.map((listing) => listing.id));

    // A competitor must never be the product itself, even when a stale link
    // survived a split or a manual edit.
    const competitorLinks = this.deps.links
      .listCompetitors(product.id)
      .filter((link) => !ownListingIds.has(link.listingId));
    const confirmedCompetitors = competitorLinks.filter((link) => link.status === 'confirmed');
    const proposedCompetitors = competitorLinks.filter((link) => link.status === 'proposed');

    const {
      confirmed: confirmedKeywords,
      proposed: proposedKeywords,
      untagged,
    } = this.resolveKeywordLinks(product.id, input.market);
    if (untagged > 0) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.keywordNotTaggedToMarket);
    }

    const ownReviews = ownListings.flatMap((listing) =>
      this.deps.reviews.listByListing(listing.id),
    );
    const competitorReviews = confirmedCompetitors.flatMap((link) =>
      this.deps.reviews.listByListing(link.listingId),
    );

    const socialPostListings =
      ownListings.length === 0
        ? []
        : (this.deps.socialPostListings?.listByListingIds([...ownListingIds]) ?? []);
    const postIds = [...new Set(socialPostListings.map((link) => link.postId))];
    const socialPosts =
      postIds.length === 0 ? [] : (this.deps.socialPosts?.findByIds(postIds) ?? []);
    const comments =
      this.deps.socialComments === undefined
        ? []
        : socialPosts.flatMap((post) => this.deps.socialComments?.listByPost(post.id) ?? []);

    if (ownListings.length === 0) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.noOwnListings);
    }
    if (confirmedKeywords.length === 0) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.keywordsMissing);
    }
    if (confirmedCompetitors.length === 0) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.competitorsMissing);
    }
    if (ownReviews.length === 0) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.reviewsMissing);
    }

    const evidenceIds = uniqueEvidenceIds([
      ...this.collectListingObservationEvidence(ownListings),
      ...this.collectListingObservationEvidence(
        confirmedCompetitors
          .map((link) => this.deps.listings.findById(link.listingId))
          .filter((listing): listing is ListingRecord => listing !== undefined),
      ),
      ...ownReviews.map((review) => review.evidenceId),
      ...competitorReviews.map((review) => review.evidenceId),
      ...socialPostListings.map((link) => link.evidenceId),
      ...socialPosts.map((post) => post.evidenceId),
      ...comments.map((comment) => comment.evidenceId),
    ]);

    return {
      product,
      market: input.market,
      period: { start: input.period.start, end: input.period.end },
      ownListings,
      keywords: { confirmed: confirmedKeywords, proposed: proposedKeywords },
      competitors: { confirmed: confirmedCompetitors, proposed: proposedCompetitors },
      ownReviews,
      competitorReviews,
      socialPosts,
      comments,
      warnings,
      evidenceIds,
    };
  }

  /**
   * Splits links by review status and drops keywords that belong to another
   * market. An untagged keyword cannot be proven to match, so it is excluded
   * with a warning instead of being silently used.
   */
  private resolveKeywordLinks(
    productId: string,
    market: Market,
  ): {
    confirmed: ProductKeywordLinkRecord[];
    proposed: ProductKeywordLinkRecord[];
    untagged: number;
  } {
    const links = this.deps.links.listKeywords(productId);
    const findKeyword = this.deps.keywords.findById?.bind(this.deps.keywords);
    if (findKeyword === undefined) {
      return {
        confirmed: links.filter((link) => link.status === 'confirmed'),
        proposed: links.filter((link) => link.status === 'proposed'),
        untagged: 0,
      };
    }

    const confirmed: ProductKeywordLinkRecord[] = [];
    const proposed: ProductKeywordLinkRecord[] = [];
    let untagged = 0;
    for (const link of links) {
      const keyword = findKeyword(link.keywordId);
      if (keyword === undefined) {
        // Dangling link: the keyword row no longer exists, so it is no input.
        continue;
      }
      if (keyword.marketId === undefined || keyword.marketId.length === 0) {
        untagged += 1;
        continue;
      }
      if (keyword.marketId !== market.id) {
        continue;
      }
      if (link.status === 'confirmed') {
        confirmed.push(link);
      } else {
        proposed.push(link);
      }
    }
    return { confirmed, proposed, untagged };
  }

  /** Evidence carried by the newest observation of each supplied listing. */
  private collectListingObservationEvidence(listings: readonly ListingRecord[]): string[] {
    const observations = this.deps.observations;
    if (observations === undefined) {
      return [];
    }
    return listings.flatMap((listing) => {
      const evidenceId = observations.latestForListing(listing.id)?.evidenceId;
      return evidenceId === undefined ? [] : [evidenceId];
    });
  }
}

/** Keeps persisted evidence ids only: trims, drops empties and dedupes. */
function uniqueEvidenceIds(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const value of values) {
    const id = value?.trim();
    if (id === undefined || id.length === 0 || seen.has(id)) {
      continue;
    }
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

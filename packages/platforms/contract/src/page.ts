import type {
  AuthState,
  ListingDetail,
  NormalizedListing,
  NormalizedReview,
  SellerDetail,
} from '@product-scout/contracts';

export type PageType = 'search' | 'listing' | 'seller' | 'reviews' | 'unknown';

/** Stable anti-bot codes shared by the content runtime, probe and pacing. */
export type PageBlockCode = 'CAPTCHA' | 'FORBIDDEN' | 'RATE_LIMITED' | 'BLOCKED';

/** Low-level cause preserved for pacing/telemetry. */
export type PageBlockReason =
  | 'captcha'
  | 'challenge'
  | 'access_denied'
  | 'forbidden'
  | 'rate_limited';

export interface PageBlock {
  code: PageBlockCode;
  reason: PageBlockReason;
  message: string;
}

export interface PageContext {
  platform: string;
  url: string;
  pageType: PageType;
  detectedAt: string;
  /** Page-level login state; `unknown` until a platform detects it. */
  authState?: AuthState;
  /**
   * Set when the adapter recognized an anti-bot/access-denied page even though
   * no collectable page type exists. The registry keeps this detection so the
   * content runtime and probe can fail with the stable block code instead of
   * reporting an unsupported page.
   */
  blocked?: PageBlock;
}

export interface ExtractionResult<T> {
  data: T[];
  sourceUrl: string;
  extractedAt: string;
  completeness: number;
  warnings: string[];
  /** Opaque cursor for the next batch in the same document (e.g. scroll:2). */
  nextCursor?: string;
  /** URL of the next document when pagination requires navigation. */
  nextUrl?: string;
  /** True when the adapter knows no further data exists. */
  done?: boolean;
}

/** Pagination strategy declared by a platform adapter for search pages. */
export interface SearchPagination {
  mode: 'none' | 'next' | 'scroll';
  nextUrl?: string;
  scrollTarget?: Element | null;
  /** Optional cap on scroll batches for `scroll` mode. */
  maxSteps?: number;
}

export interface PlatformAdapter {
  platform: string;
  detectPage(url: string, document: Document): PageContext;
  /**
   * Optional platform-level block detector.
   *
   * Present means the adapter owns block classification: the generic
   * pre-flight detector is skipped, so product titles that merely resemble a
   * block message cannot block a collectable page. Absence keeps the shared
   * generic detector as the fallback.
   */
  detectBlock?(document: Document): PageBlock | undefined;
  extractSearchResults(document: Document): Promise<ExtractionResult<NormalizedListing>>;
  extractListingDetail(document: Document): Promise<ExtractionResult<ListingDetail>>;
  extractReviews?(document: Document): Promise<ExtractionResult<NormalizedReview>>;
  extractSellerDetail?(document: Document): Promise<ExtractionResult<SellerDetail>>;
  /** Optional pagination declaration; absence means `mode: 'none'`. */
  searchPagination?(document: Document): SearchPagination;
}

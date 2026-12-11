import type {
  AuthState,
  ListingDetail,
  NormalizedListing,
  NormalizedReview,
  SellerDetail,
} from '@product-scout/contracts';

export type PageType = 'search' | 'listing' | 'seller' | 'reviews' | 'unknown';

export interface PageContext {
  platform: string;
  url: string;
  pageType: PageType;
  detectedAt: string;
  /** Page-level login state; `unknown` until a platform detects it. */
  authState?: AuthState;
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
  extractSearchResults(document: Document): Promise<ExtractionResult<NormalizedListing>>;
  extractListingDetail(document: Document): Promise<ExtractionResult<ListingDetail>>;
  extractReviews?(document: Document): Promise<ExtractionResult<NormalizedReview>>;
  extractSellerDetail?(document: Document): Promise<ExtractionResult<SellerDetail>>;
  /** Optional pagination declaration; absence means `mode: 'none'`. */
  searchPagination?(document: Document): SearchPagination;
}

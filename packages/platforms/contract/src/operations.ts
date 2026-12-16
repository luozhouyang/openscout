import { z } from 'zod';

import type {
  KeywordObservation,
  ListingDetail,
  NormalizedListing,
  NormalizedReview,
  SellerDetail,
  SocialCaptureComment,
  SocialCaptureRecord,
  Supplier,
  SupplierQuote,
  TrendObservation,
} from '@product-scout/contracts';

export type KeywordTrend = Pick<
  KeywordObservation,
  'observedAt' | 'searchVolume' | 'trendIndex' | 'evidenceId'
> & {
  keyword: string;
  market?: string;
  sourceUrl?: string;
};

export interface Discussion {
  id: string;
  source: string;
  title: string;
  url: string;
  content?: string;
  author?: string;
  community?: string;
  score?: number;
  commentCount?: number;
  createdAt?: string;
  collectedAt: string;
  evidenceId?: string;
}

export interface OperationMap {
  'marketplace.search': {
    input: { query: string; market?: string; category?: string; limit?: number; cursor?: string };
    output: NormalizedListing[];
  };
  'marketplace.productDetail': {
    input: { externalId: string; url?: string };
    output: ListingDetail;
  };
  'marketplace.sellerDetail': {
    input: { externalId: string; url?: string };
    output: SellerDetail;
  };
  'marketplace.reviews': {
    input: { listingExternalId: string; limit?: number; cursor?: string };
    output: NormalizedReview[];
  };
  'social.normalizeResponse': {
    input: {
      responseUrl: string;
      status?: number;
      body: unknown;
      pageUrl: string;
      capturedAt: string;
    };
    output: { posts: SocialCaptureRecord[]; comments: SocialCaptureComment[] };
  };
  'social.extractDomSnapshot': {
    input: { pageUrl: string };
    output: unknown;
  };
  'social.searchDiscussions': {
    input: { query: string; communities?: string[]; limit?: number; cursor?: string };
    output: Discussion[];
  };
  'trend.search': {
    input: { keyword: string; market?: string; timeframe?: string };
    output: KeywordTrend[];
  };
  'trend.history': {
    input: { keyword: string; market?: string; from?: string; to?: string };
    output: TrendObservation[];
  };
  'sourcing.search': {
    input: { query: string; market?: string; limit?: number; cursor?: string };
    output: Supplier[];
  };
  'sourcing.quotes': {
    input: {
      supplierExternalId: string;
      productExternalId?: string;
      quantity?: number;
      currency?: string;
    };
    output: SupplierQuote[];
  };
}

export type PlatformOperation = keyof OperationMap;
export type OperationInput<Op extends PlatformOperation> = OperationMap[Op]['input'];
export type OperationOutput<Op extends PlatformOperation> = OperationMap[Op]['output'];

export const PLATFORM_OPERATIONS = [
  'marketplace.search',
  'marketplace.productDetail',
  'marketplace.sellerDetail',
  'marketplace.reviews',
  'social.normalizeResponse',
  'social.extractDomSnapshot',
  'social.searchDiscussions',
  'trend.search',
  'trend.history',
  'sourcing.search',
  'sourcing.quotes',
] as const satisfies readonly PlatformOperation[];

export const PlatformOperationSchema = z.enum(PLATFORM_OPERATIONS);

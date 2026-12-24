import { z } from 'zod';

import {
  IdSchema,
  IsoDateSchema,
  NonNegativeIntSchema,
  NonNegativeNumberSchema,
  UrlSchema,
} from '../schemas/primitives.ts';

export const TrendSourceTypeSchema = z.enum(['third_party', 'user_provided']);
export type TrendSourceType = z.infer<typeof TrendSourceTypeSchema>;

export const TrendImportSourceSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  type: TrendSourceTypeSchema,
  url: UrlSchema.optional(),
  methodology: z.string().trim().min(1).max(500).optional(),
});
export type TrendImportSource = z.infer<typeof TrendImportSourceSchema>;

export const TrendImportKeywordPointSchema = z
  .object({
    observedAt: IsoDateSchema,
    searchVolume: NonNegativeIntSchema.optional(),
    trendIndex: NonNegativeNumberSchema.optional(),
  })
  .refine((point) => point.searchVolume !== undefined || point.trendIndex !== undefined, {
    message: 'searchVolume or trendIndex is required',
  });

export const TrendImportPeriodPointSchema = z
  .object({
    periodStart: IsoDateSchema,
    periodEnd: IsoDateSchema,
    value: NonNegativeNumberSchema,
  })
  .refine((point) => Date.parse(point.periodStart) <= Date.parse(point.periodEnd), {
    message: 'periodStart must not be after periodEnd',
  });

export const TrendImportSeriesSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('keyword'),
    keyword: z.string().trim().min(1).max(200),
    marketId: z.string().trim().min(1).max(16).optional(),
    points: z.array(TrendImportKeywordPointSchema).min(1),
  }),
  z.object({
    kind: z.literal('period'),
    keyword: z.string().trim().min(1).max(200),
    marketId: z.string().trim().min(1).max(16).optional(),
    points: z.array(TrendImportPeriodPointSchema).min(1),
  }),
]);
export type TrendImportSeries = z.infer<typeof TrendImportSeriesSchema>;

export const TrendImportDocumentSchema = z.object({
  version: z.literal(1),
  series: z.array(TrendImportSeriesSchema).min(1).max(500),
});
export type TrendImportDocument = z.infer<typeof TrendImportDocumentSchema>;

export const TrendImportRequestSchema = z.object({
  format: z.enum(['json', 'csv']),
  content: z
    .string()
    .min(1)
    .max(5 * 1024 * 1024),
  source: TrendImportSourceSchema,
});
export type TrendImportRequest = z.infer<typeof TrendImportRequestSchema>;

export const TrendWriteCountsSchema = z.object({
  inserted: NonNegativeIntSchema,
  updated: NonNegativeIntSchema,
  unchanged: NonNegativeIntSchema,
  skipped: NonNegativeIntSchema,
});
export type TrendWriteCounts = z.infer<typeof TrendWriteCountsSchema>;

export const TrendImportErrorSchema = z.object({
  row: z.number().int().positive().optional(),
  seriesIndex: z.number().int().nonnegative().optional(),
  field: z.string().optional(),
  message: z.string(),
});
export type TrendImportError = z.infer<typeof TrendImportErrorSchema>;

export const TrendImportResultSchema = z.object({
  status: z.enum(['ok', 'partial', 'failed']),
  sourceId: z.string(),
  seriesProcessed: NonNegativeIntSchema,
  keywordsCreated: NonNegativeIntSchema,
  keywordObservations: TrendWriteCountsSchema,
  trendObservations: TrendWriteCountsSchema,
  errors: z.array(TrendImportErrorSchema),
  warnings: z.array(z.string()),
});
export type TrendImportResult = z.infer<typeof TrendImportResultSchema>;

export const TrendSourceDescriptorSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  kind: z.enum(['import', 'browser_capture', 'connector']),
  subjectKinds: z.array(z.enum(['keyword', 'listing'])).min(1),
  capabilities: z.object({ search: z.boolean(), history: z.boolean(), refresh: z.boolean() }),
  authRequired: z.boolean(),
  units: z.array(z.string()),
  status: z.enum(['available', 'needs_config', 'unavailable', 'waiting_for_browser']),
});
export type TrendSourceDescriptor = z.infer<typeof TrendSourceDescriptorSchema>;

export const TrendDirectionSchema = z.enum(['rising', 'stable', 'declining', 'unknown', 'mixed']);
export type TrendDirection = z.infer<typeof TrendDirectionSchema>;

export const TrendConsensusSignalSchema = z.object({
  sourceId: z.string(),
  sourceType: TrendSourceTypeSchema.optional(),
  unit: z.enum(['searchVolume', 'trendIndex']),
  direction: z.enum(['rising', 'stable', 'declining', 'unknown']),
  pointCount: NonNegativeIntSchema,
  latestAt: IsoDateSchema,
  evidenceIds: z.array(IdSchema),
});
export type TrendConsensusSignal = z.infer<typeof TrendConsensusSignalSchema>;

export const TrendConsensusSchema = z.object({
  keywordId: IdSchema,
  keyword: z.string(),
  direction: TrendDirectionSchema,
  agreement: z.enum(['unanimous', 'majority', 'mixed', 'insufficient_data']),
  sourceCount: NonNegativeIntSchema,
  signals: z.array(TrendConsensusSignalSchema),
  warnings: z.array(z.string()),
  evidenceIds: z.array(IdSchema),
});
export type TrendConsensus = z.infer<typeof TrendConsensusSchema>;

export const TrendSourceSummarySchema = z.object({
  sourceId: z.string(),
  sourceType: TrendSourceTypeSchema.optional(),
  units: z.array(z.enum(['searchVolume', 'trendIndex'])),
  keywordCount: NonNegativeIntSchema,
  pointCount: NonNegativeIntSchema,
  earliestAt: IsoDateSchema.optional(),
  latestAt: IsoDateSchema.optional(),
});

export const TrendMarketViewInputSchema = z.object({
  marketId: IdSchema,
  keywordIds: z.array(IdSchema).optional(),
  from: IsoDateSchema.optional(),
  to: IsoDateSchema.optional(),
  limit: z.number().int().positive().max(2000).optional(),
});

export const TrendMarketViewSchema = z.object({
  status: z.enum(['ok', 'insufficient_data']),
  marketId: IdSchema,
  series: z.array(
    z.object({
      keywordId: IdSchema,
      keyword: z.string(),
      sourceId: z.string(),
      sourceType: TrendSourceTypeSchema.optional(),
      unit: z.enum(['searchVolume', 'trendIndex']),
      points: z.array(
        z.object({
          at: IsoDateSchema,
          endAt: IsoDateSchema.optional(),
          value: NonNegativeNumberSchema,
          evidenceId: IdSchema.optional(),
        }),
      ),
    }),
  ),
  sources: z.array(TrendSourceSummarySchema),
  consensus: z.array(TrendConsensusSchema),
  coverage: z.object({
    keywordCount: NonNegativeIntSchema,
    seriesCount: NonNegativeIntSchema,
    pointCount: NonNegativeIntSchema,
    earliestAt: IsoDateSchema.optional(),
    latestAt: IsoDateSchema.optional(),
  }),
  warnings: z.array(z.string()),
});
export type TrendMarketView = z.infer<typeof TrendMarketViewSchema>;

export const TrendListingViewInputSchema = z
  .object({
    listingId: IdSchema.optional(),
    productId: IdSchema.optional(),
    from: IsoDateSchema.optional(),
    to: IsoDateSchema.optional(),
  })
  .refine((value) => (value.listingId === undefined) !== (value.productId === undefined), {
    message: 'exactly one of listingId or productId is required',
  });

export const ListingTrendSeriesSchema = z.object({
  metric: z.enum(['price', 'rating', 'reviewCount', 'rank']),
  sourceId: z.string(),
  rankKind: z.string().optional(),
  unit: z.string(),
  points: z.array(
    z.object({
      at: IsoDateSchema,
      value: NonNegativeNumberSchema,
      currency: z.string().optional(),
      evidenceId: IdSchema.optional(),
    }),
  ),
});

export const ListingTrendViewSchema = z.object({
  status: z.enum(['ok', 'insufficient_data']),
  listing: z.object({
    id: IdSchema,
    platformId: z.string(),
    externalId: z.string(),
    title: z.string().optional(),
  }),
  series: z.array(ListingTrendSeriesSchema),
  coverage: z.object({
    observationCount: NonNegativeIntSchema,
    earliestAt: IsoDateSchema.optional(),
    latestAt: IsoDateSchema.optional(),
  }),
  warnings: z.array(z.string()),
});

export const TrendListingViewResultSchema = z.object({
  status: z.enum(['ok', 'insufficient_data']),
  listings: z.array(ListingTrendViewSchema),
  warnings: z.array(z.string()),
});
export type TrendListingViewInput = z.infer<typeof TrendListingViewInputSchema>;
export type TrendListingViewResult = z.infer<typeof TrendListingViewResultSchema>;

import { IsoDateSchema } from '@product-scout/contracts';
import { z } from 'zod';

import { PlatformIdSchema } from './platform-id.ts';
import { PlatformOperationSchema } from './operations.ts';

export const PlatformProvenanceSchema = z.object({
  sourceUrl: z.string().optional(),
  capturedAt: IsoDateSchema,
  extractorVersion: z.string().min(1),
  accessMethod: z
    .enum(['official-api', 'authorized-provider', 'user-assisted', 'public-web'])
    .optional(),
});

export type PlatformProvenance = z.infer<typeof PlatformProvenanceSchema>;

export const PlatformErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string(),
  retryable: z.boolean(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type PlatformError = z.infer<typeof PlatformErrorSchema>;

export const PlatformPaginationSchema = z.object({
  nextCursor: z.string().optional(),
  nextUrl: z.string().optional(),
  done: z.boolean().optional(),
});

export type PlatformPagination = z.infer<typeof PlatformPaginationSchema>;

export const PlatformStatusSchema = z.enum([
  'success',
  'partial',
  'unsupported',
  'unavailable',
  'auth_required',
  'blocked',
  'rate_limited',
  'failed',
]);

export type PlatformStatus = z.infer<typeof PlatformStatusSchema>;

export const PlatformRequestOptionsSchema = z.object({
  limit: z.number().int().positive().optional(),
  cursor: z.string().optional(),
  maxPages: z.number().int().positive().optional(),
  market: z.string().optional(),
  currency: z.string().optional(),
  expectedAuthState: z.string().optional(),
});

export type PlatformRequestOptions = z.infer<typeof PlatformRequestOptionsSchema>;

export const PlatformRequestSchema = z.object({
  contractVersion: z.number().int().positive(),
  platform: PlatformIdSchema,
  operation: PlatformOperationSchema,
  transport: z.enum(['auto', 'http', 'page']).optional(),
  input: z.unknown(),
  options: PlatformRequestOptionsSchema.optional(),
});

export const PlatformIssueSchema = z.object({
  code: z.string(),
  message: z.string(),
});

export interface PlatformRequest<Op extends keyof import('./operations.ts').OperationMap> {
  contractVersion: number;
  platform: import('./platform-id.ts').PlatformId;
  operation: Op;
  transport?: 'auto' | 'http' | 'page';
  input: import('./operations.ts').OperationMap[Op]['input'];
  options?: PlatformRequestOptions;
}

export interface PlatformResult<Op extends keyof import('./operations.ts').OperationMap> {
  contractVersion: number;
  platform: import('./platform-id.ts').PlatformId;
  operation: Op;
  transport: 'http' | 'page';
  status: PlatformStatus;
  data?: import('./operations.ts').OperationMap[Op]['output'] | undefined;
  provenance: PlatformProvenance;
  warnings: string[];
  completeness?: number | undefined;
  issues: Array<{ code: string; message: string }>;
  error?: PlatformError | undefined;
  pagination?: PlatformPagination | undefined;
}

export const PlatformResultSchema = z.object({
  contractVersion: z.number().int().positive(),
  platform: PlatformIdSchema,
  operation: PlatformOperationSchema,
  transport: z.enum(['http', 'page']),
  status: PlatformStatusSchema,
  data: z.unknown().optional(),
  provenance: PlatformProvenanceSchema,
  warnings: z.array(z.string()),
  completeness: z.number().min(0).max(1).optional(),
  issues: z.array(PlatformIssueSchema).default([]),
  error: PlatformErrorSchema.optional(),
  pagination: PlatformPaginationSchema.optional(),
});

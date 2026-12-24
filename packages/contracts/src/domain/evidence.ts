import { z } from 'zod';

import {
  ConfidenceSchema,
  IdSchema,
  IsoDateSchema,
  JsonObjectSchema,
  UrlSchema,
} from '../schemas/primitives.ts';

export const EvidenceSourceTypeSchema = z.enum([
  'official',
  'marketplace',
  'third_party',
  'user_provided',
  'estimated',
  'inferred',
]);

export type EvidenceSourceType = z.infer<typeof EvidenceSourceTypeSchema>;

export const EvidenceSchema = z.object({
  id: IdSchema,
  sourceType: EvidenceSourceTypeSchema,
  sourceId: IdSchema.optional(),
  sourceUrl: UrlSchema.optional(),
  observedAt: IsoDateSchema.optional(),
  collectedAt: IsoDateSchema,
  fieldPath: z.string().optional(),
  rawValue: z.string().optional(),
  normalizedValue: z.string().optional(),
  methodology: z.string().optional(),
  confidence: ConfidenceSchema.optional(),
  metadata: JsonObjectSchema,
  // Optional collection provenance persisted alongside the evidence row.
  platform: IdSchema.optional(),
  executionId: IdSchema.optional(),
  batchId: IdSchema.optional(),
  rawRecordId: IdSchema.optional(),
  collectorVersion: z.string().min(1).optional(),
  schemaVersion: z.string().min(1).optional(),
  evidenceKey: z.string().min(1).optional(),
  createdAt: IsoDateSchema.optional(),
});

export type Evidence = z.infer<typeof EvidenceSchema>;

export const EvidenceReferenceSchema = z.object({
  evidenceId: IdSchema,
  fieldPath: z.string().optional(),
  confidence: ConfidenceSchema.optional(),
});

export type EvidenceReference = z.infer<typeof EvidenceReferenceSchema>;

/** Image metadata persisted in SQLite while bytes live on disk. */
export const StoredImageSchema = z.object({
  id: IdSchema,
  sourceUrl: UrlSchema,
  localPath: z.string().optional(),
  contentHash: z.string().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  mimeType: z.string().optional(),
  downloadedAt: IsoDateSchema.optional(),
});

export type StoredImage = z.infer<typeof StoredImageSchema>;

import { z } from 'zod';

export const IntegrationPricingModelSchema = z.enum(['free', 'freemium', 'paid']);
export type IntegrationPricingModel = z.infer<typeof IntegrationPricingModelSchema>;

export const IntegrationPricingSchema = z.object({
  model: IntegrationPricingModelSchema,
  label: z.string(),
  detail: z.string(),
});
export type IntegrationPricing = z.infer<typeof IntegrationPricingSchema>;

export const IntegrationAuthFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  placeholder: z.string(),
  hint: z.string(),
  required: z.boolean(),
  secret: z.boolean(),
});
export type IntegrationAuthField = z.infer<typeof IntegrationAuthFieldSchema>;

export const IntegrationAuthSchema = z.object({
  type: z.enum(['api_key', 'credentials']),
  fields: z.array(IntegrationAuthFieldSchema),
});
export type IntegrationAuth = z.infer<typeof IntegrationAuthSchema>;

export const IntegrationCapabilitySchema = z.object({
  id: z.string(),
  name: z.string(),
  categoryId: z.string(),
});
export type IntegrationCapability = z.infer<typeof IntegrationCapabilitySchema>;

export const IntegrationProviderSchema = z.object({
  id: z.string(),
  name: z.string(),
  vendor: z.string(),
  description: z.string(),
  icon: z.string(),
  websiteUrl: z.string(),
  docsUrl: z.string(),
  categories: z.array(z.string()),
  capabilities: z.array(IntegrationCapabilitySchema),
  pricing: IntegrationPricingSchema,
  auth: IntegrationAuthSchema,
  status: z.string(),
  catalogVersion: z.number().int(),
});
export type IntegrationProvider = z.infer<typeof IntegrationProviderSchema>;

export const IntegrationCatalogSchema = z.object({
  providers: z.array(IntegrationProviderSchema),
  categories: z.array(z.string()),
  connectedCounts: z.record(z.string(), z.number().int().nonnegative()),
});
export type IntegrationCatalog = z.infer<typeof IntegrationCatalogSchema>;

export const IntegrationConnectionSchema = z.object({
  id: z.string(),
  providerId: z.string(),
  label: z.string(),
  enabled: z.boolean(),
  cacheEnabled: z.boolean(),
  config: z.record(z.string(), z.unknown()),
  hasApiKey: z.boolean(),
  lastTestedAt: z.string().nullish(),
  lastTestOk: z.boolean().nullish(),
  lastLatencyMs: z.number().int().nullish(),
  lastError: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type IntegrationConnection = z.infer<typeof IntegrationConnectionSchema>;

export const IntegrationSaveConnectionInputSchema = z.object({
  id: z.string().optional(),
  providerId: z.string(),
  label: z.string(),
  apiKey: z.string().optional(),
  credentials: z.record(z.string(), z.string()).optional(),
});
export type IntegrationSaveConnectionInput = z.infer<typeof IntegrationSaveConnectionInputSchema>;

export const IntegrationTestConnectionInputSchema = z.object({
  connectionId: z.string().optional(),
  providerId: z.string().optional(),
  apiKey: z.string().optional(),
  credentials: z.record(z.string(), z.string()).optional(),
});
export type IntegrationTestConnectionInput = z.infer<typeof IntegrationTestConnectionInputSchema>;

export const IntegrationTestConnectionResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int().optional(),
  error: z.string().optional(),
});
export type IntegrationTestConnectionResult = z.infer<typeof IntegrationTestConnectionResultSchema>;

export const IntegrationToggleInputSchema = z.object({
  id: z.string(),
  enabled: z.boolean(),
});
export type IntegrationToggleInput = z.infer<typeof IntegrationToggleInputSchema>;

export const IntegrationCacheStatsInputSchema = z.object({
  connectionId: z.string().optional(),
  providerId: z.string().optional(),
});
export type IntegrationCacheStatsInput = z.infer<typeof IntegrationCacheStatsInputSchema>;

export const IntegrationCacheStatsSchema = z.object({
  entries: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  hits: z.number().int().nonnegative(),
  savedUsd: z.number().nonnegative(),
  lastHitAt: z.string().nullish(),
});
export type IntegrationCacheStats = z.infer<typeof IntegrationCacheStatsSchema>;

export const IntegrationCacheClearInputSchema = z.object({
  connectionId: z.string().optional(),
  providerId: z.string().optional(),
});
export type IntegrationCacheClearInput = z.infer<typeof IntegrationCacheClearInputSchema>;

export const IntegrationClearCacheOutputSchema = z.object({
  deleted: z.number().int().nonnegative(),
});
export type IntegrationClearCacheOutput = z.infer<typeof IntegrationClearCacheOutputSchema>;

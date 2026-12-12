import { readFile, stat } from 'node:fs/promises';

import {
  SocialContentKindSchema,
  SocialPlatformSchema,
  SocialSignalPlatformSchema,
  SocialSignalSubjectTypeSchema,
  SocialSignalTypeSchema,
  SocialTrendGranularitySchema,
  SocialTrendKindSchema,
} from '@product-scout/contracts';
import type { SocialIngestResult } from '@product-scout/core';
import { AppError } from '@product-scout/shared';
import { z } from 'zod';

import type {
  McpServices,
  SocialMetricRecord,
  SocialPostRecord,
  SocialSignalRecord,
  SocialTrendQuery,
  SocialTrendRecord,
} from '../services.ts';
import { defineTool, type McpToolDefinition } from '../tool-registry.ts';
import {
  clampLimit,
  recordArtifact,
  resultSchema,
  type ToolStatus,
  uniqueStrings,
  unsupported,
} from './helpers.ts';

/** Hard cap on the export accepted by one import call, before it is read. */
const MAX_IMPORT_BYTES = 50 * 1024 * 1024;

/** Bound on the post ids echoed by an import result. */
const MAX_RESULT_POST_IDS = 100;

const engagementSchema = z.object({
  viewCount: z.number().int().nonnegative().optional(),
  likeCount: z.number().int().nonnegative().optional(),
  commentCount: z.number().int().nonnegative().optional(),
  shareCount: z.number().int().nonnegative().optional(),
  saveCount: z.number().int().nonnegative().optional(),
  repostCount: z.number().int().nonnegative().optional(),
  quoteCount: z.number().int().nonnegative().optional(),
  score: z.number().int().optional(),
  upvoteRatio: z.number().min(0).max(1).optional(),
});

type EngagementOutput = z.infer<typeof engagementSchema>;

const socialPostItemSchema = z.object({
  id: z.string().min(1),
  platform: SocialPlatformSchema,
  externalId: z.string().min(1),
  kind: SocialContentKindSchema,
  url: z.string().min(1),
  title: z.string().optional(),
  text: z.string().optional(),
  publishedAt: z.string().min(1).optional(),
  lastSeenAt: z.string().min(1),
  authorHandle: z.string().optional(),
  engagement: engagementSchema.optional(),
  evidenceIds: z.array(z.string().min(1)),
});

const socialSignalItemSchema = z.object({
  id: z.string().min(1),
  platform: SocialSignalPlatformSchema,
  signalType: SocialSignalTypeSchema,
  score: z.number().optional(),
  confidence: z.number(),
  sampleSize: z.number().int().nonnegative(),
  window: z.object({ from: z.string().min(1), to: z.string().min(1) }),
  methodology: z.string().min(1),
  version: z.string().min(1),
  computedAt: z.string().min(1),
  evidenceIds: z.array(z.string().min(1)),
});

const socialTrendPointSchema = z.object({
  id: z.string().min(1),
  platform: z.union([SocialPlatformSchema, z.literal('*')]),
  provider: z.string().min(1),
  term: z.string().min(1),
  termKind: SocialTrendKindSchema,
  region: z.string().min(1),
  granularity: SocialTrendGranularitySchema,
  observedAt: z.string().min(1),
  rank: z.number().int().positive().optional(),
  value: z.number().nonnegative().optional(),
  changePct: z.number().optional(),
  sourceRunId: z.string().min(1).optional(),
  evidenceIds: z.array(z.string().min(1)),
});

const importErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string(),
  line: z.number().int().positive().optional(),
  platform: z.string().optional(),
  externalId: z.string().optional(),
});

const importResultShape = {
  runId: z.string().min(1).optional(),
  ingestStatus: z.enum(['completed', 'partial', 'failed']).optional(),
  recordCount: z.number().int().nonnegative(),
  importedCount: z.number().int().nonnegative(),
  updatedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  errors: z.array(importErrorSchema),
  postIds: z.array(z.string().min(1)),
  postIdsTotal: z.number().int().nonnegative(),
  signalCount: z.number().int().nonnegative(),
} as const;

function toEngagement(metric: SocialMetricRecord | undefined): EngagementOutput | undefined {
  if (metric === undefined) {
    return undefined;
  }
  const engagement: EngagementOutput = {
    ...(metric.viewCount === undefined ? {} : { viewCount: metric.viewCount }),
    ...(metric.likeCount === undefined ? {} : { likeCount: metric.likeCount }),
    ...(metric.commentCount === undefined ? {} : { commentCount: metric.commentCount }),
    ...(metric.shareCount === undefined ? {} : { shareCount: metric.shareCount }),
    ...(metric.saveCount === undefined ? {} : { saveCount: metric.saveCount }),
    ...(metric.repostCount === undefined ? {} : { repostCount: metric.repostCount }),
    ...(metric.quoteCount === undefined ? {} : { quoteCount: metric.quoteCount }),
    ...(metric.score === undefined ? {} : { score: metric.score }),
    ...(metric.upvoteRatio === undefined ? {} : { upvoteRatio: metric.upvoteRatio }),
  };
  return Object.keys(engagement).length === 0 ? undefined : engagement;
}

function postSortKey(post: SocialPostRecord): string {
  return post.publishedAt ?? post.lastSeenAt;
}

/** Newest published first, then platform/external id for a stable order. */
function comparePosts(a: SocialPostRecord, b: SocialPostRecord): number {
  const aKey = postSortKey(a);
  const bKey = postSortKey(b);
  if (aKey !== bKey) {
    return aKey < bKey ? 1 : -1;
  }
  if (a.platform !== b.platform) {
    return a.platform < b.platform ? -1 : 1;
  }
  if (a.externalId !== b.externalId) {
    return a.externalId < b.externalId ? -1 : 1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function toSignalItem(record: SocialSignalRecord) {
  return {
    id: record.id,
    platform: record.platform,
    signalType: record.signalType,
    ...(record.score === undefined ? {} : { score: record.score }),
    confidence: record.confidence,
    sampleSize: record.sampleSize,
    window: { from: record.windowFrom, to: record.windowTo },
    methodology: record.methodology,
    version: record.version,
    computedAt: record.computedAt,
    evidenceIds: [...record.evidenceIds],
  };
}

function toTrendPoint(record: SocialTrendRecord) {
  return {
    id: record.id,
    platform: record.platform,
    provider: record.provider,
    term: record.term,
    termKind: record.termKind,
    region: record.region,
    granularity: record.granularity,
    observedAt: record.observedAt,
    ...(record.rank === undefined ? {} : { rank: record.rank }),
    ...(record.value === undefined ? {} : { value: record.value }),
    ...(record.changePct === undefined ? {} : { changePct: record.changePct }),
    ...(record.sourceRunId === undefined ? {} : { sourceRunId: record.sourceRunId }),
    evidenceIds: uniqueStrings([record.evidenceId]),
  };
}

function missingSocialOutput() {
  return [
    'social repositories are not available in this deployment',
    'no social posts, metrics, signals or trends were read or synthesized',
  ];
}

function unsupportedImport(warnings: string[]) {
  return {
    ...unsupported(warnings),
    recordCount: 0,
    importedCount: 0,
    updatedCount: 0,
    skippedCount: 0,
    errorCount: 0,
    errors: [],
    postIds: [],
    postIdsTotal: 0,
    signalCount: 0,
  };
}

function importToolStatus(result: SocialIngestResult): ToolStatus {
  if (result.status === 'completed' || result.status === 'partial') {
    return 'ok';
  }
  const successes = result.importedCount + result.updatedCount + result.skippedCount;
  return successes > 0 ? 'ok' : 'not_found';
}

function describeFilters(input: {
  query?: string | undefined;
  platform?: string | undefined;
  kind?: string | undefined;
}): string {
  const parts = [
    ...(input.query === undefined ? [] : [`query "${input.query}"`]),
    ...(input.platform === undefined ? [] : [`platform "${input.platform}"`]),
    ...(input.kind === undefined ? [] : [`kind "${input.kind}"`]),
  ];
  return parts.length === 0 ? 'the requested filters' : parts.join(', ');
}

export function socialTools(services: McpServices): McpToolDefinition[] {
  return [
    defineTool({
      name: 'search_social_posts',
      description:
        'Search captured social posts by full-text query and/or platform, optionally filtered by content kind. Returns post summaries, the latest platform-native engagement snapshot and every evidence id behind them.',
      mutates: false,
      input: z
        .object({
          query: z.string().min(1).optional(),
          platform: SocialPlatformSchema.optional(),
          kind: SocialContentKindSchema.optional(),
          limit: z.number().int().min(1).max(100).optional(),
          researchId: z.string().min(1).optional(),
        })
        .refine((input) => input.query !== undefined || input.platform !== undefined, {
          message: 'provide query or platform',
        }),
      output: resultSchema({
        items: z.array(socialPostItemSchema),
        total: z.number().int().nonnegative(),
      }),
      handler: async (input) => {
        const social = services.social;
        const scope = {
          ...(input.query === undefined ? {} : { query: input.query }),
          ...(input.platform === undefined ? {} : { platform: input.platform }),
          ...(input.kind === undefined ? {} : { kind: input.kind }),
        };
        if (social === undefined) {
          const output = { ...unsupported(missingSocialOutput()), items: [], total: 0 };
          await recordArtifact(
            services,
            input.researchId,
            'search_social_posts',
            'discovery',
            scope,
            output,
          );
          return output;
        }

        const limit = clampLimit(input.limit, 20, 100);
        const warnings: string[] = [];
        let posts: SocialPostRecord[];
        if (input.query !== undefined) {
          posts = social.posts.search(input.query, limit);
          if (input.platform !== undefined) {
            posts = posts.filter((post) => post.platform === input.platform);
          }
        } else if (input.platform !== undefined) {
          posts = social.posts.listByPlatform(input.platform, limit);
        } else {
          // The input refinement rejects this, but keep the handler total.
          throw new AppError('INVALID_INPUT', 'provide query or platform');
        }
        if (input.kind !== undefined) {
          posts = posts.filter((post) => post.kind === input.kind);
        }
        posts = [...posts].sort(comparePosts);

        const items = posts.map((post) => {
          const metrics = social.metrics.listForPost(post.id, 100);
          const engagement = toEngagement(metrics[0]);
          const evidenceIds = uniqueStrings([
            post.evidenceId,
            ...metrics.map((metric) => metric.evidenceId),
          ]);
          if (evidenceIds.length === 0) {
            warnings.push(`social post ${post.id} has no evidence`);
          }
          return {
            id: post.id,
            platform: post.platform,
            externalId: post.externalId,
            kind: post.kind,
            url: post.url,
            ...(post.title === undefined ? {} : { title: post.title }),
            ...(post.text === undefined ? {} : { text: post.text }),
            ...(post.publishedAt === undefined ? {} : { publishedAt: post.publishedAt }),
            lastSeenAt: post.lastSeenAt,
            ...(post.authorHandle === undefined ? {} : { authorHandle: post.authorHandle }),
            ...(engagement === undefined ? {} : { engagement }),
            evidenceIds,
          };
        });

        if (items.length === 0) {
          warnings.unshift(`no social posts matched ${describeFilters(input)}`);
        }

        const output = {
          status: items.length > 0 ? ('ok' as const) : ('not_found' as const),
          warnings,
          evidenceIds: uniqueStrings(items.flatMap((item) => item.evidenceIds)),
          items,
          total: items.length,
        };
        await recordArtifact(
          services,
          input.researchId,
          'search_social_posts',
          'discovery',
          scope,
          {
            ...output,
            // Keep the research artifact bounded: post bodies can be 20k chars.
            items: items.map((item) => ({
              id: item.id,
              platform: item.platform,
              url: item.url,
              title: item.title,
              evidenceIds: item.evidenceIds,
            })),
          },
        );
        return output;
      },
    }),

    defineTool({
      name: 'get_product_social_signals',
      description:
        'Load the latest computed social signal per (platform, signal type) for a listing, product, niche, keyword, opportunity or category. Signals are read from the database; missing scores stay absent.',
      mutates: false,
      input: z.object({
        subjectType: SocialSignalSubjectTypeSchema,
        subjectId: z.string().min(1),
        platform: SocialPlatformSchema.optional(),
        limit: z.number().int().min(1).max(50).optional(),
      }),
      output: resultSchema({
        signals: z.array(socialSignalItemSchema),
        count: z.number().int().nonnegative(),
      }),
      handler: (input) => {
        const social = services.social;
        if (social === undefined) {
          return { ...unsupported(missingSocialOutput()), signals: [], count: 0 };
        }

        const limit = clampLimit(input.limit, 20, 50);
        const records = social.signals.listLatestForSubject(
          input.subjectType,
          input.subjectId,
          input.platform === undefined ? {} : { platform: input.platform },
        );
        const signals = records.slice(0, limit).map(toSignalItem);
        const warnings: string[] = [];
        if (signals.length === 0) {
          warnings.push(`no social signals computed for ${input.subjectType} ${input.subjectId}`);
        }
        return {
          status: signals.length > 0 ? ('ok' as const) : ('not_found' as const),
          warnings,
          evidenceIds: uniqueStrings(signals.flatMap((signal) => signal.evidenceIds)),
          signals,
          count: signals.length,
        };
      },
    }),

    defineTool({
      name: 'get_social_trends',
      description:
        'Load persisted social trend points (hashtag, keyword, topic or sound) filtered by platform, provider, term, region and granularity. Returns the stored points and their evidence ids.',
      mutates: false,
      input: z.object({
        platform: SocialPlatformSchema.optional(),
        provider: z.string().min(1).optional(),
        term: z.string().min(1).optional(),
        region: z.string().min(1).optional(),
        granularity: SocialTrendGranularitySchema.optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      output: resultSchema({
        points: z.array(socialTrendPointSchema),
        count: z.number().int().nonnegative(),
      }),
      handler: (input) => {
        const social = services.social;
        if (social === undefined) {
          return { ...unsupported(missingSocialOutput()), points: [], count: 0 };
        }

        const query: SocialTrendQuery = {
          ...(input.platform === undefined ? {} : { platform: input.platform }),
          ...(input.provider === undefined ? {} : { provider: input.provider }),
          ...(input.term === undefined ? {} : { term: input.term }),
          ...(input.region === undefined ? {} : { region: input.region }),
          ...(input.granularity === undefined ? {} : { granularity: input.granularity }),
          limit: clampLimit(input.limit, 50, 200),
        };
        const points = social.trends.listLatest(query).map(toTrendPoint);
        const warnings: string[] = [];
        if (points.length === 0) {
          warnings.push(`no social trend points matched ${describeFilters(input)}`);
        }
        const withoutEvidence = points.filter((point) => point.evidenceIds.length === 0).length;
        if (withoutEvidence > 0) {
          warnings.push(`${withoutEvidence} social trend point(s) have no evidence`);
        }
        return {
          status: points.length > 0 ? ('ok' as const) : ('not_found' as const),
          warnings,
          evidenceIds: uniqueStrings(points.flatMap((point) => point.evidenceIds)),
          points,
          count: points.length,
        };
      },
    }),

    defineTool({
      name: 'import_social_export',
      description:
        'Import a user-assisted Zeeschuimer NDJSON export from a local file path or inline NDJSON. Never fetches the network. Writes posts, metric snapshots, evidence and optional signals; returns the ingest run counters and evidence ids. This mutates application state and must be explicitly confirmed.',
      mutates: true,
      timeoutMs: 120_000,
      input: z.object({
        filePath: z.string().min(1).optional(),
        ndjson: z.string().optional(),
        runId: z.string().min(1).optional(),
        query: z.string().min(1).optional(),
        subject: z
          .object({
            type: SocialSignalSubjectTypeSchema,
            id: z.string().min(1),
          })
          .optional(),
        window: z.object({ from: z.string().min(1), to: z.string().min(1) }).optional(),
        includeRaw: z.boolean().optional(),
      }),
      output: resultSchema(importResultShape),
      handler: async (input) => {
        const social = services.social;
        if (social === undefined) {
          return unsupportedImport(missingSocialOutput());
        }
        if ((input.filePath === undefined) === (input.ndjson === undefined)) {
          throw new AppError('INVALID_INPUT', 'provide exactly one of filePath or ndjson');
        }

        let ndjson: string;
        if (input.ndjson !== undefined) {
          if (Buffer.byteLength(input.ndjson, 'utf8') > MAX_IMPORT_BYTES) {
            return unsupportedImport([
              `social export exceeds the ${MAX_IMPORT_BYTES / (1024 * 1024)} MiB import limit`,
              'no file or NDJSON was read or imported',
            ]);
          }
          ndjson = input.ndjson;
        } else {
          const filePath = input.filePath as string;
          try {
            const info = await stat(filePath);
            if (!info.isFile()) {
              return unsupportedImport([`social export is not a regular file: ${filePath}`]);
            }
            if (info.size > MAX_IMPORT_BYTES) {
              return unsupportedImport([
                `social export exceeds the ${MAX_IMPORT_BYTES / (1024 * 1024)} MiB import limit`,
                'the file was not read or imported',
              ]);
            }
            ndjson = await readFile(filePath, 'utf8');
          } catch {
            return unsupportedImport([`could not read social export file: ${filePath}`]);
          }
          if (Buffer.byteLength(ndjson, 'utf8') > MAX_IMPORT_BYTES) {
            return unsupportedImport([
              `social export exceeds the ${MAX_IMPORT_BYTES / (1024 * 1024)} MiB import limit`,
              'the file was not imported',
            ]);
          }
        }

        const result = await social.ingest.importZeeschuimer({
          ndjson,
          ...(input.runId === undefined ? {} : { runId: input.runId }),
          ...(input.query === undefined ? {} : { query: input.query }),
          ...(input.subject === undefined ? {} : { subject: input.subject }),
          ...(input.window === undefined ? {} : { window: input.window }),
          ...(input.includeRaw === undefined ? {} : { includeRaw: input.includeRaw }),
        });

        const warnings = [...result.warnings];
        if (result.errorCount > 0) {
          warnings.push(`${result.errorCount} record line(s) reported errors`);
        }
        if (result.postIds.length > MAX_RESULT_POST_IDS) {
          warnings.push(`postIds truncated to ${MAX_RESULT_POST_IDS} of ${result.postIds.length}`);
        }
        if (result.status === 'failed' && warnings.length === 0) {
          warnings.push('social import failed');
        }

        return {
          status: importToolStatus(result),
          warnings,
          evidenceIds: uniqueStrings(result.signals.flatMap((signal) => signal.evidenceIds)),
          runId: result.runId,
          ingestStatus: result.status,
          recordCount: result.recordCount,
          importedCount: result.importedCount,
          updatedCount: result.updatedCount,
          skippedCount: result.skippedCount,
          errorCount: result.errorCount,
          errors: result.errors,
          postIds: result.postIds.slice(0, MAX_RESULT_POST_IDS),
          postIdsTotal: result.postIds.length,
          signalCount: result.signals.length,
        };
      },
    }),
  ];
}

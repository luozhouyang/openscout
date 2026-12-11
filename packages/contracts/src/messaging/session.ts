import { z } from 'zod';

import { AuthStateSchema } from '../domain/auth.ts';
import { IsoDateSchema } from '../schemas/primitives.ts';
import { CollectPlatformSchema, type CollectPlatform } from './collect.ts';
import { MarketplaceUrlSchema, QuickRecordSchema, parseMarketplaceListing } from './quick.ts';

/** Capability advertised on channel.ready / channel.paired for session capture. */
export const SESSION_CAPTURE_FEATURE = 'collect.session';
export const SESSION_COLLECT_ENVELOPE_TYPE = 'collect.session';
export const SESSION_COLLECT_ACK_ENVELOPE_TYPE = 'collect.session.ack';

/**
 * Extension-generated id for one user-assisted capture session.
 *
 * It doubles as the desktop research task id, so a replayed batch always
 * addresses the same task rows.
 */
export const SessionIdSchema = z
  .string()
  .regex(
    /^session:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
    'Expected session:<uuid>',
  );

/** True when the URL host belongs to the payload platform, e.g. temu.com. */
function hostMatchesPlatform(url: string, platform: CollectPlatform): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.$/u, '');
    switch (platform) {
      case 'etsy':
        return host === 'etsy.com' || host.endsWith('.etsy.com');
      case 'temu':
        return host === 'temu.com' || host.endsWith('.temu.com');
    }
  } catch {
    return false;
  }
}

export const SessionCollectPayloadSchema = z
  .object({
    sessionId: SessionIdSchema,
    platform: CollectPlatformSchema,
    query: z.string().max(500).optional(),
    pageUrl: MarketplaceUrlSchema,
    batchIndex: z.number().int().nonnegative(),
    records: z.array(QuickRecordSchema).max(100),
    extractedAt: IsoDateSchema,
    authState: AuthStateSchema.optional(),
    warnings: z.array(z.string().max(500)).max(50),
    completeness: z.number().min(0).max(1),
    done: z.boolean(),
  })
  .superRefine((value, ctx) => {
    if (value.records.length === 0 && !value.done) {
      ctx.addIssue({
        code: 'custom',
        path: ['records'],
        message: 'An empty session batch is only valid as a done marker',
      });
    }

    // A session owns exactly one platform. Per-record checks keep a mixed
    // batch from polluting another platform's listings.
    value.records.forEach((record, index) => {
      if (record.platform !== value.platform) {
        ctx.addIssue({
          code: 'custom',
          path: ['records', index, 'platform'],
          message: `record platform must match the batch platform (${value.platform})`,
        });
      }
      if (parseMarketplaceListing(record.url)?.platform !== value.platform) {
        ctx.addIssue({
          code: 'custom',
          path: ['records', index, 'url'],
          message: `record url must belong to ${value.platform}`,
        });
      }
      if (
        record.source !== undefined &&
        !hostMatchesPlatform(record.source.sourceUrl, value.platform)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['records', index, 'source', 'sourceUrl'],
          message: `record source url must belong to ${value.platform}`,
        });
      }
    });

    if (!hostMatchesPlatform(value.pageUrl, value.platform)) {
      ctx.addIssue({
        code: 'custom',
        path: ['pageUrl'],
        message: `pageUrl must belong to ${value.platform}`,
      });
    }
  });

export type SessionCollectPayload = z.infer<typeof SessionCollectPayloadSchema>;

export const SessionCollectAckPayloadSchema = z.object({
  sessionId: SessionIdSchema,
  batchIndex: z.number().int().nonnegative(),
  status: z.enum(['accepted', 'rejected']),
  retryable: z.boolean().default(false),
  errorCode: z.string().max(64).optional(),
  message: z.string().max(500).optional(),
});

export type SessionCollectAckPayload = z.infer<typeof SessionCollectAckPayloadSchema>;

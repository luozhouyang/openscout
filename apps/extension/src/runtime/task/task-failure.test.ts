import { CollectionFailureSchema } from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';
import { describe, expect, it } from 'vitest';

import { buildCollectionFailure } from './task-failure.ts';

describe('buildCollectionFailure', () => {
  it('classifies transient, rate-limited and needs-user codes', () => {
    const disconnected = buildCollectionFailure(
      new AppError('BROWSER_DISCONNECTED', 'tab closed', { retryable: true }),
      { stage: 'navigating', attempt: 2, pageIndex: 1, platform: 'etsy' },
    );
    expect(disconnected).toMatchObject({
      code: 'BROWSER_DISCONNECTED',
      kind: 'transient',
      retryable: true,
      stage: 'navigating',
      attempt: 2,
      pageIndex: 1,
      platform: 'etsy',
    });

    const rateLimited = buildCollectionFailure(
      new AppError('RATE_LIMITED', 'slow down', {
        retryable: true,
        context: { platform: 'etsy', retryAfterMs: 12_345 },
      }),
    );
    expect(rateLimited).toMatchObject({
      code: 'RATE_LIMITED',
      kind: 'rate_limited',
      retryable: true,
      retryAfterMs: 12_345,
      platform: 'etsy',
    });

    const captcha = buildCollectionFailure(
      new AppError('EXTRACTION_FAILED', 'blocked page', {
        retryable: true,
        context: { reason: 'captcha', platform: 'amazon' },
      }),
      { stage: 'extracting' },
    );
    expect(captcha).toMatchObject({
      code: 'CAPTCHA',
      kind: 'needs_user',
      retryable: false,
      platform: 'amazon',
    });
  });

  it('classifies ingestion, invalid input and permanent codes', () => {
    expect(
      buildCollectionFailure({ code: 'INGESTION_FAILED', message: 'chunk rejected' }),
    ).toMatchObject({ kind: 'ingestion', retryable: true });
    expect(buildCollectionFailure({ code: 'INVALID_INPUT', message: 'bad url' })).toMatchObject({
      kind: 'invalid_input',
      retryable: false,
    });
    expect(
      buildCollectionFailure({ code: 'PLATFORM_DISABLED', message: 'disabled' }),
    ).toMatchObject({ kind: 'permanent', retryable: false });
    expect(
      buildCollectionFailure({
        code: 'INTERNAL_ERROR',
        message: 'boom',
        retryable: false,
      }),
    ).toMatchObject({ kind: 'permanent', retryable: false });
  });

  it('honours explicit reason and retryAfterMs overrides and sanitizes context', () => {
    const failure = buildCollectionFailure(
      new AppError('EXTRACTION_FAILED', 'rate limited', {
        retryable: true,
        context: {
          reason: 'too_many_requests',
          retryAfterMs: 1_000,
          when: () => 'not-json',
          nested: { ok: true, bad: undefined },
        },
      }),
      {
        stage: 'pacing',
        attempt: 3,
        retryAfterMs: 4_500,
        context: { extra: ['a', 1, null] },
      },
    );

    expect(CollectionFailureSchema.safeParse(failure).success).toBe(true);
    expect(failure).toMatchObject({
      code: 'RATE_LIMITED',
      kind: 'rate_limited',
      message: 'rate limited',
      stage: 'pacing',
      attempt: 3,
      retryAfterMs: 4_500,
      context: {
        reason: 'too_many_requests',
        retryAfterMs: 1_000,
        nested: { ok: true },
        extra: ['a', 1, null],
      },
    });
  });

  it('maps explicit non-retryable transient failures to permanent while preserving code', () => {
    expect(
      buildCollectionFailure(
        new AppError('EXTRACTION_FAILED', 'not retryable', { retryable: false }),
      ),
    ).toMatchObject({
      code: 'EXTRACTION_FAILED',
      kind: 'permanent',
      retryable: false,
    });
    expect(
      buildCollectionFailure(
        new AppError('BROWSER_DISCONNECTED', 'tab closed permanently', { retryable: false }),
      ),
    ).toMatchObject({
      code: 'BROWSER_DISCONNECTED',
      kind: 'permanent',
      retryable: false,
    });
    expect(
      buildCollectionFailure({
        code: 'INGESTION_FAILED',
        message: 'chunk rejected permanently',
        retryable: false,
      }),
    ).toMatchObject({
      code: 'INGESTION_FAILED',
      kind: 'permanent',
      retryable: false,
    });
  });

  it('falls back to a stable message, stage and attempt', () => {
    const failure = buildCollectionFailure('plain failure');
    expect(CollectionFailureSchema.safeParse(failure).success).toBe(true);
    expect(failure).toMatchObject({
      code: 'EXTRACTION_FAILED',
      kind: 'transient',
      message: 'plain failure',
      stage: 'collection',
      attempt: 1,
      retryable: true,
    });
  });
});

import { describe, expect, it } from 'vitest';

import {
  classifyCollectionFailureCode,
  computeBackoffDelayMs,
  decideTaskRetry,
  toCollectionFailure,
} from './retry-policy.ts';

describe('collection retry policy', () => {
  it('classifies failure codes into shared failure kinds', () => {
    for (const transient of [
      'BROWSER_DISCONNECTED',
      'ACCEPT_TIMEOUT',
      'LEASE_EXPIRED',
      'NAVIGATION_TIMEOUT',
      'CONTENT_SCRIPT_UNAVAILABLE',
      'EXTRACTION_FAILED',
    ]) {
      expect(classifyCollectionFailureCode(transient)).toBe('transient');
    }
    for (const needsUser of [
      'CAPTCHA',
      'FORBIDDEN',
      'BLOCKED',
      'LOGIN_REQUIRED',
      'AUTH_STATE_MISMATCH',
    ]) {
      expect(classifyCollectionFailureCode(needsUser)).toBe('needs_user');
    }
    expect(classifyCollectionFailureCode('RATE_LIMITED')).toBe('rate_limited');
    expect(classifyCollectionFailureCode('BUDGET_EXHAUSTED')).toBe('rate_limited');
    expect(classifyCollectionFailureCode('INGESTION_FAILED')).toBe('ingestion');
    expect(classifyCollectionFailureCode('INVALID_INPUT')).toBe('invalid_input');
    expect(classifyCollectionFailureCode('PLATFORM_DISABLED')).toBe('invalid_input');
    expect(classifyCollectionFailureCode('UNSUPPORTED_PAGE')).toBe('invalid_input');
    expect(classifyCollectionFailureCode('UNKNOWN_CODE')).toBe('permanent');
  });

  it('normalizes Error-like values into CollectionFailure with context defaults', () => {
    const failure = toCollectionFailure(
      Object.assign(new Error('browser went away'), {
        code: 'BROWSER_DISCONNECTED',
        retryable: true,
      }),
      {
        stage: 'extracting',
        attempt: 2,
        platform: 'etsy',
        pageIndex: 3,
        retryAfterMs: 5000,
      },
    );

    expect(failure).toMatchObject({
      code: 'BROWSER_DISCONNECTED',
      kind: 'transient',
      message: 'browser went away',
      stage: 'extracting',
      retryable: true,
      attempt: 2,
      platform: 'etsy',
      pageIndex: 3,
      retryAfterMs: 5000,
    });
  });

  it('defaults stage and attempt and infers retryable from kind', () => {
    const failure = toCollectionFailure(
      { code: 'CAPTCHA', message: 'solve captcha' },
      { context: { foo: 'bar' } },
    );

    expect(failure).toEqual({
      code: 'CAPTCHA',
      kind: 'needs_user',
      message: 'solve captcha',
      stage: 'collection',
      retryable: false,
      attempt: 1,
      context: { foo: 'bar' },
    });
  });

  it('computes deterministic exponential backoff with jitter bounded by cap', () => {
    expect(computeBackoffDelayMs(1, { random: () => 0 })).toBe(1000);
    expect(computeBackoffDelayMs(3, { random: () => 0 })).toBe(4000);
    expect(computeBackoffDelayMs(3, { random: () => 0.5 })).toBe(4000);
    expect(computeBackoffDelayMs(3, { random: () => 1 })).toBe(4800);
    expect(computeBackoffDelayMs(20, { random: () => 0 })).toBe(5 * 60_000);
  });

  it('maps BROWSER_DISCONNECTED to retry with a backoff timestamp', () => {
    const now = new Date('2026-12-16T00:00:00.000Z');
    const decision = decideTaskRetry(
      toCollectionFailure({ code: 'BROWSER_DISCONNECTED', message: 'gone' }, { attempt: 1 }),
      { now, random: () => 0 },
    );

    expect(decision).toEqual({
      action: 'retry',
      nextAttemptAt: '2026-12-16T00:00:01.000Z',
    });
  });

  it('maps CAPTCHA to blocked and INVALID_INPUT to fail', () => {
    const captcha = toCollectionFailure({ code: 'CAPTCHA', message: 'solve it' });
    const invalid = toCollectionFailure({ code: 'INVALID_INPUT', message: 'bad input' });

    expect(decideTaskRetry(captcha)).toEqual({ action: 'blocked' });
    expect(decideTaskRetry(invalid)).toEqual({ action: 'fail' });
  });

  it('maps RATE_LIMITED to retry at retryAfterMs', () => {
    const failure = toCollectionFailure(
      { code: 'RATE_LIMITED', message: 'slow down' },
      { retryAfterMs: 120_000 },
    );

    expect(decideTaskRetry(failure, { now: new Date('2026-12-16T00:00:00.000Z') })).toEqual({
      action: 'retry',
      nextAttemptAt: '2026-12-16T00:02:00.000Z',
    });

    const withoutHint = toCollectionFailure({ code: 'RATE_LIMITED', message: 'slow down' });
    expect(decideTaskRetry(withoutHint, { now: new Date('2026-12-16T00:00:00.000Z') })).toEqual({
      action: 'retry',
      nextAttemptAt: '2026-12-16T00:15:00.000Z',
    });
  });

  it('fails transient and ingestion failures at maxAttempts', () => {
    const transient = toCollectionFailure(
      { code: 'NAVIGATION_TIMEOUT', message: 'timeout' },
      { attempt: 5 },
    );
    const ingestion = toCollectionFailure(
      { code: 'INGESTION_FAILED', message: 'bad chunk' },
      { attempt: 5 },
    );
    const extraction = toCollectionFailure(
      { code: 'EXTRACTION_FAILED', message: 'bad page' },
      { attempt: 4 },
    );

    expect(decideTaskRetry(transient)).toEqual({ action: 'fail' });
    expect(decideTaskRetry(ingestion)).toEqual({ action: 'fail' });
    expect(decideTaskRetry(extraction, { now: new Date('2026-12-16T00:00:00.000Z'), random: () => 0 }))
      .toEqual({ action: 'retry', nextAttemptAt: '2026-12-16T00:00:08.000Z' });
    expect(decideTaskRetry(transient, { maxAttempts: 6 })).toMatchObject({ action: 'retry' });
  });
});

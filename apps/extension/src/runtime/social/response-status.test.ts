import { describe, expect, it } from 'vitest';

import { classifySocialResponseStatus } from './response-status.ts';

interface StopCase {
  status: number;
  code: string;
  fatal: boolean;
}

const STOP_CASES: readonly StopCase[] = [
  { status: 401, code: 'AUTH_STATE_MISMATCH', fatal: true },
  { status: 403, code: 'FORBIDDEN', fatal: true },
  { status: 429, code: 'RATE_LIMITED', fatal: true },
  { status: 503, code: 'RATE_LIMITED', fatal: true },
  { status: 500, code: 'SERVER_ERROR', fatal: false },
  { status: 502, code: 'SERVER_ERROR', fatal: false },
  { status: 504, code: 'SERVER_ERROR', fatal: false },
  { status: 599, code: 'SERVER_ERROR', fatal: false },
];

describe('classifySocialResponseStatus', () => {
  it('classifies every stop status with a stable code, message and flags', () => {
    for (const { status, code, fatal } of STOP_CASES) {
      const result = classifySocialResponseStatus(status);

      expect(result).toBeDefined();
      expect(result?.code).toBe(code);
      expect(result?.stop).toBe(true);
      expect(result?.fatal).toBe(fatal);
      expect(result?.message.length).toBeGreaterThan(0);
      expect(result?.message.length).toBeLessThanOrEqual(160);
      expect(result?.message).not.toMatch(/https?:\/\//u);
    }
  });

  it('returns undefined for success and redirect statuses', () => {
    for (const status of [100, 199, 200, 201, 204, 299, 300, 301, 302, 304, 399]) {
      expect(classifySocialResponseStatus(status)).toBeUndefined();
    }
  });

  it('returns undefined for 4xx statuses without a stop code', () => {
    for (const status of [400, 404, 408, 410, 418, 422, 451, 499]) {
      expect(classifySocialResponseStatus(status)).toBeUndefined();
    }
  });

  it('keeps the 401, 403, 429 and 503 boundaries exact', () => {
    expect(classifySocialResponseStatus(400)?.code).toBeUndefined();
    expect(classifySocialResponseStatus(401)?.code).toBe('AUTH_STATE_MISMATCH');
    expect(classifySocialResponseStatus(402)?.code).toBeUndefined();
    expect(classifySocialResponseStatus(403)?.code).toBe('FORBIDDEN');
    expect(classifySocialResponseStatus(404)?.code).toBeUndefined();
    expect(classifySocialResponseStatus(428)?.code).toBeUndefined();
    expect(classifySocialResponseStatus(429)?.code).toBe('RATE_LIMITED');
    expect(classifySocialResponseStatus(430)?.code).toBeUndefined();
    expect(classifySocialResponseStatus(502)?.code).toBe('SERVER_ERROR');
    expect(classifySocialResponseStatus(503)?.code).toBe('RATE_LIMITED');
    expect(classifySocialResponseStatus(504)?.code).toBe('SERVER_ERROR');
    expect(classifySocialResponseStatus(599)?.code).toBe('SERVER_ERROR');
    expect(classifySocialResponseStatus(600)?.code).toBeUndefined();
  });

  it('returns undefined for statuses outside the supported 5xx band', () => {
    for (const status of [600, 601, 700, 999]) {
      expect(classifySocialResponseStatus(status)).toBeUndefined();
    }
  });

  it('treats only authentication, permission and rate-limit statuses as fatal', () => {
    const fatalStatuses = STOP_CASES.filter(({ fatal }) => fatal).map(({ status }) => status);
    expect(fatalStatuses).toEqual([401, 403, 429, 503]);

    for (const { status } of STOP_CASES) {
      expect(classifySocialResponseStatus(status)?.fatal).toBe(fatalStatuses.includes(status));
    }
  });

  it('ignores non-finite, zero and negative statuses', () => {
    for (const status of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0,
      -1,
      -401,
    ]) {
      expect(classifySocialResponseStatus(status)).toBeUndefined();
    }
  });

  it('returns bounded messages that never echo request context', () => {
    const messages = STOP_CASES.map(({ status }) => classifySocialResponseStatus(status)?.message);

    expect(new Set(messages).size).toBe(5);
    for (const message of messages) {
      expect(message).toBeDefined();
      expect(message).not.toMatch(/captcha|token|cookie|url|body|request/iu);
    }
  });
});

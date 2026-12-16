import { describe, expect, it } from 'vitest';

import {
  CONTRACT_VERSION,
  PlatformRequestSchema,
  PlatformResultSchema,
  blocked,
  isCompatibleContractVersion,
  success,
} from './index.ts';

const provenance = {
  capturedAt: '2026-12-16T00:00:00.000Z',
  extractorVersion: '1.0.0',
};

describe('platform contract envelope', () => {
  it('round-trips a request through schema validation', () => {
    const parsed = PlatformRequestSchema.parse({
      contractVersion: CONTRACT_VERSION,
      platform: 'amazon',
      operation: 'marketplace.search',
      input: { query: 'mug' },
      options: { limit: 10 },
    });
    expect(parsed.platform).toBe('amazon');
  });

  it('rejects an unknown platform id format', () => {
    expect(() =>
      PlatformRequestSchema.parse({
        contractVersion: CONTRACT_VERSION,
        platform: 'Amazon!',
        operation: 'marketplace.search',
        input: {},
      }),
    ).toThrow();
  });

  it('builds a serializable success result', () => {
    const result = success({
      platform: 'amazon',
      operation: 'marketplace.search',
      transport: 'page',
      data: [],
      provenance,
    });
    expect(PlatformResultSchema.parse(result)).toMatchObject({
      status: 'success',
      contractVersion: CONTRACT_VERSION,
    });
  });

  it('preserves block error codes on blocked results', () => {
    const result = blocked({
      platform: 'amazon',
      operation: 'marketplace.search',
      transport: 'page',
      provenance,
      error: { code: 'CAPTCHA', message: 'captcha', retryable: false },
    });
    expect(result.status).toBe('blocked');
    expect(result.error?.code).toBe('CAPTCHA');
  });

  it('rejects incompatible contract major versions', () => {
    expect(isCompatibleContractVersion(CONTRACT_VERSION)).toBe(true);
    expect(isCompatibleContractVersion(CONTRACT_VERSION + 1)).toBe(false);
  });
});

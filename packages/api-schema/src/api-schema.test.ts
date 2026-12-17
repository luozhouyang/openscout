import { describe, expect, it } from 'vitest';

import { ApiErrorResponseSchema, productSchemas, UiServerMessageSchema } from './index.ts';

describe('api-schema', () => {
  it('validates the structured error envelope', () => {
    expect(
      ApiErrorResponseSchema.safeParse({
        error: { code: 'INVALID_INPUT', message: 'bad input', retryable: false },
      }).success,
    ).toBe(true);
    expect(ApiErrorResponseSchema.safeParse({ ok: false }).success).toBe(false);
  });

  it('coerces HTTP query parameters in moved route schemas', () => {
    expect(
      productSchemas.ProductListQuerySchema.parse({ limit: '10', includeArchived: 'true' }),
    ).toMatchObject({ limit: 10, includeArchived: true });
  });

  it('validates UI WebSocket ready and event messages', () => {
    expect(UiServerMessageSchema.safeParse({ type: 'ready' }).success).toBe(true);
    expect(
      UiServerMessageSchema.safeParse({
        type: 'event',
        event: 'extension.statusChanged',
        payload: { installed: true, connected: true },
      }).success,
    ).toBe(true);
    expect(
      UiServerMessageSchema.safeParse({
        type: 'event',
        event: 'extension.statusChanged',
        payload: {},
      }).success,
    ).toBe(false);
  });
});

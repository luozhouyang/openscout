import { describe, expect, it } from 'vitest';

import { channelTokensMatch, createChannelToken } from '../../src/channel/token.ts';

describe('channel tokens', () => {
  it('creates 64 lowercase hex characters', () => {
    const token = createChannelToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/u);
    expect(createChannelToken()).not.toBe(token);
  });

  it('compares equal tokens and rejects different lengths or values', () => {
    const token = 'a'.repeat(64);
    expect(channelTokensMatch(token, token)).toBe(true);
    expect(channelTokensMatch(token, 'b'.repeat(64))).toBe(false);
    expect(channelTokensMatch(token, 'a'.repeat(63))).toBe(false);
  });
});

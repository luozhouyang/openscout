import { randomBytes, timingSafeEqual } from 'node:crypto';

export const CHANNEL_TOKEN_BYTES = 32;

/** Creates a 32-byte random token as lowercase hex (64 characters). */
export function createChannelToken(): string {
  return randomBytes(CHANNEL_TOKEN_BYTES).toString('hex');
}

/** Compares two channel tokens in constant time, rejecting length mismatches. */
export function channelTokensMatch(expected: string, actual: string): boolean {
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const actualBuffer = Buffer.from(actual, 'utf8');
  return (
    expectedBuffer.length === actualBuffer.length && timingSafeEqual(expectedBuffer, actualBuffer)
  );
}

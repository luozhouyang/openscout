import { CONTRACT_VERSION, type HttpDriverContext } from '@product-scout/platform-contract';
import { describe, expect, it } from 'vitest';

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { RedditHttpDriver } from './http.ts';

const redditFixture = JSON.parse(
  readFileSync(resolve(process.cwd(), 'tests/fixtures/connectors/reddit.json'), 'utf8'),
) as unknown;

const NOW = new Date('2026-12-07T12:00:00.000Z');
const ctx = (fetchImpl: typeof fetch): HttpDriverContext => ({
  fetch: fetchImpl,
  now: () => NOW,
  credentials: { accessToken: 'token' },
});

describe('RedditHttpDriver', () => {
  it('requires credentials and returns unavailable', async () => {
    const driver = new RedditHttpDriver();
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'reddit',
        operation: 'social.searchDiscussions',
        input: { query: 'wall art' },
      },
      { fetch: globalThis.fetch, now: () => NOW },
    );
    expect(result.status).toBe('unavailable');
  });

  it('maps a search request to PlatformResult with fixture data', async () => {
    const driver = new RedditHttpDriver();
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'reddit',
        operation: 'social.searchDiscussions',
        input: { query: 'wall art', limit: 5 },
      },
      ctx(async () => new Response(JSON.stringify(redditFixture), { status: 200 }) as never),
    );
    expect(result.status).toBe('success');
    expect(result.transport).toBe('http');
    expect(Array.isArray(result.data)).toBe(true);
  });
});

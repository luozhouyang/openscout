import {
  CONTRACT_VERSION,
  type PageHost,
  type PlatformManifest,
  type PlatformRequest,
  type SocialNormalizeInput,
  type SocialPlatformAdapter,
} from '@openscout/contracts';
import { describe, expect, it } from 'vitest';

import { SocialPageDriver } from './social-task.ts';

const MANIFEST: PlatformManifest = {
  id: 'reddit',
  name: 'Reddit',
  kind: 'social',
  hosts: ['reddit.com'],
  matches: ['https://www.reddit.com/*'],
  capabilities: {
    'social.normalizeResponse': true,
    'social.extractDomSnapshot': true,
  },
  routes: {
    'social.normalizeResponse': [{ transport: 'http', priority: 1 }],
    'social.extractDomSnapshot': [{ transport: 'page', priority: 1 }],
  },
  extractorVersion: 'test',
};

function adapter(overrides: Partial<SocialPlatformAdapter> = {}): SocialPlatformAdapter {
  return {
    platform: 'reddit',
    version: 'test',
    capabilities: { search: true, detail: true, comments: true },
    matchesPage: () => 'search',
    buildSearchUrl: () => 'https://www.reddit.com/search/?q=mug',
    matchesResponse: () => true,
    normalize: () => ({ posts: [], comments: [], warnings: [] }),
    ...overrides,
  };
}

function host(document: Document): PageHost {
  return {
    now: () => new Date('2026-12-24T00:00:00.000Z'),
    delay: async () => {},
    load: async (url) => ({ ok: true, url, document }),
  };
}

const input: SocialNormalizeInput = {
  url: new URL('https://www.reddit.com/svc/shreddit/search/?q=mug'),
  pageUrl: new URL('https://www.reddit.com/search/?q=mug'),
  body: {},
  capturedAt: '2026-12-24T00:00:00.000Z',
  source: 'network',
};

describe('SocialPageDriver', () => {
  it('registers only operations supported by the adapter', () => {
    const withoutSnapshot = new SocialPageDriver(MANIFEST, adapter());
    expect(withoutSnapshot.operations).toEqual(['social.normalizeResponse']);

    const withSnapshot = new SocialPageDriver(
      MANIFEST,
      adapter({ extractDomSnapshot: () => ({ info: 'snapshot' }) }),
    );
    expect(withSnapshot.operations).toEqual([
      'social.normalizeResponse',
      'social.extractDomSnapshot',
    ]);
  });

  it('normalizes a response through the shared driver', async () => {
    const driver = new SocialPageDriver(
      MANIFEST,
      adapter({
        normalize: (value) => ({
          posts: [],
          comments: [],
          warnings: [],
          ...(value.url.hostname === 'www.reddit.com' ? {} : { warnings: ['wrong host'] }),
        }),
      }),
    );
    const request = {
      contractVersion: CONTRACT_VERSION,
      platform: 'reddit',
      operation: 'social.normalizeResponse',
      input: {
        responseUrl: input.url.toString(),
        pageUrl: input.pageUrl.toString(),
        body: input.body,
        capturedAt: input.capturedAt,
      },
    } satisfies PlatformRequest<'social.normalizeResponse'>;
    const result = await driver.execute(request, host(document));
    expect(result.status).toBe('success');
    expect(result.transport).toBe('http');
  });

  it('returns unsupported when DOM snapshot extraction is not implemented', async () => {
    const driver = new SocialPageDriver(MANIFEST, adapter());
    const result = await driver.execute(
      {
        contractVersion: CONTRACT_VERSION,
        platform: 'reddit',
        operation: 'social.extractDomSnapshot',
        input: { pageUrl: 'https://www.reddit.com/r/mugs' },
      },
      host(document),
    );
    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('UNSUPPORTED');
  });
});

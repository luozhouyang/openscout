import type { SocialCaptureRecord } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import {
  createSocialProductLinkResolver,
  type SocialProductLinkListingPort,
} from './social-product-link-resolver.ts';

const CAPTURED_AT = '2026-12-12T12:00:00.000Z';

const redditPost: SocialCaptureRecord = {
  schemaVersion: 1,
  captureId: 'capture-reddit-1',
  platform: 'reddit',
  externalId: 'r-1',
  kind: 'post',
  url: 'https://www.reddit.com/r/ceramics/comments/r-1/stoneware-mug/',
  title: 'Stoneware mug',
  text: 'A demo post about a wheel-thrown stoneware mug.',
  publishedAt: '2026-12-11T10:00:00.000Z',
  provenance: {
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    sourceUrl: 'https://www.reddit.com/r/ceramics/comments/r-1/stoneware-mug/',
    capturedAt: CAPTURED_AT,
  },
};

interface StoredListing {
  id: string;
  platformId: string;
  externalId: string;
  title: string;
}

function listing(platformId: string, externalId: string, title = 'Ceramic mug'): StoredListing {
  return { id: `${platformId}-listing-${externalId}`, platformId, externalId, title };
}

function portFor(listings: readonly StoredListing[]): SocialProductLinkListingPort {
  return {
    findByPlatformExternalId(platform, externalId) {
      return listings.find(
        (entry) => entry.platformId === platform && entry.externalId === externalId,
      );
    },
  };
}

function resolverFor(listings: readonly StoredListing[]) {
  return createSocialProductLinkResolver({ listings: portFor(listings) });
}

function recordWithLinks(...productLinks: string[]): SocialCaptureRecord {
  return { ...redditPost, productLinks };
}

describe('createSocialProductLinkResolver', () => {
  it('links an exact Etsy product URL and ignores unknown hosts', async () => {
    const etsyMug = listing('etsy', '123');
    const resolver = resolverFor([etsyMug]);

    const links = await resolver({
      record: recordWithLinks(
        'https://www.etsy.com/listing/123/ceramic-mug',
        'https://shop.example.test/products/mug',
      ),
      postId: 'sp-1',
    });

    expect(links).toEqual([
      {
        listingId: etsyMug.id,
        mentionType: 'product_link',
        method: 'url',
        confidence: 1,
      },
    ]);
  });

  it('returns candidates in URL order and deduplicates URLs and listings', async () => {
    const mug = listing('etsy', '123');
    const bowl = listing('etsy', '456');
    const resolver = resolverFor([mug, bowl]);

    const links = await resolver({
      record: recordWithLinks(
        'https://www.etsy.com/listing/456/ceramic-bowl',
        'https://www.etsy.com/listing/123/ceramic-mug',
        'https://www.etsy.com/listing/123/ceramic-mug',
        'https://www.etsy.com/us/listing/456/ceramic-bowl?ref=share',
      ),
      postId: 'sp-1',
    });

    expect(links.map((link) => link.listingId)).toEqual([bowl.id, mug.id]);
  });

  it('looks up a listing once for two URLs that canonicalize to it', async () => {
    const mug = listing('etsy', '123');
    let lookups = 0;
    const resolver = createSocialProductLinkResolver({
      listings: {
        findByPlatformExternalId(platform, externalId) {
          lookups += 1;
          return platform === mug.platformId && externalId === mug.externalId
            ? { id: mug.id }
            : undefined;
        },
      },
    });

    const links = await resolver({
      record: recordWithLinks(
        'https://www.etsy.com/listing/123/ceramic-mug',
        'https://www.etsy.com/us/listing/123/ceramic-mug?ref=share',
      ),
      postId: 'sp-1',
    });

    expect(links.map((link) => link.listingId)).toEqual([mug.id]);
    expect(lookups).toBe(1);
  });

  it('links an exact Temu product URL', async () => {
    const organizer = listing('temu', '2001', 'Bamboo desk organizer');
    const resolver = resolverFor([organizer]);

    const links = await resolver({
      record: recordWithLinks('https://www.temu.com/goods.html?goods_id=2001'),
      postId: 'sp-1',
    });

    expect(links).toEqual([
      {
        listingId: organizer.id,
        mentionType: 'product_link',
        method: 'url',
        confidence: 1,
      },
    ]);
  });

  it('writes no link when the marketplace listing is not stored', async () => {
    const resolver = resolverFor([listing('etsy', '123')]);

    const links = await resolver({
      record: recordWithLinks(
        'https://www.etsy.com/listing/999/missing-mug',
        'https://www.temu.com/goods.html?goods_id=missing',
      ),
      postId: 'sp-1',
    });

    expect(links).toEqual([]);
  });

  it('never matches on the post title or brand', async () => {
    const resolver = resolverFor([listing('etsy', '123', 'Stoneware mug')]);

    const links = await resolver({
      record: {
        ...recordWithLinks('https://www.reddit.com/r/ceramics/comments/r-1/stoneware-mug/'),
        title: 'Stoneware mug',
        author: { externalId: 'studio-1', handle: 'demo_studio', displayName: 'Demo Studio' },
      },
      postId: 'sp-1',
    });

    expect(links).toEqual([]);
  });

  it('returns no candidates when the record carries no product links', async () => {
    const resolver = resolverFor([listing('etsy', '123')]);

    const links = await resolver({ record: redditPost, postId: 'sp-1' });

    expect(links).toEqual([]);
  });
});

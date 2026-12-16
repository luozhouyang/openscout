import { describe, expect, it } from 'vitest';
import { taskDefaults } from './model.ts';

import type { ExtractPageInput } from './dispatcher.ts';
import { isSameNavigationTarget, recordIdentity, toPageResult } from './page-runtime.ts';

const INPUT: ExtractPageInput = {
  task: {
    ...taskDefaults(),
    taskId: 'task-1',
    status: 'running',
    recordsCollected: 0,
    updatedAt: '2026-12-07T00:00:00.000Z',
  },
  taskId: 'task-1',
  platform: 'etsy',
  action: 'search',
  url: 'https://www.etsy.com/search?q=art',
  pageIndex: 0,
  firstPage: true,
};

describe('toPageResult', () => {
  it('accepts an adapter ExtractionResult or a wrapped result', () => {
    expect(
      toPageResult({ data: [{ id: 'a' }], warnings: ['missing'], sourceUrl: INPUT.url }, INPUT),
    ).toMatchObject({ records: [{ id: 'a' }], warnings: ['missing'], pageUrl: INPUT.url });

    expect(
      toPageResult(
        { result: { records: [{ id: 'b' }], nextCheckpoint: 'page:1', done: false } },
        INPUT,
      ),
    ).toMatchObject({ records: [{ id: 'b' }], nextCheckpoint: 'page:1' });
  });

  it('preserves normalized listing fields including SERP position and result type', () => {
    const listing = {
      platform: 'etsy',
      externalId: '9100000002',
      title: 'Washed Linen Apron',
      url: 'https://www.etsy.com/listing/9100000002',
      searchPosition: 2,
      searchResultType: 'sponsored',
      images: [],
      attributes: {},
    };

    const result = toPageResult(
      { result: { records: [listing], warnings: [], sourceUrl: INPUT.url } },
      INPUT,
    );

    expect(result.records).toEqual([listing]);
    expect(result.records[0]).toBe(listing);
  });

  it('maps adapter pagination fields from the nested result', () => {
    const result = toPageResult(
      {
        ok: true,
        pageUrl: 'https://www.etsy.com/search?q=mug',
        result: {
          records: [{ externalId: 'a' }],
          warnings: [],
          nextCursor: 'scroll:2',
          nextUrl: 'https://www.etsy.com/search?q=mug&page=2',
          done: false,
        },
      },
      INPUT,
    );

    expect(result).toMatchObject({
      records: [{ externalId: 'a' }],
      nextCheckpoint: 'scroll:2',
      nextUrl: 'https://www.etsy.com/search?q=mug&page=2',
    });
    expect(result.done).toBeUndefined();
  });

  it('accepts pagination fields at the top level and maps done', () => {
    const result = toPageResult(
      {
        ok: true,
        pageUrl: 'https://www.etsy.com/search?q=mug',
        nextCursor: 'scroll:3',
        done: true,
        result: { records: [], warnings: [] },
      },
      INPUT,
    );

    expect(result.nextCheckpoint).toBe('scroll:3');
    expect(result.done).toBe(true);
  });

  it('reads the page auth state from the top-level page record only', () => {
    expect(
      toPageResult(
        {
          page: { authState: 'authenticated' },
          result: { records: [], warnings: [] },
        },
        INPUT,
      ),
    ).toMatchObject({ authState: 'authenticated' });

    expect(
      toPageResult(
        {
          page: {},
          result: { records: [], warnings: [], authState: 'anonymous' },
        },
        INPUT,
      ),
    ).toMatchObject({ authState: 'anonymous' });

    expect(
      toPageResult(
        {
          page: { authState: 'logged-in' },
          result: { records: [], warnings: [], authState: 'anonymous' },
        },
        INPUT,
      ),
    ).not.toHaveProperty('authState');

    expect(toPageResult({ result: { records: [], warnings: [] } }, INPUT)).not.toHaveProperty(
      'authState',
    );
  });

  it('rejects a reply without a records array', () => {
    expect(() => toPageResult({ warnings: [] }, INPUT)).toThrowError(/records array/u);
    expect(() => toPageResult(undefined, INPUT)).toThrowError(/no extraction result/u);
  });

  it('carries a content failure reason into the AppError context', () => {
    try {
      toPageResult(
        {
          ok: false,
          errorCode: 'EXTRACTION_FAILED',
          message: 'blocked',
          retryable: true,
          reason: 'captcha',
          result: { data: [], records: [], warnings: [], sourceUrl: INPUT.url },
        },
        INPUT,
      );
      throw new Error('expected toPageResult to throw');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'EXTRACTION_FAILED',
        context: { pageIndex: 0, url: INPUT.url, reason: 'captcha' },
      });
    }
  });

  it('omits the reason when the content reply has none', () => {
    try {
      toPageResult(
        {
          ok: false,
          errorCode: 'EXTRACTION_FAILED',
          message: 'failed',
          result: { data: [], records: [], warnings: [], sourceUrl: INPUT.url },
        },
        INPUT,
      );
      throw new Error('expected toPageResult to throw');
    } catch (error) {
      expect(error).toMatchObject({
        context: { pageIndex: 0, url: INPUT.url },
      });
      expect((error as { context?: Record<string, unknown> }).context).not.toHaveProperty('reason');
    }
  });

  it('preserves a content-reported failure code instead of accepting empty records', () => {
    expect(() =>
      toPageResult(
        {
          ok: false,
          errorCode: 'CAPTCHA',
          message: 'blocked',
          retryable: false,
          result: { data: [], records: [], warnings: [], sourceUrl: INPUT.url },
        },
        INPUT,
      ),
    ).toThrowError(expect.objectContaining({ code: 'CAPTCHA', retryable: false }));
  });
});

describe('recordIdentity', () => {
  it('normalizes platform and external id and rejects incomplete records', () => {
    expect(recordIdentity({ platform: ' Etsy ', externalId: ' 123 ' })).toBe('etsy:123');
    expect(recordIdentity({ platform: 'etsy' })).toBeUndefined();
    expect(recordIdentity({ externalId: '123' })).toBeUndefined();
    expect(recordIdentity(null)).toBeUndefined();
    expect(recordIdentity('etsy:123')).toBeUndefined();
  });

  it('identifies normalized reviews by listing and external id', () => {
    expect(recordIdentity({ listingId: 'listing-1', externalId: 'review-1' })).toBe(
      'listing:listing-1:review-1',
    );
    expect(recordIdentity({ platform: 'etsy', listingId: 'l1', externalId: 'r1' })).toBe('etsy:r1');
    expect(recordIdentity({ listingId: 'listing-1' })).toBeUndefined();
  });
});

describe('isSameNavigationTarget', () => {
  it('allows tracking parameters and trailing slashes', () => {
    expect(
      isSameNavigationTarget(
        'https://www.etsy.com/search?q=art',
        'https://www.etsy.com/search/?q=art&utm_source=test',
      ),
    ).toBe(true);
  });

  it('rejects a different page, path or host', () => {
    expect(
      isSameNavigationTarget(
        'https://www.etsy.com/search?q=art',
        'https://www.etsy.com/search?q=art&page=2',
      ),
    ).toBe(false);
    expect(
      isSameNavigationTarget('https://www.etsy.com/search?q=art', 'https://www.etsy.com/listing/1'),
    ).toBe(false);
    expect(
      isSameNavigationTarget(
        'https://www.etsy.com/search?q=art',
        'https://evil.example/search?q=art',
      ),
    ).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';

import type { ExtractPageInput } from './dispatcher';
import { isSameNavigationTarget, toPageResult } from './page-runtime';

const INPUT: ExtractPageInput = {
  task: {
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

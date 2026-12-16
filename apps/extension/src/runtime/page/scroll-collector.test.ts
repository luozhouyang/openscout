import { describe, expect, it, vi } from 'vitest';

import type { ExtractionResult } from '@product-scout/contracts';
import { appErrorFromExtractionFailure, type ExtractionFailure } from './extraction-runtime.ts';
import { ScrollCollector } from './scroll-collector';

interface Raw {
  platform: string;
  externalId: string;
}

function raw(id: string): Raw {
  return { platform: 'etsy', externalId: id };
}

function extraction(data: Raw[]): ExtractionResult<Raw> {
  return {
    data,
    sourceUrl: 'https://www.etsy.com/search?q=mug',
    extractedAt: '2026-12-11T00:00:00.000Z',
    completeness: 1,
    warnings: [],
  };
}

describe('ScrollCollector', () => {
  it('returns only fresh records and stops after idle steps', async () => {
    const extract = vi
      .fn<() => Promise<ExtractionResult<Raw>>>()
      .mockResolvedValueOnce(extraction([raw('a'), raw('b')]))
      .mockResolvedValueOnce(extraction([raw('b'), raw('c')]))
      .mockResolvedValueOnce(extraction([raw('c')]))
      .mockResolvedValueOnce(extraction([raw('c')]));
    const scroll = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const collector = new ScrollCollector(
      {
        extract,
        scroll,
        keyOf: (record) => `${record.platform}:${record.externalId}`,
        maxIdleSteps: 2,
      },
      [raw('a')],
    );

    await expect(collector.next()).resolves.toMatchObject({
      records: [raw('b')],
      nextCursor: 'scroll:2',
      done: false,
    });
    await expect(collector.next()).resolves.toMatchObject({
      records: [raw('c')],
      nextCursor: 'scroll:3',
      done: false,
    });
    await expect(collector.next()).resolves.toMatchObject({
      records: [],
      done: false,
    });
    await expect(collector.next()).resolves.toMatchObject({
      records: [],
      done: true,
    });
    expect(scroll).toHaveBeenCalledTimes(4);
  });

  it('never re-emits seed records in the first batch', async () => {
    const extract = vi
      .fn<() => Promise<ExtractionResult<Raw>>>()
      .mockResolvedValueOnce(extraction([raw('a'), raw('b')]));
    const collector = new ScrollCollector(
      {
        extract,
        scroll: vi.fn().mockResolvedValue(undefined),
        keyOf: (record) => `${record.platform}:${record.externalId}`,
      },
      [raw('a')],
    );

    await expect(collector.next()).resolves.toMatchObject({ records: [raw('b')] });
  });

  it('stops at maxItems and maxSteps', async () => {
    const extract = vi
      .fn<() => Promise<ExtractionResult<Raw>>>()
      .mockResolvedValueOnce(extraction([raw('a'), raw('b')]));
    const collector = new ScrollCollector(
      {
        extract,
        scroll: vi.fn().mockResolvedValue(undefined),
        keyOf: (record) => `${record.platform}:${record.externalId}`,
        maxItems: 2,
      },
      [raw('a')],
    );

    await expect(collector.next()).resolves.toMatchObject({
      records: [raw('b')],
      done: true,
    });

    const capped = new ScrollCollector(
      {
        extract: vi
          .fn<() => Promise<ExtractionResult<Raw>>>()
          .mockResolvedValueOnce(extraction([raw('b')])),
        scroll: vi.fn().mockResolvedValue(undefined),
        keyOf: (record) => `${record.platform}:${record.externalId}`,
        maxSteps: 1,
      },
      [raw('a')],
    );
    await expect(capped.next()).resolves.toMatchObject({ done: true });
  });

  it('truncates a batch to the remaining maxItems budget', async () => {
    const collector = new ScrollCollector(
      {
        extract: vi
          .fn<() => Promise<ExtractionResult<Raw>>>()
          .mockResolvedValueOnce(extraction([raw('b'), raw('c')])),
        scroll: vi.fn().mockResolvedValue(undefined),
        keyOf: (record) => `${record.platform}:${record.externalId}`,
        maxItems: 2,
      },
      [raw('a')],
    );

    await expect(collector.next()).resolves.toEqual({ records: [raw('b')], done: true });
  });

  it('does not extract when the signal aborts during the scroll', async () => {
    const controller = new AbortController();
    const extract = vi.fn<() => Promise<ExtractionResult<Raw>>>();
    const collector = new ScrollCollector(
      {
        extract,
        scroll: vi.fn(async () => {
          controller.abort();
        }),
        keyOf: (record: Raw) => `${record.platform}:${record.externalId}`,
        signal: controller.signal,
      },
      [],
    );

    await expect(collector.next()).resolves.toEqual({ records: [], done: true });
    expect(extract).not.toHaveBeenCalled();
  });

  it('preserves the block reason when the scroll extractor throws', async () => {
    const failure: ExtractionFailure = {
      ok: false,
      errorCode: 'EXTRACTION_FAILED',
      message: 'Etsy returned a blocked page',
      retryable: true,
      reason: 'captcha',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      result: {
        data: [],
        records: [],
        warnings: [],
        sourceUrl: 'https://www.etsy.com/search?q=mug',
        extractedAt: '2026-12-11T00:00:00.000Z',
        completeness: 0,
      },
    };
    const collector = new ScrollCollector<Raw>(
      {
        extract: async () => {
          throw appErrorFromExtractionFailure(failure);
        },
        scroll: vi.fn().mockResolvedValue(undefined),
        keyOf: (record) => `${record.platform}:${record.externalId}`,
      },
      [],
    );

    await expect(collector.next()).rejects.toMatchObject({
      code: 'EXTRACTION_FAILED',
      context: { reason: 'captcha' },
    });
  });

  it('stops immediately when the adapter reports done or the signal aborts', async () => {
    const done = new ScrollCollector(
      {
        extract: vi
          .fn<() => Promise<ExtractionResult<Raw>>>()
          .mockResolvedValueOnce({ ...extraction([raw('a')]), done: true }),
        scroll: vi.fn().mockResolvedValue(undefined),
        keyOf: (record) => `${record.platform}:${record.externalId}`,
      },
      [],
    );
    await expect(done.next()).resolves.toMatchObject({ records: [raw('a')], done: true });

    const controller = new AbortController();
    controller.abort();
    const scroll = vi.fn().mockResolvedValue(undefined);
    const aborted = new ScrollCollector(
      {
        extract: vi.fn(),
        scroll,
        keyOf: (record: Raw) => `${record.platform}:${record.externalId}`,
        signal: controller.signal,
      },
      [],
    );
    await expect(aborted.next()).resolves.toEqual({ records: [], done: true });
    expect(scroll).not.toHaveBeenCalled();
  });
});

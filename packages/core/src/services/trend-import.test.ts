import { describe, expect, it } from 'vitest';

import { parseTrendImport, sanitizeSourceUrl } from './trend-import.ts';

const SOURCE = { id: 'manual', type: 'user_provided' as const };

describe('parseTrendImport', () => {
  it('parses JSON keyword and period series', () => {
    const parsed = parseTrendImport({
      format: 'json',
      source: SOURCE,
      content: JSON.stringify({
        version: 1,
        series: [
          {
            kind: 'keyword',
            keyword: 'Mug',
            marketId: 'us',
            points: [{ observedAt: '2026-01-01T00:00:00.000Z', searchVolume: 120, trendIndex: 40 }],
          },
          {
            kind: 'period',
            keyword: 'Mug',
            marketId: 'us',
            points: [
              {
                periodStart: '2026-01-01T00:00:00.000Z',
                periodEnd: '2026-01-07T00:00:00.000Z',
                value: 42,
              },
            ],
          },
        ],
      }),
    });
    expect(parsed.series).toHaveLength(2);
    expect(parsed.series[0]).toMatchObject({ kind: 'keyword', keyword: 'Mug', marketId: 'US' });
    expect(parsed.errors).toEqual([]);
  });

  it('parses CSV with row-level errors and keeps valid rows', () => {
    const parsed = parseTrendImport({
      format: 'csv',
      source: SOURCE,
      content: [
        'kind,keyword,market,observedAt,periodStart,periodEnd,searchVolume,trendIndex,value',
        'keyword,mug,US,2026-01-01T00:00:00.000Z,,,,120,',
        'keyword,mug,US,not-a-date,,,,120,',
      ].join('\n'),
    });
    expect(parsed.series).toHaveLength(1);
    expect(parsed.series[0]?.points).toHaveLength(1);
    expect(parsed.errors).toEqual([expect.objectContaining({ row: 3, field: 'observedAt' })]);
  });

  it('throws INVALID_INPUT for malformed JSON or missing CSV header', () => {
    expect(() => parseTrendImport({ format: 'json', source: SOURCE, content: '{' })).toThrow(
      /INVALID_INPUT|invalid|JSON/i,
    );
    expect(() =>
      parseTrendImport({ format: 'csv', source: SOURCE, content: 'keyword,value\nmug,1' }),
    ).toThrow(/kind|keyword/i);
  });

  it('redacts credentials/query from source urls', () => {
    expect(
      sanitizeSourceUrl(
        ['https://', 'user', ':cred', '@example.test/path?token=secret#x'].join(''),
      ),
    ).toBe('https://example.test/path');
  });
  it('only allows http(s) source urls and omits unsanitizable urls', () => {
    for (const raw of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd']) {
      expect(sanitizeSourceUrl(raw)).toBeUndefined();
    }

    const parsed = parseTrendImport({
      format: 'json',
      source: { ...SOURCE, url: 'javascript:alert(1)' },
      content: JSON.stringify({
        version: 1,
        series: [
          {
            kind: 'keyword',
            keyword: 'mug',
            points: [{ observedAt: '2026-01-01T00:00:00.000Z', searchVolume: 1 }],
          },
        ],
      }),
    });
    expect(parsed.source).not.toHaveProperty('url');
  });

  it('rejects invalid calendar dates in CSV without producing points', () => {
    const parsed = parseTrendImport({
      format: 'csv',
      source: SOURCE,
      content: [
        'kind,keyword,market,observedAt,periodStart,periodEnd,searchVolume,trendIndex,value',
        'keyword,mug,US,2026-02-30T00:00:00.000Z,,,,120,',
        'keyword,mug,US,2026-02-30,,,,120,',
        'keyword,mug,US,02/30/2026,,,,120,',
      ].join('\n'),
    });
    expect(parsed.series).toHaveLength(0);
    expect(parsed.errors).toEqual([
      expect.objectContaining({ row: 2, field: 'observedAt' }),
      expect.objectContaining({ row: 3, field: 'observedAt' }),
      expect.objectContaining({ row: 4, field: 'observedAt' }),
    ]);
  });

  it('keeps valid JSON points when another point in the same series is invalid', () => {
    const parsed = parseTrendImport({
      format: 'json',
      source: SOURCE,
      content: JSON.stringify({
        version: 1,
        series: [
          {
            kind: 'keyword',
            keyword: 'Mug',
            marketId: 'us',
            points: [
              { observedAt: '2026-01-01T00:00:00.000Z', searchVolume: 120 },
              { observedAt: '2026-01-02T00:00:00.000Z' },
            ],
          },
        ],
      }),
    });
    expect(parsed.series).toHaveLength(1);
    expect(parsed.series[0]?.points).toHaveLength(1);
    expect(parsed.series[0]?.points[0]).toMatchObject({
      observedAt: '2026-01-01T00:00:00.000Z',
      searchVolume: 120,
    });
    expect(parsed.errors).toEqual([expect.objectContaining({ seriesIndex: 0, field: 'points.1' })]);
  });

  it('throws INVALID_INPUT for an empty JSON series', () => {
    expect(() =>
      parseTrendImport({
        format: 'json',
        source: SOURCE,
        content: JSON.stringify({ version: 1, series: [] }),
      }),
    ).toThrow(/INVALID_INPUT|series/i);
  });
});

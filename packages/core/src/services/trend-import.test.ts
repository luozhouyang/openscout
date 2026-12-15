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
});

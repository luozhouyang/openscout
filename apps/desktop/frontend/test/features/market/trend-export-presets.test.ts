import { describe, expect, it } from 'vitest';

import {
  convertGoogleTrendsCsv,
  convertKeywordPlannerCsv,
} from '../../../src/features/market/trend-export-presets';

describe('trend export presets', () => {
  it('maps Google Trends Date,value export to keyword trendIndex rows', () => {
    const result = convertGoogleTrendsCsv({
      keyword: 'ceramic mug',
      marketId: 'US',
      content: 'Week,mug\n2026-01-04,42\n2026-01-11,55\n',
    });
    expect(result.format).toBe('csv');
    expect(result.source).toMatchObject({ id: 'google-trends-export', type: 'third_party' });
    expect(result.content.split('\n')).toEqual([
      'kind,keyword,market,observedAt,periodStart,periodEnd,searchVolume,trendIndex,value',
      'keyword,"ceramic mug",US,2026-01-04T00:00:00.000Z,,,,"42",',
      'keyword,"ceramic mug",US,2026-01-11T00:00:00.000Z,,,,"55",',
    ]);
  });

  it('maps Keyword Planner keyword,volume export to searchVolume rows', () => {
    const result = convertKeywordPlannerCsv({
      sourceId: 'keyword-planner-export',
      observedAt: '2026-12-15T00:00:00.000Z',
      content: '"Keyword","Avg. monthly searches","Competition"\n"ceramic mug","1,200","Low"\n',
    });
    expect(result.content).toContain('keyword,"ceramic mug",,2026-12-15T00:00:00.000Z,,,"1200",,');
    expect(result.source).toMatchObject({ id: 'keyword-planner-export', type: 'third_party' });
  });

  it('handles BOM, CRLF and escaped quotes in Keyword Planner CSV output', () => {
    const result = convertKeywordPlannerCsv({
      sourceId: 'keyword-planner-export',
      observedAt: '2026-12-15',
      content:
        '\uFEFF"Keyword","Avg. monthly searches"\r\n"ceramic ""mug""","1,200"\r\n"tea mug","0"\r\n',
    });
    expect(result.content).toContain(
      'keyword,"ceramic ""mug""",,2026-12-15T00:00:00.000Z,,,"1200",,',
    );
    expect(result.content).toContain('keyword,"tea mug",,2026-12-15T00:00:00.000Z,,,"0",,');
  });

  it('rejects invalid calendar dates and invalid Keyword Planner volumes', () => {
    expect(() =>
      convertGoogleTrendsCsv({
        keyword: 'mug',
        content: 'Date,value\n2026-02-30,42\n',
      }),
    ).toThrow(/no valid date\/value rows/i);
    expect(() =>
      convertKeywordPlannerCsv({
        sourceId: 'keyword-planner-export',
        observedAt: '2026-12-15',
        content: 'Keyword,Avg. monthly searches\nmug,12.5\n',
      }),
    ).toThrow(/invalid monthly search volume/i);
    expect(() =>
      convertKeywordPlannerCsv({
        sourceId: 'keyword-planner-export',
        observedAt: '2026-12-15',
        content: 'Keyword,Avg. monthly searches\nmug,-1\n',
      }),
    ).toThrow(/invalid monthly search volume/i);
  });

  it('rejects unrecognized export headers', () => {
    expect(() =>
      convertKeywordPlannerCsv({
        sourceId: 'x',
        observedAt: '2026-12-15T00:00:00.000Z',
        content: 'foo,bar\n1,2',
      }),
    ).toThrow(/Keyword Planner CSV/i);
    expect(() => convertGoogleTrendsCsv({ keyword: 'mug', content: 'foo,bar\n1,2' })).toThrow(
      /Google Trends CSV/i,
    );
  });
});

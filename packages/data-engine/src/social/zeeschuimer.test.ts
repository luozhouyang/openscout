import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  parseZeeschuimerNdjson,
  ZEESCHUIMER_DEFAULT_MAX_LINE_BYTES,
  type ZeeschuimerParseFailure,
  type ZeeschuimerParseOptions,
  type ZeeschuimerParseResult,
  type ZeeschuimerParseSuccess,
} from './zeeschuimer.ts';

const fixtureDir = fileURLToPath(
  new URL('../../../../tests/fixtures/social/zeeschuimer/', import.meta.url),
);

async function readFixture(name: string): Promise<string> {
  return readFile(join(fixtureDir, name), 'utf8');
}

async function collect(
  input: string | AsyncIterable<string>,
  options: ZeeschuimerParseOptions = {},
): Promise<ZeeschuimerParseResult[]> {
  const results: ZeeschuimerParseResult[] = [];
  for await (const result of parseZeeschuimerNdjson(input, options)) {
    results.push(result);
  }
  return results;
}

function at(results: ZeeschuimerParseResult[], index: number): ZeeschuimerParseResult {
  const result = results[index];
  if (result === undefined) {
    throw new Error(`Missing parser result at index ${index}`);
  }
  return result;
}

function expectSuccess(result: ZeeschuimerParseResult): ZeeschuimerParseSuccess {
  if (!result.ok) {
    throw new Error(`Expected success, got ${result.code}: ${result.message}`);
  }
  return result;
}

function expectFailure(result: ZeeschuimerParseResult, line: number, code: string): void {
  expect(result.ok).toBe(false);
  expect(result.line).toBe(line);
  if (result.ok) {
    return;
  }
  expect(result.code).toBe(code);
}

async function* chunksOf(input: string, size: number): AsyncGenerator<string> {
  for (let index = 0; index < input.length; index += size) {
    yield input.slice(index, index + size);
  }
}

function failures(results: ZeeschuimerParseResult[]): ZeeschuimerParseFailure[] {
  return results.filter((result): result is ZeeschuimerParseFailure => !result.ok);
}

describe('parseZeeschuimerNdjson', () => {
  it('parses every line of a platform fixture and preserves duplicate observations', async () => {
    const content = await readFixture('tiktok.ndjson');
    const results = await collect(content);

    expect(results).toHaveLength(3);
    expect(results.map((result) => result.line)).toEqual([1, 2, 3]);

    const records = results.map((result) => expectSuccess(result).record);
    expect(records.map((record) => record.externalId)).toEqual([
      '7300000000000000001',
      '7300000000000000002',
      '7300000000000000001',
    ]);
    const first = records[0];
    const third = records[2];
    if (first === undefined || third === undefined) {
      throw new Error('Missing fixture records');
    }
    expect(third.externalId).toBe(first.externalId);
    expect(third.captureId).not.toBe(first.captureId);
    expect(third.provenance.capturedAt).not.toBe(first.provenance.capturedAt);
  });

  it('parses all four supported fixtures', async () => {
    for (const name of ['tiktok.ndjson', 'instagram.ndjson', 'x.ndjson', 'pinterest.ndjson']) {
      const results = await collect(await readFixture(name));
      expect(results).toHaveLength(3);
      expect(results.every((result) => result.ok)).toBe(true);
    }
  });

  it('reports malformed lines with exact 1-based line numbers and resumes', async () => {
    const results = await collect(await readFixture('malformed.ndjson'));

    expect(results).toHaveLength(5);
    expectFailure(at(results, 0), 1, 'INVALID_JSON');
    expectFailure(at(results, 1), 2, 'UNKNOWN_PLATFORM');
    expectFailure(at(results, 2), 3, 'MISSING_IMPORT_META');
    expectFailure(at(results, 3), 4, 'MISSING_EXTERNAL_ID');

    const success = expectSuccess(at(results, 4));
    expect(success.line).toBe(6);
    expect(success.record.externalId).toBe('7300000000000000009');
    expect(results.some((result) => result.line === 5)).toBe(false);
  });

  it('skips blank and whitespace-only lines without emitting results', async () => {
    expect(await collect('')).toEqual([]);
    expect(await collect('\n\n   \n\t\n')).toEqual([]);
  });

  it('counts blank lines when numbering physical lines', async () => {
    const content =
      '\n{bad json\n' +
      JSON.stringify({
        data: {
          id: '7300000000000000010',
          desc: 'Valid after blank and bad lines.',
          author: { id: 'tt-author-0010', uniqueId: 'demo_after_blank' },
        },
        __import_meta: {
          source_platform: 'tiktok',
          item_id: '7300000000000000010',
          timestamp_collected: 1765501700,
          source_platform_url: 'https://www.tiktok.com/@demo_after_blank/video/7300000000000000010',
        },
      });

    const results = await collect(content);
    expect(results).toHaveLength(2);
    expectFailure(at(results, 0), 2, 'INVALID_JSON');
    expect(expectSuccess(at(results, 1)).line).toBe(3);
  });

  it('produces identical results when the input is split into arbitrary chunks', async () => {
    const content = await readFixture('tiktok.ndjson');
    const whole = await collect(content);
    const chunked = await collect(chunksOf(content, 7));

    expect(chunked).toHaveLength(whole.length);
    for (let index = 0; index < whole.length; index += 1) {
      const left = at(whole, index);
      const right = at(chunked, index);
      expect(right.line).toBe(left.line);
      expect(right.ok).toBe(left.ok);
      if (left.ok && right.ok) {
        expect(right.record.captureId).toBe(left.record.captureId);
      }
    }
  });

  it('ignores a leading UTF-8 BOM and trailing carriage returns', async () => {
    const line = JSON.stringify({
      data: {
        id: '7300000000000000011',
        desc: 'BOM and CRLF.',
        author: { id: 'tt-author-0011', uniqueId: 'demo_crlf' },
      },
      __import_meta: {
        source_platform: 'tiktok',
        item_id: '7300000000000000011',
        timestamp_collected: 1765501800,
        source_platform_url: 'https://www.tiktok.com/@demo_crlf/video/7300000000000000011',
      },
    });
    const results = await collect(`\uFEFF${line}\r\n`);

    expect(results).toHaveLength(1);
    expect(expectSuccess(at(results, 0)).record.externalId).toBe('7300000000000000011');
  });

  it('skips over-long lines and resumes on the next line', async () => {
    const content = await readFixture('tiktok.ndjson');
    const validLine = content.split('\n')[0] ?? '';
    const longLine = JSON.stringify({ data: { id: 'x', padding: 'a'.repeat(3_000) } });

    const results = await collect(`${longLine}\n${validLine}\n`, { maxLineBytes: 2_000 });

    expect(results).toHaveLength(2);
    expectFailure(at(results, 0), 1, 'LINE_TOO_LONG');
    const success = expectSuccess(at(results, 1));
    expect(success.line).toBe(2);
    expect(success.record.externalId).toBe('7300000000000000001');
  });

  it('skips an over-long line that spans chunks before its newline', async () => {
    const content = await readFixture('tiktok.ndjson');
    const validLine = content.split('\n')[0] ?? '';
    const input = ['a'.repeat(2_500), 'more', '\n', validLine].join('');

    const results = await collect(chunksOf(input, 100), { maxLineBytes: 2_000 });
    expect(failures(results).map((result) => result.code)).toContain('LINE_TOO_LONG');
    const successes = results.filter((result): result is ZeeschuimerParseSuccess => result.ok);
    expect(successes).toHaveLength(1);
    expect(successes[0]?.line).toBe(2);
  });

  it('passes includeRaw through to mapped records', async () => {
    const results = await collect(await readFixture('pinterest.ndjson'), { includeRaw: true });
    const record = expectSuccess(at(results, 0)).record;

    expect(record.raw).toBeDefined();
    expect(JSON.stringify(record.raw)).not.toContain('__import_meta');
  });

  it('uses a bounded default line cap', () => {
    expect(ZEESCHUIMER_DEFAULT_MAX_LINE_BYTES).toBe(1_048_576);
  });
});

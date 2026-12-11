import type { SocialCaptureRecord } from '@product-scout/contracts';

import {
  mapZeeschuimerRecord,
  type ZeeschuimerErrorCode,
  type ZeeschuimerWarning,
} from './zeeschuimer-mappers.ts';

/** Default per-line byte cap. Over-long lines are reported and skipped. */
export const ZEESCHUIMER_DEFAULT_MAX_LINE_BYTES = 1_048_576;

export interface ZeeschuimerParseOptions {
  /** Per-line UTF-8 byte cap; defaults to {@link ZEESCHUIMER_DEFAULT_MAX_LINE_BYTES}. */
  maxLineBytes?: number;
  /** Keep a bounded platform payload on each record (never `__import_meta`). */
  includeRaw?: boolean;
  /** Override the serialized raw cap passed to the mapper. */
  maxRawChars?: number;
}

export interface ZeeschuimerParseSuccess {
  ok: true;
  record: SocialCaptureRecord;
  /** 1-based physical line number, counting blank lines. */
  line: number;
  warnings: ZeeschuimerWarning[];
}

export interface ZeeschuimerParseFailure {
  ok: false;
  /** 1-based physical line number, counting blank lines. */
  line: number;
  code: ZeeschuimerErrorCode;
  message: string;
}

export type ZeeschuimerParseResult = ZeeschuimerParseSuccess | ZeeschuimerParseFailure;

async function* singleChunk(input: string): AsyncGenerator<string> {
  yield input;
}

function toChunks(input: string | AsyncIterable<string>): AsyncIterable<string> {
  return typeof input === 'string' ? singleChunk(input) : input;
}

interface LineContext {
  maxLineBytes: number;
  includeRaw: boolean;
  maxRawChars?: number;
}

function* processLine(
  segment: string,
  line: number,
  context: LineContext,
): Generator<ZeeschuimerParseResult> {
  let text = segment;
  if (line === 1 && text.startsWith('\uFEFF')) {
    text = text.slice(1);
  }
  if (text.endsWith('\r')) {
    text = text.slice(0, -1);
  }

  if (text.trim().length === 0) {
    return;
  }

  if (Buffer.byteLength(text, 'utf8') > context.maxLineBytes) {
    yield {
      ok: false,
      line,
      code: 'LINE_TOO_LONG',
      message: `Line exceeds the ${context.maxLineBytes}-byte cap and was skipped`,
    };
    return;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    yield {
      ok: false,
      line,
      code: 'INVALID_JSON',
      message: 'Line is not valid JSON',
    };
    return;
  }

  const mapped = mapZeeschuimerRecord(raw, {
    ...(context.includeRaw ? { includeRaw: true } : {}),
    ...(context.maxRawChars === undefined ? {} : { maxRawChars: context.maxRawChars }),
  });

  if (!mapped.ok) {
    yield { ok: false, line, code: mapped.code, message: mapped.message };
    return;
  }

  yield { ok: true, record: mapped.record, line, warnings: mapped.warnings };
}

/**
 * Streams a Zeeschuimer NDJSON export and yields one result per non-blank
 * physical line.
 *
 * - Lines are split on `\n`, with a trailing `\r` and a leading UTF-8 BOM ignored.
 * - Blank/whitespace-only lines are skipped but still advance the line counter.
 * - A line over `maxLineBytes` produces `LINE_TOO_LONG` and is discarded without
 *   loading the rest of it into memory.
 * - `JSON.parse` errors produce `INVALID_JSON`; parsing resumes on the next line.
 *
 * The function never performs network I/O and does not read cookies, tokens or
 * browser storage.
 */
export async function* parseZeeschuimerNdjson(
  input: string | AsyncIterable<string>,
  options: ZeeschuimerParseOptions = {},
): AsyncGenerator<ZeeschuimerParseResult> {
  const context: LineContext = {
    maxLineBytes: options.maxLineBytes ?? ZEESCHUIMER_DEFAULT_MAX_LINE_BYTES,
    includeRaw: options.includeRaw === true,
    ...(options.maxRawChars === undefined ? {} : { maxRawChars: options.maxRawChars }),
  };

  let line = 1;
  let pending = '';
  let skippingLine = false;

  for await (const chunk of toChunks(input)) {
    pending += chunk;

    let newlineIndex = pending.indexOf('\n');
    while (newlineIndex !== -1) {
      const segment = pending.slice(0, newlineIndex);
      pending = pending.slice(newlineIndex + 1);

      if (skippingLine) {
        skippingLine = false;
      } else {
        yield* processLine(segment, line, context);
      }
      line += 1;

      newlineIndex = pending.indexOf('\n');
    }

    if (!skippingLine && Buffer.byteLength(pending, 'utf8') > context.maxLineBytes) {
      yield {
        ok: false,
        line,
        code: 'LINE_TOO_LONG',
        message: `Line exceeds the ${context.maxLineBytes}-byte cap and was skipped`,
      };
      skippingLine = true;
      pending = '';
    } else if (skippingLine) {
      pending = '';
    }
  }

  if (!skippingLine && pending.length > 0) {
    yield* processLine(pending, line, context);
  }
}

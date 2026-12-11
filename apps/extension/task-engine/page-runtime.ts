import type { AuthState } from '@product-scout/contracts';
import { AppError, type AppErrorCode } from '@product-scout/shared';

import type { ExtractPageInput, ExtractPageResult } from './dispatcher';

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Converts the content script's extraction reply into the runner contract.
 *
 * The content runtime may return the adapter's `ExtractionResult` directly
 * (`{ data, warnings, sourceUrl }`) or wrap it as `{ result: ... }`; both are
 * accepted so the background stays independent of adapter internals.
 */
export function toPageResult(value: unknown, input: ExtractPageInput): ExtractPageResult {
  const record = asRecord(value);

  // The content runtime reports failures with `ok:false` plus a stable code;
  // returning its empty records array would look like a successful empty page.
  if (record?.['ok'] === false) {
    const code =
      typeof record['errorCode'] === 'string' ? record['errorCode'] : 'EXTRACTION_FAILED';
    // Adapters distinguish captcha/access-denied pages with `reason` while
    // keeping the stable `EXTRACTION_FAILED` code. It must survive this
    // boundary so the background can set pacing cooldowns / requires-user.
    const reason = typeof record['reason'] === 'string' ? record['reason'] : undefined;
    throw new AppError(
      code as AppErrorCode,
      typeof record['message'] === 'string' ? record['message'] : 'Page extraction failed',
      {
        retryable: record['retryable'] === true,
        context: {
          pageIndex: input.pageIndex,
          url: input.url,
          ...(reason === undefined ? {} : { reason }),
        },
      },
    );
  }

  const nested = asRecord(record?.['result']) ?? asRecord(record?.['extraction']) ?? record;
  if (nested === undefined) {
    throw new AppError(
      'EXTRACTION_FAILED',
      'The content script returned no extraction result for the page',
      { retryable: true, context: { pageIndex: input.pageIndex, url: input.url } },
    );
  }

  const records = Array.isArray(nested['records'])
    ? nested['records']
    : Array.isArray(nested['data'])
      ? nested['data']
      : undefined;
  if (records === undefined) {
    throw new AppError(
      'EXTRACTION_FAILED',
      'The content script extraction result did not include a records array',
      { retryable: true, context: { pageIndex: input.pageIndex, url: input.url } },
    );
  }

  const warnings = Array.isArray(nested['warnings'])
    ? nested['warnings'].filter((warning): warning is string => typeof warning === 'string')
    : [];
  // Adapters may report the next batch as `nextCursor` (same-document scroll)
  // or `nextCheckpoint` (already-mapped cursors); either becomes the task
  // checkpoint. The wrapper is checked last so a nested result wins.
  const nextCheckpoint =
    typeof nested['nextCheckpoint'] === 'string'
      ? nested['nextCheckpoint']
      : typeof nested['nextCursor'] === 'string'
        ? nested['nextCursor']
        : typeof record?.['nextCheckpoint'] === 'string'
          ? record['nextCheckpoint']
          : typeof record?.['nextCursor'] === 'string'
            ? record['nextCursor']
            : undefined;
  const nextUrl =
    typeof nested['nextUrl'] === 'string'
      ? nested['nextUrl']
      : typeof record?.['nextUrl'] === 'string'
        ? record['nextUrl']
        : undefined;
  const done = nested['done'] === true || record?.['done'] === true;
  const pageUrl =
    typeof record?.['pageUrl'] === 'string'
      ? record['pageUrl']
      : typeof nested['sourceUrl'] === 'string'
        ? nested['sourceUrl']
        : typeof nested['pageUrl'] === 'string'
          ? nested['pageUrl']
          : input.url;
  const extractedAt = typeof nested['extractedAt'] === 'string' ? nested['extractedAt'] : undefined;
  const totalChunks = typeof nested['totalChunks'] === 'number' ? nested['totalChunks'] : undefined;
  const chunkIndex = typeof nested['chunkIndex'] === 'number' ? nested['chunkIndex'] : undefined;
  // The content script reports the detected page at the top level; the nested
  // extraction result is the fallback for runtimes that inline it.
  const pageRecord = asRecord(record?.['page']);
  const rawAuthState = pageRecord?.['authState'] ?? nested['authState'];
  const authState: AuthState | undefined =
    rawAuthState === 'authenticated' || rawAuthState === 'anonymous' || rawAuthState === 'unknown'
      ? rawAuthState
      : undefined;

  return {
    records,
    warnings,
    pageUrl,
    ...(nextCheckpoint === undefined ? {} : { nextCheckpoint }),
    ...(nextUrl === undefined ? {} : { nextUrl }),
    ...(extractedAt === undefined ? {} : { extractedAt }),
    ...(totalChunks === undefined ? {} : { totalChunks }),
    ...(chunkIndex === undefined ? {} : { chunkIndex }),
    ...(authState === undefined ? {} : { authState }),
    ...(done ? { done: true } : {}),
  };
}

/**
 * Stable identity for de-duplicating records within one task.
 *
 * Missing identity fields yield `undefined` so the caller keeps the record:
 * dropping an unidentifiable record would silently lose data, while keeping it
 * only risks a duplicate.
 */
export function recordIdentity(record: unknown): string | undefined {
  if (typeof record !== 'object' || record === null) {
    return undefined;
  }
  const value = record as Record<string, unknown>;
  const platform =
    typeof value['platform'] === 'string' ? value['platform'].trim().toLowerCase() : '';
  const externalId = typeof value['externalId'] === 'string' ? value['externalId'].trim() : '';
  return platform.length > 0 && externalId.length > 0 ? `${platform}:${externalId}` : undefined;
}

/** Params that change which page is shown; a redirect may not silently change them. */
const PAGINATION_PARAMS = new Set(['page', 'pg', 'p', 'offset', 'cursor', 'start']);

function normalizedPath(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

/**
 * Compares the requested navigation target with the URL the content script
 * actually reports.
 *
 * Redirects commonly add or drop tracking/query parameters, so the check is:
 * same origin + pathname, every requested query parameter preserved, and every
 * pagination-relevant parameter equal. That is the explicit redirect allowance;
 * a genuinely different document is rejected before extraction.
 */
export function isSameNavigationTarget(requested: string, actual: string): boolean {
  if (requested === actual) {
    return true;
  }

  let expected: URL;
  let observed: URL;
  try {
    expected = new URL(requested);
    observed = new URL(actual);
  } catch {
    return false;
  }

  if (
    expected.protocol !== observed.protocol ||
    expected.hostname.toLowerCase() !== observed.hostname.toLowerCase() ||
    normalizedPath(expected.pathname) !== normalizedPath(observed.pathname)
  ) {
    return false;
  }

  for (const [key, value] of expected.searchParams) {
    if (observed.searchParams.get(key) !== value) {
      return false;
    }
  }
  for (const key of PAGINATION_PARAMS) {
    if (expected.searchParams.get(key) !== observed.searchParams.get(key)) {
      return false;
    }
  }

  return true;
}

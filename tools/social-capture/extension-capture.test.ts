// @vitest-environment node
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chromium } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_EXTENSION_PROFILE_DIR,
  DEFAULT_OUT_DIR,
  DEFAULT_SCROLL_STEPS,
  DEFAULT_WAIT_MS,
  MAX_HOOK_MESSAGES,
  MAX_SCROLL_STEPS,
  SOCIAL_CAPTURE_DEV_TOKEN,
  SOCIAL_HOOK_CHANNEL,
  buildExtensionCaptureIndex,
  buildInitScriptContent,
  countEndpoints,
  dedupeHookCaptures,
  extensionCaptureDirectory,
  filterHookCaptures,
  formatExtensionCaptureSummary,
  hookBodyHash,
  isExtensionWorkerPresent,
  isPlatformResponseUrl,
  parseExtensionCaptureArgs,
  parseExtensionTarget,
  parseHookCaptureMessage,
  parseScrollSteps,
  readHookCaptures,
  redactUrlForDisplay,
  resolveExtensionDist,
  responseFileName,
  scrollJitterMs,
  serializeResponseFile,
} from './extension-capture.ts';
import { DEFAULT_LOGIN_TIMEOUT_MS, MAX_LOGIN_TIMEOUT_MS } from './record.ts';

/**
 * Unit coverage for the extension hook recorder. Browser behavior is limited to
 * the init-script collector; loading the real unpacked extension is a manual
 * headed check and is not part of this suite.
 */

const CAPTURED_AT = '2026-12-12T10:20:30.123Z';
const SEARCH_URL = 'https://www.youtube.com/results?search_query=ceramic+mug';
const SEARCH_ENDPOINT = 'https://www.youtube.com/youtubei/v1/search';
const BASE_ARGS = ['--platform', 'youtube', '--url', SEARCH_URL];

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function candidate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    url: SEARCH_ENDPOINT,
    status: 200,
    contentType: 'application/json; charset=utf-8',
    body: { query: 'ceramic mug' },
    pageUrl: SEARCH_URL,
    capturedAt: CAPTURED_AT,
    ...overrides,
  };
}

function parsed(overrides: Record<string, unknown> = {}) {
  const message = parseHookCaptureMessage({ ...candidate(), ...overrides });
  if (message === undefined) {
    throw new Error('test fixture did not parse');
  }
  return message;
}

describe('parseExtensionCaptureArgs', () => {
  it('keeps documented defaults', () => {
    expect(parseExtensionCaptureArgs(BASE_ARGS)).toEqual({
      platform: 'youtube',
      url: SEARCH_URL,
      loginTimeoutMs: DEFAULT_LOGIN_TIMEOUT_MS,
      waitMs: DEFAULT_WAIT_MS,
      scroll: DEFAULT_SCROLL_STEPS,
      headed: true,
    });
    expect(DEFAULT_WAIT_MS).toBe(15_000);
    expect(DEFAULT_SCROLL_STEPS).toBe(2);
    expect(MAX_SCROLL_STEPS).toBe(6);
    expect(DEFAULT_LOGIN_TIMEOUT_MS).toBe(300_000);
    expect(DEFAULT_OUT_DIR).toBe('.social-captures');
    expect(DEFAULT_EXTENSION_PROFILE_DIR).toBe('.social-captures/extension-profile');
  });

  it('parses every explicit option and trims paths and selectors', () => {
    expect(
      parseExtensionCaptureArgs([
        ...BASE_ARGS,
        '--profile',
        '  /tmp/extension-profile  ',
        '--out=/tmp/extension-captures',
        '--login-selector',
        '  [data-testid="avatar"]  ',
        '--login-timeout-ms',
        '600000',
        '--wait-ms',
        '2500',
        '--scroll',
        '6',
      ]),
    ).toEqual({
      platform: 'youtube',
      url: SEARCH_URL,
      profileDir: '/tmp/extension-profile',
      outDir: '/tmp/extension-captures',
      loginSelector: '[data-testid="avatar"]',
      loginTimeoutMs: 600_000,
      waitMs: 2_500,
      scroll: 6,
      headed: true,
    });
  });

  it('accepts zero wait and zero scroll', () => {
    expect(parseExtensionCaptureArgs([...BASE_ARGS, '--wait-ms=0', '--scroll=0'])).toMatchObject({
      waitMs: 0,
      scroll: 0,
    });
  });

  it('accepts the maximum login timeout and scroll', () => {
    expect(
      parseExtensionCaptureArgs([
        ...BASE_ARGS,
        '--login-selector',
        '#avatar',
        '--login-timeout-ms',
        String(MAX_LOGIN_TIMEOUT_MS),
        '--scroll',
        String(MAX_SCROLL_STEPS),
      ]),
    ).toMatchObject({ loginTimeoutMs: MAX_LOGIN_TIMEOUT_MS, scroll: MAX_SCROLL_STEPS });
  });

  it('rejects missing, unknown, duplicate and malformed arguments', () => {
    expect(() => parseExtensionCaptureArgs([])).toThrow(/--platform is required/);
    expect(() => parseExtensionCaptureArgs(['--platform', 'youtube'])).toThrow(/--url is required/);
    expect(() => parseExtensionCaptureArgs([...BASE_ARGS, '--cookie', 'secret'])).toThrow(
      /unknown option: --cookie/,
    );
    expect(() => parseExtensionCaptureArgs([...BASE_ARGS, '--channel', 'chrome'])).toThrow(
      /unknown option: --channel/,
    );
    expect(() => parseExtensionCaptureArgs([...BASE_ARGS, '--platform', 'youtube'])).toThrow(
      /--platform may be given only once/,
    );
    expect(() => parseExtensionCaptureArgs(['--platform', 'youtube', '--url'])).toThrow(
      /--url requires a value/,
    );
    expect(() => parseExtensionCaptureArgs(['--platform', 'myspace', '--url', SEARCH_URL])).toThrow(
      /unsupported platform: myspace/,
    );
    expect(() => parseExtensionCaptureArgs([...BASE_ARGS, '--scroll'])).toThrow(
      /--scroll requires a value/,
    );
    expect(() => parseExtensionCaptureArgs([...BASE_ARGS, 'stray'])).toThrow(
      /unexpected argument: stray/,
    );
  });

  it('rejects invalid waits, scrolls and login timeouts', () => {
    for (const value of ['-1', '1.5', 'abc', '']) {
      expect(() => parseExtensionCaptureArgs([...BASE_ARGS, `--wait-ms=${value}`])).toThrow(
        /--wait-ms must be a non-negative integer/,
      );
    }
    expect(() => parseExtensionCaptureArgs([...BASE_ARGS, '--wait-ms=9007199254740993'])).toThrow(
      /--wait-ms must be a non-negative integer/,
    );

    for (const value of ['-1', '7', '1.5', 'abc', '']) {
      expect(() => parseExtensionCaptureArgs([...BASE_ARGS, `--scroll=${value}`])).toThrow(
        /--scroll must be an integer between 0 and 6/,
      );
    }

    for (const value of ['0', '1800001', '1.5', 'abc', '']) {
      expect(() =>
        parseExtensionCaptureArgs([
          ...BASE_ARGS,
          '--login-selector',
          '#avatar',
          `--login-timeout-ms=${value}`,
        ]),
      ).toThrow(/--login-timeout-ms must be an integer between 1 and 1800000/);
    }

    expect(() => parseExtensionCaptureArgs([...BASE_ARGS, '--login-timeout-ms', '60000'])).toThrow(
      /--login-timeout-ms requires --login-selector/,
    );
    expect(() => parseExtensionCaptureArgs([...BASE_ARGS, '--login-selector='])).toThrow(
      /--login-selector must be a non-empty CSS selector/,
    );
    expect(() => parseExtensionCaptureArgs([...BASE_ARGS, '--profile='])).toThrow(
      /--profile must be a directory path/,
    );
    expect(() => parseExtensionCaptureArgs([...BASE_ARGS, '--out='])).toThrow(
      /--out must be a directory path/,
    );
  });

  it('rejects foreign hosts, non-http URLs and platform mismatches', () => {
    expect(() =>
      parseExtensionCaptureArgs(['--platform', 'youtube', '--url', 'https://example.com/watch']),
    ).toThrow(/--url is not a youtube page \(expected youtube\.com\)/);
    expect(() =>
      parseExtensionCaptureArgs([
        '--platform',
        'youtube',
        '--url',
        'https://www.tiktok.com/@creator/video/1',
      ]),
    ).toThrow(/--url is not a youtube page/);
    expect(() =>
      parseExtensionCaptureArgs(['--platform', 'youtube', '--url', 'file:///tmp/page.html']),
    ).toThrow(/--url must be http\(s\)/);
    expect(() =>
      parseExtensionCaptureArgs(['--platform', 'youtube', '--url', 'not a url']),
    ).toThrow(/--url must be an absolute http\(s\) URL/);
    expect(parseExtensionTarget('youtube', 'https://m.youtube.com/results?q=mug').hostname).toBe(
      'm.youtube.com',
    );
    expect(() => parseExtensionTarget('x', 'https://twitter.com/home')).toThrow(/not a x page/);
  });

  it('parses scroll helper values with the same bounds', () => {
    expect(parseScrollSteps(undefined)).toBe(DEFAULT_SCROLL_STEPS);
    expect(parseScrollSteps('0')).toBe(0);
    expect(parseScrollSteps('6')).toBe(6);
    expect(() => parseScrollSteps('7')).toThrow(/between 0 and 6/);
  });
});

describe('hook message validation and filtering', () => {
  it('accepts a well-formed hook message', () => {
    expect(parseHookCaptureMessage(candidate())).toEqual({
      url: new URL(SEARCH_ENDPOINT),
      status: 200,
      contentType: 'application/json; charset=utf-8',
      body: { query: 'ceramic mug' },
      pageUrl: SEARCH_URL,
      capturedAt: CAPTURED_AT,
    });
  });

  it('rejects forged or malformed fields', () => {
    const invalid = [
      null,
      'string',
      [],
      candidate({ url: 'not-a-url' }),
      candidate({ url: 'http://www.youtube.com/youtubei/v1/search' }),
      candidate({ status: 0 }),
      candidate({ status: 200.5 }),
      candidate({ contentType: '' }),
      candidate({ capturedAt: 'yesterday' }),
      candidate({ body: undefined }),
      candidate({ body: 1n }),
    ];
    for (const value of invalid) {
      expect(parseHookCaptureMessage(value)).toBeUndefined();
    }
  });

  it('keeps only the requested platform host and counts rejects', () => {
    const result = filterHookCaptures(
      [
        candidate(),
        candidate({ url: 'https://www.youtube.com/youtubei/v1/next' }),
        candidate({ url: 'https://example.com/api' }),
        candidate({ url: 'http://www.youtube.com/youtubei/v1/search' }),
        candidate({ status: 0 }),
        candidate({ body: undefined }),
        candidate({ capturedAt: 'not-a-date' }),
        'not-an-object',
      ],
      'youtube',
    );

    expect(result.received).toBe(8);
    expect(result.messages).toHaveLength(2);
    expect(result.wrongHost).toBe(1);
    expect(result.invalid).toBe(5);
    expect(result.messages.map((message) => message.url.pathname)).toEqual([
      '/youtubei/v1/search',
      '/youtubei/v1/next',
    ]);
  });

  it('matches platform hosts and their subdomains only', () => {
    expect(isPlatformResponseUrl(new URL('https://youtube.com/'), 'youtube')).toBe(true);
    expect(isPlatformResponseUrl(new URL('https://www.youtube.com/'), 'youtube')).toBe(true);
    expect(isPlatformResponseUrl(new URL('https://m.youtube.com/'), 'youtube')).toBe(true);
    expect(isPlatformResponseUrl(new URL('https://youtube.com.evil.test/'), 'youtube')).toBe(false);
    expect(isPlatformResponseUrl(new URL('http://www.youtube.com/'), 'youtube')).toBe(false);
    expect(isPlatformResponseUrl(new URL('https://www.youtube.com/'), 'x')).toBe(false);
    expect(isPlatformResponseUrl(new URL('https://x.com/i/api/graphql'), 'x')).toBe(true);
  });
});

describe('hook capture dedupe', () => {
  it('dedupes by url, status and body hash while preserving order', () => {
    const first = parsed();
    const duplicate = parsed();
    const otherBody = parsed({ body: { query: 'stoneware mug' } });
    const otherStatus = parsed({ status: 500 });
    const otherUrl = parsed({ url: 'https://www.youtube.com/youtubei/v1/next' });

    const result = dedupeHookCaptures([first, duplicate, otherBody, otherStatus, otherUrl]);

    expect(result.messages).toEqual([first, otherBody, otherStatus, otherUrl]);
    expect(result.duplicates).toBe(1);
  });

  it('hashes structurally equal bodies deterministically', () => {
    expect(hookBodyHash({ a: 1, b: [2, 3] })).toBe(hookBodyHash({ a: 1, b: [2, 3] }));
    expect(hookBodyHash({ a: 1 })).not.toBe(hookBodyHash({ a: 2 }));
    expect(hookBodyHash(1n)).toHaveLength(64);
  });
});

describe('output naming and index shape', () => {
  it('names response files with four digits', () => {
    expect(responseFileName(1)).toBe('0001.json');
    expect(responseFileName(42)).toBe('0042.json');
    expect(responseFileName(9999)).toBe('9999.json');
    for (const value of [0, -1, 10_000, 1.5, Number.NaN]) {
      expect(() => responseFileName(value)).toThrow(/between 1 and 9999/);
    }
  });

  it('builds a timestamped capture directory', () => {
    expect(extensionCaptureDirectory('/tmp/captures', 'youtube', new Date(CAPTURED_AT))).toBe(
      '/tmp/captures/youtube/2026-12-12T10-20-30-123Z',
    );
  });

  it('serializes only the documented response fields', () => {
    const serialized = serializeResponseFile(parsed());
    const payload = JSON.parse(serialized) as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(['url', 'status', 'contentType', 'capturedAt', 'body']);
    expect(serialized.endsWith('\n')).toBe(true);
    expect(serialized).not.toContain('cookie');
    expect(serialized).not.toContain('headers');
  });

  it('counts endpoint paths for the summary', () => {
    const messages = [
      parsed(),
      parsed(),
      parsed({ url: 'https://www.youtube.com/youtubei/v1/next' }),
      parsed({ url: 'https://www.youtube.com/' }),
    ];
    expect(countEndpoints(messages)).toEqual([
      { path: '/', count: 1 },
      { path: '/youtubei/v1/next', count: 1 },
      { path: '/youtubei/v1/search', count: 2 },
    ]);
  });

  it('builds a sanitizer-compatible index without headers or cookies', () => {
    const index = buildExtensionCaptureIndex({
      platform: 'youtube',
      requestedUrl: SEARCH_URL,
      finalUrl: 'https://www.youtube.com/results?search_query=ceramic+mug&sp=CAI%253D',
      startedAt: CAPTURED_AT,
      finishedAt: '2026-12-12T10:20:45.000Z',
      counters: { received: 3, invalid: 0, wrongHost: 0, duplicates: 1, captured: 1 },
      endpoints: [{ path: '/youtubei/v1/search', count: 1 }],
      warnings: ['  repeated  ', 'repeated', ''],
      responses: [
        {
          file: 'responses/0001.json',
          url: SEARCH_ENDPOINT,
          status: 200,
          contentType: 'application/json',
          capturedAt: CAPTURED_AT,
          bytes: 120,
          sha256: 'a'.repeat(64),
        },
      ],
    });

    expect(index).toMatchObject({
      version: 1,
      platform: 'youtube',
      sourceUrl: SEARCH_URL,
      responseCount: 1,
      counters: { received: 3, duplicates: 1, captured: 1 },
      warnings: ['repeated'],
    });
    expect(index.responses[0]?.file).toBe('responses/0001.json');
    expect(JSON.stringify(index)).not.toContain('cookie');
    expect(JSON.stringify(index)).not.toContain('headers');
  });

  it('redacts query strings and fragments when printing URLs', () => {
    expect(
      redactUrlForDisplay(
        'https://www.youtube.com/results?search_query=ceramic+mug&sp=abc#fragment',
      ),
    ).toBe('https://www.youtube.com/results');
    expect(redactUrlForDisplay('https://x.com/search?q=secret')).toBe('https://x.com/search');
    expect(redactUrlForDisplay('https://user:credential@example.com/path?token=secret#x')).toBe(
      'https://example.com/path',
    );
    expect(redactUrlForDisplay('not a url?secret=value')).toBe('not a url');
  });

  it('keeps raw URLs in the index but redacts the terminal summary', () => {
    const index = buildExtensionCaptureIndex({
      platform: 'youtube',
      requestedUrl: 'https://www.youtube.com/results?search_query=secret#fragment',
      finalUrl: 'https://www.youtube.com/watch?v=secret#fragment',
      startedAt: CAPTURED_AT,
      finishedAt: '2026-12-12T10:20:45.000Z',
      counters: { received: 0, invalid: 0, wrongHost: 0, duplicates: 0, captured: 0 },
      endpoints: [],
      warnings: [],
      responses: [],
    });
    const summary = formatExtensionCaptureSummary({
      captureDir: '/tmp/capture',
      profileDir: '/tmp/profile',
      index,
      counters: index.counters,
    });

    expect(index.sourceUrl).toContain('search_query=secret');
    expect(index.finalUrl).toContain('v=secret');
    expect(summary).toContain('url: https://www.youtube.com/results');
    expect(summary).toContain('final url: https://www.youtube.com/watch');
    expect(summary).not.toContain('search_query');
    expect(summary).not.toContain('v=secret');
    expect(summary).not.toContain('fragment');
  });
});

describe('extension worker presence', () => {
  it('requires an existing worker or one that appears during the wait', () => {
    expect(isExtensionWorkerPresent({ serviceWorkers: 1, appeared: false })).toBe(true);
    expect(isExtensionWorkerPresent({ serviceWorkers: 2, appeared: true })).toBe(true);
    expect(isExtensionWorkerPresent({ serviceWorkers: 0, appeared: true })).toBe(true);
    expect(isExtensionWorkerPresent({ serviceWorkers: 0, appeared: false })).toBe(false);
  });
});

describe('init script', () => {
  it('sets the development token and installs a bounded collector', () => {
    const script = buildInitScriptContent();
    expect(script).toContain(
      `__SOCIAL_CAPTURE_DEV__ = ${JSON.stringify(SOCIAL_CAPTURE_DEV_TOKEN)}`,
    );
    expect(script).toContain(JSON.stringify(SOCIAL_HOOK_CHANNEL));
    expect(script).toContain('__socialHookCaptured');
    expect(script).toContain(`captured.length >= ${MAX_HOOK_MESSAGES}`);
    expect(script).toContain('event.data');
    expect(buildInitScriptContent({ maxMessages: 3 })).toContain('captured.length >= 3');
  });

  it('rejects invalid collector options', () => {
    expect(() => buildInitScriptContent({ maxMessages: 0 })).toThrow(/positive integer/);
    expect(() => buildInitScriptContent({ maxMessages: 1.5 })).toThrow(/positive integer/);
    expect(() => buildInitScriptContent({ channel: '   ' })).toThrow(/non-empty/);
  });

  it('matches the extension hook channel', async () => {
    const source = await readFile(
      new URL('../../apps/extension/src/host/social/hook.ts', import.meta.url),
      'utf8',
    );
    const match = /export const SOCIAL_HOOK_CHANNEL = '([^']+)'/.exec(source);
    expect(match?.[1]).toBe(SOCIAL_HOOK_CHANNEL);
  });
});

describe('extension build discovery and scroll jitter', () => {
  it('fails clearly when the unpacked build is missing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'extension-capture-'));
    tempDirectories.push(root);
    expect(() => resolveExtensionDist(root)).toThrow(
      /extension build not found at .*apps\/extension\/dist\/chrome-mv3.*pnpm --filter @product-scout\/extension build/,
    );

    await mkdir(join(root, 'apps/extension/dist/chrome-mv3'), { recursive: true });
    await writeFile(join(root, 'apps/extension/dist/chrome-mv3/manifest.json'), '{}\n');
    expect(resolveExtensionDist(root)).toBe(join(root, 'apps/extension/dist/chrome-mv3'));
  });

  it('keeps jitter deterministic for tests', () => {
    expect(scrollJitterMs(() => 0)).toBe(2_000);
    expect(scrollJitterMs(() => 0.5)).toBe(3_500);
    expect(scrollJitterMs(() => 1)).toBe(5_000);
    expect(scrollJitterMs(() => Number.NaN)).toBe(2_000);
  });
});

const chromiumAvailable = existsSync(chromium.executablePath());

describe('hook collector browser behavior', () => {
  it.skipIf(!chromiumAvailable)(
    'sets the token and records only channel messages through the init script',
    async () => {
      const browser = await chromium.launch({ headless: true });
      try {
        const context = await browser.newContext();
        await context.addInitScript({ content: buildInitScriptContent() });
        const page = await context.newPage();

        try {
          await page.goto(
            `data:text/html,${encodeURIComponent('<!doctype html><html><body>collector</body></html>')}`,
          );

          await page.evaluate((channel) => {
            const scope = globalThis as unknown as {
              postMessage?: (message: unknown, targetOrigin: string) => void;
            };
            const base = {
              url: 'https://www.youtube.com/youtubei/v1/search',
              status: 200,
              contentType: 'application/json',
              body: { ok: true },
              pageUrl: 'https://www.youtube.com/results?search_query=ceramic+mug',
              capturedAt: '2026-12-12T10:20:30.123Z',
            };
            scope.postMessage?.({ channel, ...base }, '*');
            scope.postMessage?.({ channel: 'product-scout.other', ...base }, '*');
          }, SOCIAL_HOOK_CHANNEL);

          await page.waitForFunction(() => {
            const captured = (globalThis as { __socialHookCaptured?: unknown })
              .__socialHookCaptured;
            return Array.isArray(captured) && captured.length === 1;
          });

          const token = await page.evaluate(
            (): unknown =>
              (globalThis as { __SOCIAL_CAPTURE_DEV__?: unknown }).__SOCIAL_CAPTURE_DEV__,
          );
          expect(token).toBe(SOCIAL_CAPTURE_DEV_TOKEN);

          const captured = await readHookCaptures(page);
          expect(captured).toHaveLength(1);
          const filtered = filterHookCaptures(captured, 'youtube');
          expect(filtered.messages).toHaveLength(1);
          expect(filtered.messages[0]?.url.pathname).toBe('/youtubei/v1/search');
          expect(filtered.messages[0]?.body).toEqual({ ok: true });
        } finally {
          await context.close();
        }
      } finally {
        await browser.close();
      }
    },
    30_000,
  );
});

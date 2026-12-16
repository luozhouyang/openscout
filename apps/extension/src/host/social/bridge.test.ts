import { describe, expect, it } from 'vitest';

import {
  isSocialCaptureStop,
  parseHookMessage,
  parseSocialCaptureArm,
  SOCIAL_CAPTURE_ARM_MESSAGE,
  SOCIAL_CAPTURE_STOP_MESSAGE,
  SOCIAL_HOOK_MAX_BODY_BYTES,
  type HookMessageEvent,
} from './bridge.ts';
import { SOCIAL_HOOK_CHANNEL } from './hook.ts';

const PAGE_URL = new URL('https://www.reddit.com/r/mugs/');
const ORIGIN = PAGE_URL.origin;
const CAPTURED_AT = '2026-12-12T10:00:00.000Z';
const RESPONSE_URL = 'https://www.reddit.com/api/posts?sort=new';

// A window proxy is opaque to the validator; only identity matters.
const SOURCE = {} as unknown as MessageEvent['source'];
const OTHER_SOURCE = {} as unknown as MessageEvent['source'];

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    channel: SOCIAL_HOOK_CHANNEL,
    url: RESPONSE_URL,
    status: 200,
    contentType: 'application/json; charset=utf-8',
    body: { items: [] },
    pageUrl: PAGE_URL.href,
    capturedAt: CAPTURED_AT,
    ...overrides,
  };
}

function event(
  data: unknown = payload(),
  source: MessageEvent['source'] = SOURCE,
  origin: string = ORIGIN,
): HookMessageEvent {
  return { source, origin, data };
}

describe('parseHookMessage source and origin', () => {
  it('accepts a same-window, same-origin hook message', () => {
    const message = parseHookMessage(event(), PAGE_URL, SOURCE);

    expect(message).toBeDefined();
    expect(message?.url.href).toBe(RESPONSE_URL);
    expect(message?.status).toBe(200);
    expect(message?.contentType).toBe('application/json; charset=utf-8');
    expect(message?.source).toBe('network');
    expect(message?.body).toEqual({ items: [] });
    expect(message?.capturedAt).toBe(CAPTURED_AT);
  });

  it('defaults the expected source to the current window', () => {
    const message = parseHookMessage({ source: window, origin: ORIGIN, data: payload() }, PAGE_URL);

    expect(message).toBeDefined();
  });

  it('rejects another source, a null source and a missing expected source', () => {
    expect(parseHookMessage(event(payload(), OTHER_SOURCE), PAGE_URL, SOURCE)).toBeUndefined();
    expect(parseHookMessage(event(payload(), null), PAGE_URL, SOURCE)).toBeUndefined();
    expect(parseHookMessage(event(), PAGE_URL, undefined)).toBeUndefined();
    expect(parseHookMessage(event(), PAGE_URL, {})).toBeUndefined();
  });

  it.each([
    ['another host', 'https://evil.test'],
    ['the same host over http', 'http://www.reddit.com'],
    ['a different port', 'https://www.reddit.com:444'],
    ['a subdomain', 'https://old.reddit.com'],
    ['an empty origin', ''],
  ])('rejects an event from %s', (_label, origin) => {
    expect(parseHookMessage(event(payload(), SOURCE, origin), PAGE_URL, SOURCE)).toBeUndefined();
  });

  it('never throws when the page URL is not a URL', () => {
    expect(parseHookMessage(event(), undefined as unknown as URL, SOURCE)).toBeUndefined();
  });
});

describe('parseHookMessage observation source', () => {
  it('accepts embedded and DOM snapshots and rejects unknown sources', () => {
    for (const source of ['embedded', 'dom'] as const) {
      const message = parseHookMessage(event(payload({ source })), PAGE_URL, SOURCE);
      expect(message?.source).toBe(source);
    }
    expect(parseHookMessage(event(payload({ source: 'network' })), PAGE_URL, SOURCE)?.source).toBe(
      'network',
    );
    expect(
      parseHookMessage(event(payload({ source: 'screen' })), PAGE_URL, SOURCE),
    ).toBeUndefined();
    expect(parseHookMessage(event(payload({ source: null })), PAGE_URL, SOURCE)).toBeUndefined();
  });
});

describe('parseHookMessage payload shape', () => {
  it.each([
    ['null', null],
    ['an array', []],
    ['a string', 'product-scout.social.v1'],
    ['a number', 1],
  ])('rejects %s as the message data', (_label, data) => {
    expect(parseHookMessage(event(data), PAGE_URL, SOURCE)).toBeUndefined();
  });

  it.each([
    ['a foreign channel', 'product-scout.social.v2'],
    ['a missing channel', undefined],
  ])('rejects %s', (_label, channel) => {
    expect(parseHookMessage(event(payload({ channel })), PAGE_URL, SOURCE)).toBeUndefined();
  });

  it('rejects a throwing payload getter instead of propagating it', () => {
    const hostile = {
      get channel(): string {
        throw new Error('forged getter');
      },
    };

    expect(parseHookMessage(event(hostile), PAGE_URL, SOURCE)).toBeUndefined();
  });

  it.each([
    ['unparseable', 'not a url'],
    ['http', 'http://www.reddit.com/api/posts'],
    ['javascript', 'javascript:alert(1)'],
    ['data', 'data:application/json,{}'],
    ['empty', ''],
    ['not a string', 42],
    ['missing', undefined],
  ])('rejects a %s response URL', (_label, url) => {
    expect(parseHookMessage(event(payload({ url })), PAGE_URL, SOURCE)).toBeUndefined();
  });

  it('accepts a null body but rejects an undefined or unserializable body', () => {
    expect(parseHookMessage(event(payload({ body: null })), PAGE_URL, SOURCE)).toBeDefined();
    expect(parseHookMessage(event(payload({ body: undefined })), PAGE_URL, SOURCE)).toBeUndefined();
    expect(
      parseHookMessage(event(payload({ body: () => undefined })), PAGE_URL, SOURCE),
    ).toBeUndefined();

    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(parseHookMessage(event(payload({ body: circular })), PAGE_URL, SOURCE)).toBeUndefined();
  });

  it('accepts a body at the 5 MiB cap and rejects one byte more', () => {
    // JSON.stringify wraps a string body in two quote bytes.
    const exact = 'x'.repeat(SOCIAL_HOOK_MAX_BODY_BYTES - 2);
    const over = 'x'.repeat(SOCIAL_HOOK_MAX_BODY_BYTES - 1);

    expect(parseHookMessage(event(payload({ body: exact })), PAGE_URL, SOURCE)).toBeDefined();
    expect(parseHookMessage(event(payload({ body: over })), PAGE_URL, SOURCE)).toBeUndefined();
  });

  it('measures the cap in UTF-8 bytes, not UTF-16 code units', () => {
    const half = (SOCIAL_HOOK_MAX_BODY_BYTES - 2) / 2;
    const exact = 'é'.repeat(half);
    const over = 'é'.repeat(half + 1);

    expect(parseHookMessage(event(payload({ body: exact })), PAGE_URL, SOURCE)).toBeDefined();
    expect(parseHookMessage(event(payload({ body: over })), PAGE_URL, SOURCE)).toBeUndefined();
  });

  it.each([
    ['a date without a time', '2026-12-12'],
    ['a timestamp without an offset', '2026-12-12T10:00:00'],
    ['a non-date string', 'yesterday'],
    ['a number', 1_766_000_000_000],
    ['missing', undefined],
  ])('rejects %s as capturedAt', (_label, capturedAt) => {
    expect(parseHookMessage(event(payload({ capturedAt })), PAGE_URL, SOURCE)).toBeUndefined();
  });

  it.each([
    ['a fraction', 200.5],
    ['a string', '200'],
    ['below the HTTP range', 99],
    ['above the HTTP range', 600],
    ['null', null],
    ['missing', undefined],
  ])('rejects %s as status', (_label, status) => {
    expect(parseHookMessage(event(payload({ status })), PAGE_URL, SOURCE)).toBeUndefined();
  });

  it.each([
    ['an empty string', ''],
    ['a number', 200],
    ['null', null],
    ['missing', undefined],
  ])('rejects %s as contentType', (_label, contentType) => {
    expect(parseHookMessage(event(payload({ contentType })), PAGE_URL, SOURCE)).toBeUndefined();
  });
});

describe('parseSocialCaptureArm', () => {
  it('parses a task arm with depth and subject', () => {
    const arm = parseSocialCaptureArm({
      type: SOCIAL_CAPTURE_ARM_MESSAGE,
      taskId: 'task-1',
      depth: 'posts_metrics_comments',
      subject: { type: 'keyword', id: 'keyword-1' },
    });

    expect(arm).toEqual({
      taskId: 'task-1',
      depth: 'posts_metrics_comments',
      subject: { type: 'keyword', id: 'keyword-1' },
    });
  });

  it('parses a session arm without a task id', () => {
    expect(
      parseSocialCaptureArm({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        sessionId: 'session-1',
      }),
    ).toEqual({ sessionId: 'session-1' });
  });

  it.each([
    ['another type', { type: 'social.capture.stop' }],
    ['no object', null],
    ['both ids', { type: SOCIAL_CAPTURE_ARM_MESSAGE, taskId: 't', sessionId: 's' }],
    ['an empty task id', { type: SOCIAL_CAPTURE_ARM_MESSAGE, taskId: '' }],
    ['an empty session id', { type: SOCIAL_CAPTURE_ARM_MESSAGE, sessionId: '' }],
    ['an unknown depth', { type: SOCIAL_CAPTURE_ARM_MESSAGE, depth: 'everything' }],
    [
      'an unknown subject type',
      { type: SOCIAL_CAPTURE_ARM_MESSAGE, subject: { type: 'planet', id: 'p-1' } },
    ],
    [
      'an empty subject id',
      { type: SOCIAL_CAPTURE_ARM_MESSAGE, subject: { type: 'listing', id: '' } },
    ],
  ])('rejects %s', (_label, message) => {
    expect(parseSocialCaptureArm(message)).toBeUndefined();
  });
});

describe('isSocialCaptureStop', () => {
  it('recognizes only a stop message', () => {
    expect(isSocialCaptureStop({ type: SOCIAL_CAPTURE_STOP_MESSAGE })).toBe(true);
    expect(isSocialCaptureStop({ type: SOCIAL_CAPTURE_ARM_MESSAGE })).toBe(false);
    expect(isSocialCaptureStop({})).toBe(false);
    expect(isSocialCaptureStop(null)).toBe(false);
    expect(isSocialCaptureStop('social.capture.stop')).toBe(false);
  });
});

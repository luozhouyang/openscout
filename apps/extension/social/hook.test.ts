/* eslint-disable typescript/unbound-method -- tests compare and stringify method identity */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSocialHook, SOCIAL_HOOK_CHANNEL, type SocialHookMessage } from './hook.ts';

const PAGE_URL = 'https://www.reddit.com/r/mugs/';
const PAGE_ORIGIN = 'https://www.reddit.com';
const FIVE_MIB = 5 * 1024 * 1024;
const PARTIAL_CONTENT_TYPE = 'text/vnd.reddit.partial+html; charset=utf-8';
const PARTIAL_HTML =
  '<div data-testid="search-post-with-content-preview"><a data-testid="post-title">mug</a></div>';

/** A valid JSON document whose UTF-8 length is exactly `bytes` (ASCII only). */
function jsonOfSize(bytes: number): string {
  const prefix = '{"data":"';
  const suffix = '"}';
  return prefix + 'x'.repeat(bytes - prefix.length - suffix.length) + suffix;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface FakeResponseConfig {
  text: string;
  status?: number;
  type?: string;
  contentType?: string | null;
  contentLength?: string | null;
  cloneError?: boolean;
  readError?: boolean;
}

class FakeResponse {
  readonly status: number;
  readonly type: string;
  readonly headers: { get(name: string): string | null };
  readonly config: FakeResponseConfig;
  cloneCount = 0;

  constructor(config: FakeResponseConfig) {
    this.config = config;
    this.status = config.status ?? 200;
    this.type = config.type ?? 'basic';
    const headers: Record<string, string> = {};
    if (config.contentType !== null) {
      headers['content-type'] = config.contentType ?? 'application/json; charset=utf-8';
    }
    if (config.contentLength !== undefined && config.contentLength !== null) {
      headers['content-length'] = config.contentLength;
    }
    this.headers = {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
    };
  }

  clone(): FakeResponse {
    this.cloneCount += 1;
    if (this.config.cloneError === true) {
      throw new Error('clone failed');
    }
    return new FakeResponse(this.config);
  }

  async text(): Promise<string> {
    if (this.config.readError === true) {
      throw new Error('read failed');
    }
    return this.config.text;
  }

  async json(): Promise<unknown> {
    return JSON.parse(await this.text()) as unknown;
  }
}

function makeResponse(config: {
  body?: unknown;
  text?: string;
  status?: number;
  type?: string;
  contentType?: string | null;
  contentLength?: string | null;
  cloneError?: boolean;
  readError?: boolean;
}): FakeResponse {
  return new FakeResponse({
    text: config.text ?? JSON.stringify(config.body ?? {}),
    ...(config.status === undefined ? {} : { status: config.status }),
    ...(config.type === undefined ? {} : { type: config.type }),
    ...(config.contentType === undefined ? {} : { contentType: config.contentType }),
    ...(config.contentLength === undefined ? {} : { contentLength: config.contentLength }),
    ...(config.cloneError === undefined ? {} : { cloneError: config.cloneError }),
    ...(config.readError === undefined ? {} : { readError: config.readError }),
  });
}

type XhrListener = () => void;

class FakeXhr {
  status = 200;
  responseType: XMLHttpRequestResponseType = '';
  responseURL = '';
  response: unknown = null;
  responseTextReads = 0;
  removalCount = 0;

  private textValue = '';
  private readonly listeners = new Map<string, Set<XhrListener>>();
  private readonly headers = new Map<string, string>();

  get responseText(): string {
    this.responseTextReads += 1;
    return this.textValue;
  }

  set responseText(value: string) {
    this.textValue = value;
  }

  open(_method: string, _url: string | URL): void {}

  send(): void {}

  addEventListener(type: string, listener: XhrListener): void {
    let listeners = this.listeners.get(type);
    if (listeners === undefined) {
      listeners = new Set();
      this.listeners.set(type, listeners);
    }
    listeners.add(listener);
  }

  removeEventListener(type: string, listener: XhrListener): void {
    this.removalCount += 1;
    this.listeners.get(type)?.delete(listener);
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  getResponseHeader(name: string): string | null {
    return this.headers.get(name.toLowerCase()) ?? null;
  }

  respond(init: {
    status?: number;
    contentType?: string | null;
    contentLength?: string | null;
    text?: string;
    json?: unknown;
    responseType?: XMLHttpRequestResponseType;
    responseUrl?: string;
  }): void {
    this.status = init.status ?? 200;
    if (init.responseType !== undefined) {
      this.responseType = init.responseType;
    }
    if (init.contentType !== null) {
      this.headers.set('content-type', init.contentType ?? 'application/json; charset=utf-8');
    }
    if (init.contentLength !== undefined && init.contentLength !== null) {
      this.headers.set('content-length', init.contentLength);
    }
    if (init.responseUrl !== undefined) {
      this.responseURL = init.responseUrl;
    }
    if (init.json !== undefined) {
      this.response = init.json;
      this.textValue = JSON.stringify(init.json);
    }
    if (init.text !== undefined) {
      this.textValue = init.text;
    }
    for (const listener of this.listeners.get('load') ?? []) {
      listener();
    }
  }

  fail(type: 'error' | 'abort' | 'timeout'): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener();
    }
  }
}

type HookWindow = Window & typeof globalThis;

function fakeTarget(fetchImpl: FetchLike): HookWindow {
  return {
    fetch: fetchImpl,
    XMLHttpRequest: FakeXhr,
    location: { href: PAGE_URL, origin: PAGE_ORIGIN },
    postMessage: vi.fn(),
  } as unknown as HookWindow;
}

function newXhr(target: HookWindow): FakeXhr {
  return new (target.XMLHttpRequest as unknown as typeof FakeXhr)();
}

function fakeInheritedTarget(fetchImpl: FetchLike): {
  target: HookWindow;
  prototype: { fetch: FetchLike; XMLHttpRequest: typeof FakeXhr };
} {
  const prototype = { fetch: fetchImpl, XMLHttpRequest: FakeXhr };
  const target = Object.assign(Object.create(prototype), {
    location: { href: PAGE_URL, origin: PAGE_ORIGIN },
    postMessage: vi.fn(),
  }) as unknown as HookWindow;
  return { target, prototype };
}

function requestPath(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.pathname;
  }
  return new URL(input.url).pathname;
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

function messages(posted: unknown[]): SocialHookMessage[] {
  return posted as SocialHookMessage[];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('native-looking instrumentation', () => {
  it('patches fetch as a proxy on its descriptor owner', async () => {
    const originalFetch = vi.fn(() =>
      Promise.resolve(makeResponse({ body: { ok: true } }) as unknown as Response),
    );
    const target = fakeTarget(originalFetch);
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    try {
      expect(Object.hasOwn(target, 'fetch')).toBe(true);
      const installed = target.fetch as unknown as { name: string; length: number };
      expect(Function.prototype.toString.call(target.fetch)).toContain('[native code]');
      expect(installed.name).toBe(originalFetch.name);
      expect(installed.length).toBe(originalFetch.length);
      // The descriptor flags survive the in-place replacement.
      const descriptor = Object.getOwnPropertyDescriptor(target, 'fetch');
      expect(descriptor).toMatchObject({ enumerable: true, writable: true, configurable: true });

      await target.fetch('/api/posts');
      await flush();
      expect(posted).toHaveLength(1);
    } finally {
      hook.dispose();
    }

    expect(target.fetch).toBe(originalFetch);
  });

  it('patches an inherited fetch without adding an own property', async () => {
    const originalFetch = vi.fn(() =>
      Promise.resolve(makeResponse({ body: { ok: true } }) as unknown as Response),
    );
    const { target, prototype } = fakeInheritedTarget(originalFetch);
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    try {
      expect(Object.hasOwn(target, 'fetch')).toBe(false);
      expect(prototype.fetch).not.toBe(originalFetch);
      await target.fetch('/api/posts');
      await flush();
      expect(posted).toHaveLength(1);
      expect(Object.hasOwn(target, 'fetch')).toBe(false);
    } finally {
      hook.dispose();
    }

    expect(prototype.fetch).toBe(originalFetch);
    expect(Object.hasOwn(target, 'fetch')).toBe(false);
  });

  it('preserves a non-enumerable fetch descriptor', async () => {
    const originalFetch = vi.fn(() =>
      Promise.resolve(makeResponse({ body: { ok: true } }) as unknown as Response),
    );
    const target = fakeTarget(vi.fn());
    Object.defineProperty(target, 'fetch', {
      value: originalFetch,
      writable: true,
      enumerable: false,
      configurable: true,
    });
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    try {
      expect(Object.getOwnPropertyDescriptor(target, 'fetch')).toMatchObject({
        enumerable: false,
        writable: true,
        configurable: true,
      });
      expect(Function.prototype.toString.call(target.fetch)).toContain('[native code]');
      await target.fetch('/api/posts');
      await flush();
      expect(posted).toHaveLength(1);
    } finally {
      hook.dispose();
    }

    expect(Object.getOwnPropertyDescriptor(target, 'fetch')).toMatchObject({
      value: originalFetch,
      enumerable: false,
      writable: true,
      configurable: true,
    });
  });

  it('propagates a synchronous fetch throw without observing', () => {
    const target = fakeTarget(
      vi.fn(() => {
        throw new Error('sync boom');
      }),
    );
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    try {
      expect(() => target.fetch('/api/posts')).toThrow('sync boom');
      expect(posted).toHaveLength(0);
    } finally {
      hook.dispose();
    }
  });

  it('skips a hostile fetch getter and still hooks XHR', async () => {
    const target = {
      get fetch(): never {
        throw new Error('fetch getter must not escape');
      },
      XMLHttpRequest: FakeXhr,
      location: { href: PAGE_URL, origin: PAGE_ORIGIN },
      postMessage: vi.fn(),
    } as unknown as HookWindow;
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    try {
      const xhr = newXhr(target);
      xhr.open('GET', '/api/comments');
      xhr.send();
      xhr.respond({ json: { comments: [] } });
      await flush();
      expect(posted).toHaveLength(1);
    } finally {
      hook.dispose();
    }
  });

  it('skips a hostile XMLHttpRequest getter and still hooks fetch', async () => {
    const target = {
      fetch: vi.fn(() =>
        Promise.resolve(makeResponse({ body: { ok: true } }) as unknown as Response),
      ),
      get XMLHttpRequest(): never {
        throw new Error('XHR getter must not escape');
      },
      location: { href: PAGE_URL, origin: PAGE_ORIGIN },
      postMessage: vi.fn(),
    } as unknown as HookWindow;
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    try {
      await target.fetch('/api/posts');
      await flush();
      expect(posted).toHaveLength(1);
    } finally {
      hook.dispose();
    }
  });

  it('proxies XHR methods on the prototype and restores them on dispose', async () => {
    const target = fakeTarget(vi.fn());
    const originalOpen = FakeXhr.prototype.open;
    const originalSend = FakeXhr.prototype.send;
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    try {
      expect(Object.hasOwn(target, 'XMLHttpRequest')).toBe(true);
      expect(target.XMLHttpRequest).not.toBe(FakeXhr as unknown as typeof XMLHttpRequest);
      expect(FakeXhr.prototype.open).not.toBe(originalOpen);
      expect(FakeXhr.prototype.send).not.toBe(originalSend);
      expect(newXhr(target).constructor).toBe(target.XMLHttpRequest);

      const xhr = newXhr(target);
      expect(Object.hasOwn(xhr, 'open')).toBe(false);
      expect(Object.hasOwn(xhr, 'send')).toBe(false);
      expect(Function.prototype.toString.call(xhr.open)).toContain('[native code]');
      expect(Function.prototype.toString.call(xhr.send)).toContain('[native code]');
      const open = xhr.open as unknown as { name: string; length: number };
      const send = xhr.send as unknown as { name: string; length: number };
      expect(open.name).toBe(originalOpen.name);
      expect(open.length).toBe(originalOpen.length);
      expect(send.name).toBe(originalSend.name);
      expect(send.length).toBe(originalSend.length);

      xhr.open('GET', '/api/comments');
      xhr.send();
      xhr.respond({ json: { comments: [] } });
      await flush();
      expect(posted).toHaveLength(1);
    } finally {
      hook.dispose();
    }

    expect(FakeXhr.prototype.open).toBe(originalOpen);
    expect(FakeXhr.prototype.send).toBe(originalSend);
    expect(newXhr(target).constructor).toBe(FakeXhr);
    expect(target.XMLHttpRequest).toBe(FakeXhr as unknown as typeof XMLHttpRequest);
  });
});

describe('createSocialHook fetch observation', () => {
  it('observes an allowed JSON fetch without changing its result', async () => {
    const response = makeResponse({ body: { items: [] } });
    const promise = Promise.resolve(response as unknown as Response);
    const target = fakeTarget(vi.fn(() => promise));
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
      now: () => '2026-12-12T00:00:00.000Z',
    });

    const returned = target.fetch('/api/posts');
    expect(returned).toBe(promise);
    await expect(returned).resolves.toBe(response as unknown as Response);

    await flush();

    expect(messages(posted)).toEqual([
      {
        channel: SOCIAL_HOOK_CHANNEL,
        url: 'https://www.reddit.com/api/posts',
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: { items: [] },
        pageUrl: PAGE_URL,
        capturedAt: '2026-12-12T00:00:00.000Z',
      },
    ]);
    expect(await (response as FakeResponse).clone().json()).toEqual({ items: [] });
    expect(hook.observedCount()).toBe(1);
    hook.dispose();
  });

  it('observes an allowlisted Reddit HTML partial as a string body', async () => {
    const response = makeResponse({ text: PARTIAL_HTML, contentType: PARTIAL_CONTENT_TYPE });
    const target = fakeTarget(vi.fn(() => Promise.resolve(response as unknown as Response)));
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: (url) => url.pathname === '/svc/shreddit/search/',
      post: (message) => posted.push(message),
      now: () => '2026-12-12T00:00:00.000Z',
    });

    await target.fetch('/svc/shreddit/search/?q=ceramic+mug&type=posts');
    await flush();

    expect(messages(posted)).toEqual([
      {
        channel: SOCIAL_HOOK_CHANNEL,
        url: 'https://www.reddit.com/svc/shreddit/search/?q=ceramic+mug&type=posts',
        status: 200,
        contentType: PARTIAL_CONTENT_TYPE,
        body: PARTIAL_HTML,
        pageUrl: PAGE_URL,
        capturedAt: '2026-12-12T00:00:00.000Z',
      },
    ]);
    expect(hook.observedCount()).toBe(1);
    hook.dispose();
  });

  it('accepts Instagram GraphQL served as text/javascript', async () => {
    const gqlBody = { data: { search: { edges: [] } } };
    const target = fakeTarget(
      vi.fn(() =>
        Promise.resolve(
          makeResponse({
            body: gqlBody,
            contentType: 'text/javascript; charset=utf-8',
          }) as unknown as Response,
        ),
      ),
    );
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
      now: () => '2026-12-12T00:00:00.000Z',
    });

    await target.fetch('https://www.instagram.com/api/graphql');
    await flush();

    expect(messages(posted)).toEqual([
      {
        channel: SOCIAL_HOOK_CHANNEL,
        url: 'https://www.instagram.com/api/graphql',
        status: 200,
        contentType: 'text/javascript; charset=utf-8',
        body: gqlBody,
        pageUrl: PAGE_URL,
        capturedAt: '2026-12-12T00:00:00.000Z',
      },
    ]);
    expect(hook.observedCount()).toBe(1);
    hook.dispose();
  });

  it('ignores text/javascript outside the exact Instagram GraphQL path', async () => {
    const target = fakeTarget(
      vi.fn(() =>
        Promise.resolve(
          makeResponse({
            body: { data: {} },
            contentType: 'text/javascript; charset=utf-8',
          }) as unknown as Response,
        ),
      ),
    );
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    await target.fetch('https://www.instagram.com/graphql/query');
    await target.fetch('https://www.instagram.com/api/graphql/extra');
    await flush();

    expect(posted).toHaveLength(0);
    expect(hook.observedCount()).toBe(0);
    hook.dispose();
  });

  it('ignores Instagram GraphQL paths on lookalike or non-Instagram hosts', async () => {
    const target = fakeTarget(
      vi.fn(() =>
        Promise.resolve(
          makeResponse({
            body: { data: {} },
            contentType: 'text/javascript; charset=utf-8',
          }) as unknown as Response,
        ),
      ),
    );
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    await target.fetch('https://example.test/api/graphql');
    await target.fetch('https://www.instagram.com.evil.test/api/graphql');
    await target.fetch('https://notinstagram.com/api/graphql');
    await target.fetch('http://www.instagram.com/api/graphql');
    await flush();

    expect(posted).toHaveLength(0);
    expect(hook.observedCount()).toBe(0);
    hook.dispose();
  });

  it('rejects other HTML/text types and unallowlisted or oversized partials', async () => {
    const responses = new Map<string, FakeResponse>([
      [
        '/svc/shreddit/search/html',
        makeResponse({ text: PARTIAL_HTML, contentType: 'text/html; charset=utf-8' }),
      ],
      [
        '/svc/shreddit/search/plain',
        makeResponse({ text: PARTIAL_HTML, contentType: 'text/plain' }),
      ],
      [
        '/svc/shreddit/search/xhtml',
        makeResponse({ text: PARTIAL_HTML, contentType: 'application/xhtml+xml' }),
      ],
      [
        '/svc/shreddit/search/blocked',
        makeResponse({ text: PARTIAL_HTML, contentType: PARTIAL_CONTENT_TYPE }),
      ],
      [
        '/svc/shreddit/search/oversized',
        makeResponse({
          text: PARTIAL_HTML,
          contentType: PARTIAL_CONTENT_TYPE,
          contentLength: '999',
        }),
      ],
    ]);
    const fetchMock = vi.fn((input: RequestInfo | URL) =>
      Promise.resolve(responses.get(requestPath(input)) as unknown as Response),
    );
    const target = fakeTarget(fetchMock);
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: (url) => url.pathname !== '/svc/shreddit/search/blocked',
      post: (message) => posted.push(message),
      limits: { maxBytes: 128 },
    });

    for (const path of responses.keys()) {
      await target.fetch(path);
    }
    await flush();

    expect(posted).toHaveLength(0);
    expect(hook.observedCount()).toBe(0);
    hook.dispose();
  });

  it('skips disallowed, binary, opaque, streaming and oversized responses', async () => {
    const responses = new Map<string, FakeResponse>([
      ['/blocked.json', makeResponse({ body: { blocked: true } })],
      ['/image.png', makeResponse({ body: {}, contentType: 'image/png' })],
      ['/opaque.json', makeResponse({ body: {}, type: 'opaque' })],
      ['/ndjson', makeResponse({ text: '{"a":1}\n', contentType: 'application/x-ndjson' })],
      ['/huge.json', makeResponse({ body: { huge: true }, contentLength: '100' })],
      ['/huge-no-length.json', makeResponse({ text: 'x'.repeat(11), contentLength: null })],
    ]);
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const path = requestPath(input);
      const response = responses.get(path) ?? makeResponse({ body: {} });
      return Promise.resolve(response as unknown as Response);
    });
    const target = fakeTarget(fetchMock);
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: (url) => url.pathname !== '/blocked.json',
      post: (message) => posted.push(message),
      limits: { maxBytes: 10 },
    });

    for (const path of responses.keys()) {
      await target.fetch(path);
    }
    await flush();

    expect(posted).toHaveLength(0);
    hook.dispose();
  });

  it('inspects exactly 2,000 responses with the default cap', async () => {
    const response = makeResponse({ body: { ok: true } });
    const fetchMock = vi.fn(() => Promise.resolve(response as unknown as Response));
    const target = fakeTarget(fetchMock);
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    await Promise.all(Array.from({ length: 2_001 }, () => target.fetch('/api/posts')));
    await flush();

    expect(posted).toHaveLength(2_000);
    expect(hook.observedCount()).toBe(2_000);
    hook.dispose();
  });

  it('drops a response that exceeds the processing budget', async () => {
    let tick = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      tick += 1_000;
      return tick;
    });
    const target = fakeTarget(
      vi.fn(() => Promise.resolve(makeResponse({ body: { ok: true } }) as unknown as Response)),
    );
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
      limits: { budgetMs: 200 },
    });

    await target.fetch('/api/posts');
    await flush();

    expect(posted).toHaveLength(0);
    expect(hook.observedCount()).toBe(1);
    hook.dispose();
  });

  it('never rejects the page promise when observation fails', async () => {
    const responses = new Map<string, Promise<Response>>([
      [
        '/clone',
        Promise.resolve(makeResponse({ body: {}, cloneError: true }) as unknown as Response),
      ],
      [
        '/read',
        Promise.resolve(makeResponse({ body: {}, readError: true }) as unknown as Response),
      ],
      ['/network', Promise.reject(new Error('network down'))],
    ]);
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const path = requestPath(input);
      return (
        responses.get(path) ?? Promise.resolve(makeResponse({ body: {} }) as unknown as Response)
      );
    });
    const target = fakeTarget(fetchMock);
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    await expect(target.fetch('/clone')).resolves.toBeInstanceOf(FakeResponse);
    await expect(target.fetch('/read')).resolves.toBeInstanceOf(FakeResponse);
    await expect(target.fetch('/network')).rejects.toThrow('network down');
    await flush();

    expect(posted).toHaveLength(0);
    hook.dispose();
  });

  it('reads the request URL without touching request headers or body', async () => {
    const requestLike = {
      url: 'https://www.reddit.com/api/posts',
      get headers(): never {
        throw new Error('request headers must not be read');
      },
      get body(): never {
        throw new Error('request body must not be read');
      },
      get clone(): never {
        throw new Error('request clone must not be read');
      },
    };
    const target = fakeTarget(
      vi.fn(() => Promise.resolve(makeResponse({ body: { ok: true } }) as unknown as Response)),
    );
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    await target.fetch(requestLike as unknown as RequestInfo);
    await flush();

    expect(posted).toHaveLength(1);
    expect(messages(posted)[0]?.url).toBe('https://www.reddit.com/api/posts');
    hook.dispose();
  });

  it('posts through window.postMessage by default', async () => {
    const target = fakeTarget(
      vi.fn(() => Promise.resolve(makeResponse({ body: { ok: true } }) as unknown as Response)),
    );
    const postMessage = vi.fn();
    (target as unknown as { postMessage: typeof postMessage }).postMessage = postMessage;
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      now: () => '2026-12-12T00:00:00.000Z',
    });

    await target.fetch('/api/posts');
    await flush();

    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: SOCIAL_HOOK_CHANNEL }),
      PAGE_ORIGIN,
    );
    hook.dispose();
  });

  it('disposes the fetch wrapper and stops observing', async () => {
    const target = fakeTarget(
      vi.fn(() => Promise.resolve(makeResponse({ body: { ok: true } }) as unknown as Response)),
    );
    // eslint-disable-next-line typescript/unbound-method -- test reads the installed property
    const originalFetch = target.fetch;
    const originalXhr = target.XMLHttpRequest;
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    // The wrapper replaces the property; comparing the property is the assertion.
    // eslint-disable-next-line typescript/unbound-method -- property identity check
    expect(target.fetch).not.toBe(originalFetch);
    hook.dispose();

    // eslint-disable-next-line typescript/unbound-method -- property identity check
    expect(target.fetch).toBe(originalFetch);
    expect(target.XMLHttpRequest).toBe(originalXhr);
    await target.fetch('/api/posts');
    await flush();
    expect(posted).toHaveLength(0);
    hook.dispose();
  });

  it('does not clone or read a disallowed response body', async () => {
    const blocked = makeResponse({ text: jsonOfSize(2_048), contentLength: null });
    const target = fakeTarget(vi.fn(() => Promise.resolve(blocked as unknown as Response)));
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => false,
      post: (message) => posted.push(message),
      // The body is larger than the cap: cloneCount proves deny ran first.
      limits: { maxBytes: 1_024 },
    });

    await target.fetch('/blocked.json');
    await flush();

    expect(blocked.cloneCount).toBe(0);
    expect(hook.observedCount()).toBe(0);
    expect(posted).toHaveLength(0);
    hook.dispose();
  });

  it('rejects an allowed body larger than maxBytes without content-length', async () => {
    const response = makeResponse({ text: jsonOfSize(1_025), contentLength: null });
    const target = fakeTarget(vi.fn(() => Promise.resolve(response as unknown as Response)));
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
      limits: { maxBytes: 1_024 },
    });

    await target.fetch('/api/posts');
    await flush();

    expect(response.cloneCount).toBe(1);
    expect(hook.observedCount()).toBe(1);
    expect(posted).toHaveLength(0);
    hook.dispose();
  });

  it('accepts exactly 5 MiB and rejects one byte more', async () => {
    const responses = new Map<string, FakeResponse>([
      ['/exact.json', makeResponse({ text: jsonOfSize(FIVE_MIB), contentLength: null })],
      ['/over.json', makeResponse({ text: jsonOfSize(FIVE_MIB + 1), contentLength: null })],
    ]);
    const fetchMock = vi.fn((input: RequestInfo | URL) =>
      Promise.resolve(responses.get(requestPath(input)) as unknown as Response),
    );
    const target = fakeTarget(fetchMock);
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
      // The size boundary is the subject here; keep the time budget generous.
      limits: { budgetMs: 10_000 },
    });

    await target.fetch('/exact.json');
    await flush();
    expect(posted).toHaveLength(1);

    await target.fetch('/over.json');
    await flush();
    expect(posted).toHaveLength(1);
    expect(hook.observedCount()).toBe(2);
    hook.dispose();
  });

  it('posts at 199 ms and drops at the exact 200 ms budget', async () => {
    const run = async (clock: number[]): Promise<number> => {
      let index = 0;
      vi.spyOn(Date, 'now').mockImplementation(
        () => clock[Math.min(index++, clock.length - 1)] ?? 0,
      );
      const target = fakeTarget(
        vi.fn(() => Promise.resolve(makeResponse({ body: { ok: true } }) as unknown as Response)),
      );
      const posted: unknown[] = [];
      const hook = createSocialHook({
        target,
        isAllowed: () => true,
        post: (message) => posted.push(message),
        limits: { budgetMs: 200 },
      });

      await target.fetch('/api/posts');
      await flush();
      hook.dispose();
      vi.restoreAllMocks();
      return posted.length;
    };

    expect(await run([0, 199, 199, 199])).toBe(1);
    expect(await run([0, 200])).toBe(0);
  });

  it('drops an in-flight fetch observation after dispose', async () => {
    let resolveResponse!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
    const target = fakeTarget(vi.fn(() => pending));
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    const returned = target.fetch('/api/posts');
    hook.dispose();
    resolveResponse(makeResponse({ body: { late: true } }) as unknown as Response);
    await returned;
    await flush();

    expect(posted).toHaveLength(0);
    hook.dispose();
  });
});

describe('createSocialHook XMLHttpRequest observation', () => {
  it('observes an allowed JSON response on load', async () => {
    const target = fakeTarget(vi.fn());
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: (url) => url.pathname === '/comments',
      post: (message) => posted.push(message),
      now: () => '2026-12-12T00:00:00.000Z',
    });

    const xhr = newXhr(target);
    xhr.open('GET', '/comments');
    xhr.send();
    xhr.respond({ json: { comments: [] }, status: 200 });
    await flush();

    expect(messages(posted)).toEqual([
      {
        channel: SOCIAL_HOOK_CHANNEL,
        url: 'https://www.reddit.com/comments',
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: { comments: [] },
        pageUrl: PAGE_URL,
        capturedAt: '2026-12-12T00:00:00.000Z',
      },
    ]);
    expect(hook.observedCount()).toBe(1);
    hook.dispose();
  });

  it('observes an allowlisted Reddit HTML partial with empty or text responseType', async () => {
    const target = fakeTarget(vi.fn());
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: (url) => url.pathname === '/svc/shreddit/search/',
      post: (message) => posted.push(message),
      now: () => '2026-12-12T00:00:00.000Z',
    });

    for (const responseType of ['', 'text'] as const) {
      const xhr = newXhr(target);
      xhr.open('GET', '/svc/shreddit/search/?q=ceramic+mug&type=posts');
      xhr.send();
      xhr.respond({ text: PARTIAL_HTML, contentType: PARTIAL_CONTENT_TYPE, responseType });
    }
    await flush();

    expect(messages(posted)).toHaveLength(2);
    expect(messages(posted).map((message) => message.body)).toEqual([PARTIAL_HTML, PARTIAL_HTML]);
    expect(messages(posted)[0]).toMatchObject({
      contentType: PARTIAL_CONTENT_TYPE,
      url: 'https://www.reddit.com/svc/shreddit/search/?q=ceramic+mug&type=posts',
    });
    expect(hook.observedCount()).toBe(2);
    hook.dispose();
  });

  it('accepts Instagram GraphQL XHR served as text/javascript', async () => {
    const target = fakeTarget(vi.fn());
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    const xhr = newXhr(target);
    xhr.open('GET', 'https://www.instagram.com/api/graphql');
    xhr.send();
    xhr.respond({
      json: { data: { search: { edges: [] } } },
      contentType: 'text/javascript; charset=utf-8',
    });
    await flush();

    expect(messages(posted)).toHaveLength(1);
    expect(messages(posted)[0]?.body).toEqual({ data: { search: { edges: [] } } });
    expect(hook.observedCount()).toBe(1);
    hook.dispose();
  });

  it('ignores XHR text/javascript outside the exact Instagram GraphQL path', async () => {
    const target = fakeTarget(vi.fn());
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    const wrongPath = newXhr(target);
    wrongPath.open('GET', 'https://www.instagram.com/graphql/query');
    wrongPath.send();
    wrongPath.respond({
      json: { data: {} },
      contentType: 'text/javascript; charset=utf-8',
    });

    const extraPath = newXhr(target);
    extraPath.open('GET', 'https://www.instagram.com/api/graphql/extra');
    extraPath.send();
    extraPath.respond({
      json: { data: {} },
      contentType: 'text/javascript; charset=utf-8',
    });
    await flush();

    expect(posted).toHaveLength(0);
    expect(hook.observedCount()).toBe(0);
    hook.dispose();
  });

  it('checks the final XHR response URL for the Instagram endpoint', async () => {
    const target = fakeTarget(vi.fn());
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    const xhr = newXhr(target);
    xhr.open('GET', 'https://www.instagram.com/graphql/query');
    xhr.send();
    xhr.respond({
      responseUrl: 'https://www.instagram.com/api/graphql',
      json: { data: { fromFinalUrl: true } },
      contentType: 'text/javascript; charset=utf-8',
    });
    await flush();

    expect(messages(posted)).toHaveLength(1);
    expect(messages(posted)[0]?.body).toEqual({ data: { fromFinalUrl: true } });
    hook.dispose();
  });

  it('rejects partials with a JSON responseType, other content types or no allowlist match', async () => {
    const target = fakeTarget(vi.fn());
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: (url) => url.pathname !== '/svc/shreddit/search/blocked',
      post: (message) => posted.push(message),
    });

    const jsonTyped = newXhr(target);
    jsonTyped.open('GET', '/svc/shreddit/search/json');
    jsonTyped.send();
    jsonTyped.respond({
      responseType: 'json',
      json: { not: 'the raw fragment' },
      contentType: PARTIAL_CONTENT_TYPE,
    });

    const htmlTyped = newXhr(target);
    htmlTyped.open('GET', '/svc/shreddit/search/html');
    htmlTyped.send();
    htmlTyped.respond({ text: PARTIAL_HTML, contentType: 'text/html' });

    const blocked = newXhr(target);
    blocked.open('GET', '/svc/shreddit/search/blocked');
    blocked.send();
    blocked.respond({ text: PARTIAL_HTML, contentType: PARTIAL_CONTENT_TYPE });

    await flush();

    expect(jsonTyped.responseTextReads).toBe(0);
    expect(htmlTyped.responseTextReads).toBe(0);
    expect(blocked.responseTextReads).toBe(0);
    expect(posted).toHaveLength(0);
    expect(hook.observedCount()).toBe(0);
    hook.dispose();
  });

  it('reads json responseType responses', async () => {
    const target = fakeTarget(vi.fn());
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    const xhr = newXhr(target);
    xhr.open('GET', '/api/comments');
    xhr.send();
    xhr.respond({ responseType: 'json', json: { comments: [{ id: 'c-1' }] } });
    await flush();

    expect(messages(posted)[0]?.body).toEqual({ comments: [{ id: 'c-1' }] });
    hook.dispose();
  });

  it('skips non-JSON, binary and oversized XHR responses', async () => {
    const target = fakeTarget(vi.fn());
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: (url) => url.pathname !== '/blocked',
      post: (message) => posted.push(message),
      limits: { maxBytes: 5 },
    });

    const image = newXhr(target);
    image.open('GET', '/image');
    image.send();
    image.respond({ json: {}, contentType: 'image/png' });

    const blob = newXhr(target);
    blob.open('GET', '/blob');
    blob.send();
    blob.respond({ json: {}, responseType: 'blob' });

    const oversized = newXhr(target);
    oversized.open('GET', '/oversized');
    oversized.send();
    oversized.respond({ json: { value: 'too large' }, contentLength: '99' });

    const blocked = newXhr(target);
    blocked.open('GET', '/blocked');
    blocked.send();
    blocked.respond({ json: { ok: true } });

    const malformed = newXhr(target);
    malformed.open('GET', '/malformed');
    malformed.send();
    malformed.respond({ text: '{' });

    await flush();

    expect(posted).toHaveLength(0);
    hook.dispose();
  });

  it('disposes the XHR constructor and removes load listeners', async () => {
    const target = fakeTarget(vi.fn());
    const originalXhr = target.XMLHttpRequest;
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    const xhr = newXhr(target);
    xhr.open('GET', '/api/comments');
    xhr.send();
    hook.dispose();

    expect(target.XMLHttpRequest).toBe(originalXhr);
    xhr.respond({ json: { late: true } });
    await flush();
    expect(posted).toHaveLength(0);

    const afterDispose = newXhr(target);
    afterDispose.open('GET', '/api/after');
    afterDispose.send();
    afterDispose.respond({ json: { after: true } });
    await flush();
    expect(posted).toHaveLength(0);
    hook.dispose();
  });

  it('shares the inspected-response cap between fetch and XHR', async () => {
    const target = fakeTarget(
      vi.fn(() => Promise.resolve(makeResponse({ body: { ok: true } }) as unknown as Response)),
    );
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
      limits: { maxResponses: 1 },
    });

    await target.fetch('/api/posts');
    await flush();

    const xhr = newXhr(target);
    xhr.open('GET', '/api/comments');
    xhr.send();
    xhr.respond({ json: { comments: [] } });

    expect(posted).toHaveLength(1);
    expect(hook.observedCount()).toBe(1);
    hook.dispose();
  });

  it('does not read a disallowed XHR body', async () => {
    const target = fakeTarget(vi.fn());
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => false,
      post: (message) => posted.push(message),
      // The body exceeds the cap; zero reads proves the allowlist ran first.
      limits: { maxBytes: 1_024 },
    });

    const xhr = newXhr(target);
    xhr.open('GET', '/blocked');
    xhr.send();
    xhr.respond({ text: jsonOfSize(2_048), contentLength: null });
    await flush();

    expect(xhr.responseTextReads).toBe(0);
    expect(hook.observedCount()).toBe(0);
    expect(posted).toHaveLength(0);
    hook.dispose();
  });

  it('rejects an XHR whose final response URL is not allowlisted', async () => {
    const target = fakeTarget(vi.fn());
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: (url) => url.hostname === 'www.reddit.com',
      post: (message) => posted.push(message),
    });

    const xhr = newXhr(target);
    xhr.open('GET', 'https://www.reddit.com/comments');
    xhr.send();
    xhr.respond({ responseUrl: 'https://evil.test/comments', json: { secret: true } });
    await flush();

    expect(xhr.responseTextReads).toBe(0);
    expect(hook.observedCount()).toBe(0);
    expect(posted).toHaveLength(0);
    hook.dispose();
  });

  it('keeps subclass prototypes through the proxy constructor', async () => {
    const target = fakeTarget(vi.fn());
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    class SubXhr extends (target.XMLHttpRequest as unknown as typeof FakeXhr) {}
    const xhr = new SubXhr();
    expect(xhr).toBeInstanceOf(SubXhr);
    expect(xhr).toBeInstanceOf(FakeXhr);

    xhr.open('GET', '/api/comments');
    xhr.send();
    xhr.respond({ json: { comments: [] } });
    await flush();

    expect(posted).toHaveLength(1);
    hook.dispose();
  });

  it('releases every XHR after its terminal event', async () => {
    const target = fakeTarget(vi.fn());
    const posted: unknown[] = [];
    const hook = createSocialHook({
      target,
      isAllowed: () => true,
      post: (message) => posted.push(message),
    });

    const completed = Array.from({ length: 25 }, () => newXhr(target));
    for (const xhr of completed) {
      xhr.open('GET', '/api/comments');
      xhr.send();
      xhr.respond({ json: { ok: true } });
    }
    const failed = newXhr(target);
    failed.open('GET', '/api/failed');
    failed.send();
    failed.fail('error');
    const aborted = newXhr(target);
    aborted.open('GET', '/api/aborted');
    aborted.send();
    aborted.fail('abort');
    const timedOut = newXhr(target);
    timedOut.open('GET', '/api/timeout');
    timedOut.send();
    timedOut.fail('timeout');
    await flush();

    expect(posted).toHaveLength(25);
    expect(hook.observedCount()).toBe(25);

    const all = [...completed, failed, aborted, timedOut];
    for (const xhr of all) {
      for (const type of ['load', 'error', 'abort', 'timeout']) {
        expect(xhr.listenerCount(type)).toBe(0);
      }
    }

    // If a finished instance stayed in the cleanup map, dispose would call its
    // cleanup again and remove the (already absent) listeners a second time.
    for (const xhr of all) {
      xhr.removalCount = 0;
    }
    hook.dispose();
    expect(all.reduce((total, xhr) => total + xhr.removalCount, 0)).toBe(0);
  });
});

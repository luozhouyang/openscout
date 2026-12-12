/**
 * MAIN-world response hook for social capture.
 *
 * The hook wraps `window.fetch` and `window.XMLHttpRequest` without changing
 * page behaviour: the original fetch promise is returned untouched, request
 * headers/bodies/cookies are never read, and every observation is isolated in
 * try/catch. Only allowlisted JSON responses and Reddit HTML search partials
 * are forwarded to the isolated world through `post`.
 */

export const SOCIAL_HOOK_CHANNEL = 'product-scout.social.v1';

export interface SocialHookMessage {
  channel: typeof SOCIAL_HOOK_CHANNEL;
  url: string;
  status: number;
  contentType: string;
  body: unknown;
  pageUrl: string;
  capturedAt: string;
}

export interface SocialHookLimits {
  /** Maximum response body size in bytes. Defaults to 5 MiB. */
  maxBytes?: number;
  /** Maximum inspected responses per page. Defaults to 2,000. */
  maxResponses?: number;
  /** Processing budget per response in milliseconds. Defaults to 200. */
  budgetMs?: number;
}

/** A browser window, including the constructors exposed on the global object. */
export type SocialHookWindow = Window & typeof globalThis;

export interface SocialHookOptions {
  /** Window to instrument. Defaults to the current window. */
  target?: SocialHookWindow;
  /** Response URL allowlist (see `social/allowlists.ts`). */
  isAllowed: (url: URL) => boolean;
  /** Delivery to the isolated world. Defaults to `window.postMessage`. */
  post?: (message: unknown) => void;
  /** Timestamp source for `capturedAt`. Defaults to ISO now. */
  now?: () => string;
  limits?: SocialHookLimits;
}

export interface SocialHook {
  /** Restores the original fetch/XHR and stops all observation. */
  dispose(): void;
  /** Number of allowlisted JSON or Reddit partial responses inspected so far. */
  observedCount(): number;
}

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_RESPONSES = 2_000;
const DEFAULT_BUDGET_MS = 200;

/** Reddit search returns an HTML partial rather than JSON. */
const REDDIT_PARTIAL_CONTENT_TYPE = 'text/vnd.reddit.partial+html';

/** Line/event-stream formats that contain JSON but are not one JSON document. */
const STREAMING_CONTENT_TYPES = new Set([
  'application/jsonl',
  'application/json-seq',
  'application/stream+json',
  'application/x-ndjson',
  'text/event-stream',
]);

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

type XhrOpen = (
  method: string,
  url: string | URL,
  async?: boolean,
  username?: string | null,
  password?: string | null,
) => void;

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return Math.floor(value);
}

function currentPageUrl(scope: SocialHookWindow): string {
  try {
    return scope.location.href;
  } catch {
    return '';
  }
}

function baseUrl(scope: SocialHookWindow): string {
  const href = currentPageUrl(scope);
  return href.length > 0 ? href : 'https://invalid.local/';
}

function toAbsoluteUrl(input: unknown, base: string): URL | undefined {
  try {
    if (typeof input === 'string') {
      return new URL(input, base);
    }
    if (input instanceof URL) {
      return new URL(input.href);
    }
    if (typeof input === 'object' && input !== null) {
      // A Request exposes its URL without touching headers or body.
      const url = (input as { url?: unknown }).url;
      if (typeof url === 'string') {
        return new URL(url, base);
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function contentTypeBase(contentType: string): string {
  return contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
}

function isJsonContentType(contentType: string): boolean {
  const base = contentTypeBase(contentType);
  return base === 'application/json' || base === 'text/json' || base.endsWith('+json');
}

function isRedditPartialContentType(contentType: string): boolean {
  return contentTypeBase(contentType) === REDDIT_PARTIAL_CONTENT_TYPE;
}

function isStreamingContentType(contentType: string): boolean {
  return STREAMING_CONTENT_TYPES.has(contentTypeBase(contentType));
}

function declaredContentLength(headers: { get(name: string): string | null }): number | undefined {
  let raw: string | null;
  try {
    raw = headers.get('content-length');
  } catch {
    return undefined;
  }
  if (raw === null) {
    return undefined;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder === 'undefined') {
    return text.length;
  }
  return new TextEncoder().encode(text).byteLength;
}

/** Reads a clone with a hard byte cap and the per-response time budget. */
async function readResponseText(
  response: Response,
  maxBytes: number,
  deadline: number,
): Promise<string | undefined> {
  const body = response.body;
  if (body !== null && body !== undefined && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    try {
      for (;;) {
        if (Date.now() >= deadline) {
          await reader.cancel().catch(() => undefined);
          return undefined;
        }
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        if (chunk.value === undefined) {
          continue;
        }
        bytes += chunk.value.byteLength;
        if (bytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return undefined;
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
      return Date.now() >= deadline ? undefined : text;
    } catch {
      try {
        await reader.cancel();
      } catch {
        // The stream is already unusable; observation is skipped.
      }
      return undefined;
    }
  }

  if (Date.now() >= deadline || typeof response.text !== 'function') {
    return undefined;
  }
  try {
    const text = await response.text();
    if (utf8ByteLength(text) > maxBytes) {
      return undefined;
    }
    return Date.now() >= deadline ? undefined : text;
  } catch {
    return undefined;
  }
}

export function createSocialHook(options: SocialHookOptions): SocialHook {
  const scope: SocialHookWindow = options.target ?? window;
  const isAllowed = options.isAllowed;
  const now = options.now ?? (() => new Date().toISOString());
  const deliver =
    options.post ??
    ((message: unknown) => {
      scope.postMessage(message, scope.location.origin);
    });
  const limits = options.limits ?? {};
  const maxBytes = normalizeLimit(limits.maxBytes, DEFAULT_MAX_BYTES);
  const maxResponses = normalizeLimit(limits.maxResponses, DEFAULT_MAX_RESPONSES);
  const budgetMs = normalizeLimit(limits.budgetMs, DEFAULT_BUDGET_MS);

  let disposed = false;
  let inspected = 0;
  const xhrCleanups = new Map<XMLHttpRequest, () => void>();

  function allowed(url: URL): boolean {
    try {
      return isAllowed(url) === true;
    } catch {
      return false;
    }
  }

  function claimInspection(): boolean {
    if (disposed || inspected >= maxResponses) {
      return false;
    }
    inspected += 1;
    return true;
  }

  function emit(url: URL, status: number, contentType: string, body: unknown): void {
    if (disposed) {
      return;
    }
    let capturedAt: string;
    try {
      capturedAt = now();
    } catch {
      capturedAt = new Date().toISOString();
    }
    try {
      const message: SocialHookMessage = {
        channel: SOCIAL_HOOK_CHANNEL,
        url: url.href,
        status,
        contentType,
        body,
        pageUrl: currentPageUrl(scope),
        capturedAt,
      };
      deliver(message);
    } catch {
      // A delivery failure is an observation failure, not a page failure.
    }
  }

  async function inspectFetchResponse(url: URL, response: Response): Promise<void> {
    try {
      if (disposed || response.status === 0) {
        return;
      }
      if (response.type === 'opaque' || response.type === 'opaqueredirect') {
        return;
      }

      const contentType = response.headers.get('content-type') ?? '';
      const isJson = isJsonContentType(contentType);
      const isRedditPartial = isRedditPartialContentType(contentType);
      if ((!isJson && !isRedditPartial) || isStreamingContentType(contentType)) {
        return;
      }
      const length = declaredContentLength(response.headers);
      if (length !== undefined && length > maxBytes) {
        return;
      }

      const clone = response.clone();
      if (!claimInspection()) {
        return;
      }
      const startedAt = Date.now();
      const text = await readResponseText(clone, maxBytes, startedAt + budgetMs);
      if (text === undefined) {
        return;
      }
      const body: unknown = isRedditPartial ? text : JSON.parse(text);
      if (Date.now() - startedAt >= budgetMs) {
        return;
      }
      emit(url, response.status, contentType, body);
    } catch {
      // Never let a malformed, binary or unreadable response reach the page.
    }
  }

  function inspectXhrResponse(xhr: XMLHttpRequest, url: URL | undefined): void {
    try {
      if (disposed || url === undefined || xhr.status === 0) {
        return;
      }
      const finalUrl =
        xhr.responseURL.length > 0 ? toAbsoluteUrl(xhr.responseURL, baseUrl(scope)) : url;
      if (!allowed(url) || finalUrl === undefined || !allowed(finalUrl)) {
        return;
      }
      const responseType = xhr.responseType;
      if (responseType !== '' && responseType !== 'text' && responseType !== 'json') {
        return;
      }
      const contentType = xhr.getResponseHeader('content-type') ?? '';
      const isJson = isJsonContentType(contentType);
      const isRedditPartial = isRedditPartialContentType(contentType);
      if ((!isJson && !isRedditPartial) || isStreamingContentType(contentType)) {
        return;
      }
      // A JSON responseType parses the body before the hook sees it, so the
      // raw HTML fragment can only be preserved through text.
      if (isRedditPartial && responseType !== '' && responseType !== 'text') {
        return;
      }
      const rawLength = xhr.getResponseHeader('content-length');
      if (rawLength !== null) {
        const length = Number(rawLength);
        if (Number.isFinite(length) && length > maxBytes) {
          return;
        }
      }

      if (!claimInspection()) {
        return;
      }
      const startedAt = Date.now();
      let body: unknown;
      if (isRedditPartial) {
        const text = xhr.responseText;
        if (typeof text !== 'string' || utf8ByteLength(text) > maxBytes) {
          return;
        }
        body = text;
      } else if (responseType === 'json') {
        body = xhr.response;
        if (body === null || body === undefined) {
          return;
        }
        const serialized = JSON.stringify(body);
        if (serialized === undefined || utf8ByteLength(serialized) > maxBytes) {
          return;
        }
      } else {
        const text = xhr.responseText;
        if (typeof text !== 'string' || utf8ByteLength(text) > maxBytes) {
          return;
        }
        body = JSON.parse(text) as unknown;
      }
      if (Date.now() - startedAt >= budgetMs) {
        return;
      }
      emit(url, xhr.status, contentType, body);
    } catch {
      // XHR observation failures are swallowed for the same reason as fetch.
    }
  }

  function instrumentXhr(xhr: XMLHttpRequest): void {
    const state: { url: URL | undefined } = { url: undefined };
    // Kept unbound so a page that calls open with a different receiver keeps
    // its original behaviour; the patched call applies it to `this`.
    // eslint-disable-next-line typescript/unbound-method -- called with apply(this)
    const originalOpen = xhr.open;
    const patchedOpen = function (
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ): void {
      state.url = toAbsoluteUrl(url, baseUrl(scope));
      (originalOpen as (...args: unknown[]) => void).apply(this, [method, url, ...rest]);
    };

    function cleanup(): void {
      xhrCleanups.delete(xhr);
      // Drop the only hook-owned reference to the response URL and response.
      state.url = undefined;
      for (const type of ['load', 'error', 'abort', 'timeout'] as const) {
        try {
          if (type === 'load') {
            xhr.removeEventListener('load', onLoad);
          } else {
            xhr.removeEventListener(type, cleanup);
          }
        } catch {
          // The instance may already be unusable.
        }
      }
      try {
        if ((xhr as { open: unknown }).open === patchedOpen) {
          xhr.open = originalOpen;
        }
      } catch {
        // Leave a partially patched instance rather than throwing on cleanup.
      }
    }

    const onLoad = (): void => {
      try {
        inspectXhrResponse(xhr, state.url);
      } finally {
        cleanup();
      }
    };

    try {
      xhr.open = patchedOpen as XhrOpen as XMLHttpRequest['open'];
      xhr.addEventListener('load', onLoad);
      xhr.addEventListener('error', cleanup);
      xhr.addEventListener('abort', cleanup);
      xhr.addEventListener('timeout', cleanup);
      xhrCleanups.set(xhr, cleanup);
    } catch {
      cleanup();
    }
  }

  // Kept unbound so the wrapper can pass the page's original receiver through.
  // eslint-disable-next-line typescript/unbound-method -- called with call(this)
  const originalFetch = scope.fetch;
  const wrappedFetch = function (
    this: unknown,
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const result = (originalFetch as FetchLike).call(this, input, init);
    try {
      const url = toAbsoluteUrl(input, baseUrl(scope));
      if (url !== undefined && allowed(url)) {
        void result.then(
          (response) => {
            void inspectFetchResponse(url, response);
          },
          () => undefined,
        );
      }
    } catch {
      // Observation setup must never change the returned promise or throw.
    }
    return result;
  };

  let fetchInstalled = false;
  if (typeof originalFetch === 'function') {
    try {
      scope.fetch = wrappedFetch as typeof scope.fetch;
      fetchInstalled = scope.fetch === wrappedFetch;
    } catch {
      fetchInstalled = false;
    }
  }

  const OriginalXhr = scope.XMLHttpRequest;
  let wrappedXhr: typeof XMLHttpRequest | undefined;
  let xhrInstalled = false;
  if (typeof OriginalXhr === 'function') {
    try {
      wrappedXhr = new Proxy(OriginalXhr, {
        construct(target, args, newTarget) {
          const instance = Reflect.construct(target, args, newTarget) as XMLHttpRequest;
          try {
            instrumentXhr(instance);
          } catch {
            // A failed instrument still returns a working XHR.
          }
          return instance;
        },
      });
      scope.XMLHttpRequest = wrappedXhr;
      xhrInstalled = scope.XMLHttpRequest === wrappedXhr;
    } catch {
      xhrInstalled = false;
    }
  }

  return {
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const cleanup of xhrCleanups.values()) {
        try {
          cleanup();
        } catch {
          // Continue restoring the rest of the page hooks.
        }
      }
      xhrCleanups.clear();

      try {
        if (fetchInstalled && scope.fetch === wrappedFetch) {
          scope.fetch = originalFetch;
        }
      } catch {
        // The page may have frozen its window object after load.
      }
      try {
        if (xhrInstalled && wrappedXhr !== undefined && scope.XMLHttpRequest === wrappedXhr) {
          scope.XMLHttpRequest = OriginalXhr;
        }
      } catch {
        // Same as fetch: never throw from dispose.
      }
    },
    observedCount(): number {
      return inspected;
    },
  };
}

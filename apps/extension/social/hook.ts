/**
 * MAIN-world response hook for social capture.
 *
 * The hook wraps `window.fetch` and `window.XMLHttpRequest` without changing
 * page behaviour: the original fetch promise is returned untouched, request
 * headers/bodies/cookies are never read, and every observation is isolated in
 * try/catch. Only allowlisted JSON responses, Reddit HTML search partials
 * and Instagram's JSON-bodied `text/javascript` GraphQL responses are
 * forwarded to the isolated world through `post`.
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
  /** Number of allowlisted JSON, Reddit partial or Instagram GraphQL responses inspected so far. */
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

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return Math.floor(value);
}

/** The object in `scope`'s prototype chain that owns `key` outright. */
function findPropertyOwner(scope: object, key: string): object | undefined {
  try {
    let owner: object | null = scope;
    while (owner !== null) {
      if (Object.hasOwn(owner, key)) {
        return owner;
      }
      owner = Object.getPrototypeOf(owner) as object | null;
    }
  } catch {
    // A cross-realm or hostile prototype chain is left untouched.
  }
  return undefined;
}

/**
 * Replaces a data property in place so its descriptor flags and own-property
 * placement do not change, and returns a restore function.
 */
function replaceDataProperty(owner: object, key: string, value: unknown): (() => void) | undefined {
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(owner, key);
  } catch {
    return undefined;
  }
  if (descriptor === undefined || !('value' in descriptor)) {
    return undefined;
  }
  if (descriptor.configurable !== true && descriptor.writable !== true) {
    return undefined;
  }
  try {
    Object.defineProperty(owner, key, { ...descriptor, value });
  } catch {
    return undefined;
  }
  return () => {
    try {
      const current = Object.getOwnPropertyDescriptor(owner, key);
      if (current !== undefined && current.value === value) {
        Object.defineProperty(owner, key, descriptor);
      }
    } catch {
      // The page may have made the property non-configurable after install.
    }
  };
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  try {
    return (
      value !== null &&
      (typeof value === 'object' || typeof value === 'function') &&
      typeof (value as { then?: unknown }).then === 'function'
    );
  } catch {
    return false;
  }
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

/**
 * Instagram serves its search GraphQL payload as `text/javascript`. Only the
 * exact endpoint is JSON-shaped; `/graphql/query` and lookalike hosts stay
 * outside this exception even when the injected allowlist is wider.
 */
function isInstagramGraphqlResponse(url: URL, contentType: string): boolean {
  if (url.protocol !== 'https:' || contentTypeBase(contentType) !== 'text/javascript') {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host !== 'instagram.com' && !host.endsWith('.instagram.com')) {
    return false;
  }
  return /^\/api\/graphql\/?$/.test(url.pathname);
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

/**
 * Installs fetch/XHR observation on one window.
 *
 * Only one hook may be active per window: XHR methods live on the shared
 * `XMLHttpRequest.prototype`, so concurrent direct calls would nest proxies and
 * dispose out of order. `installSocialHookControl` enforces this; direct
 * callers must not run two hooks against the same window.
 */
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
  const xhrUrls = new WeakMap<object, URL | undefined>();
  const xhrWatches = new Map<XMLHttpRequest, () => void>();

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
      const isJson = isJsonContentType(contentType) || isInstagramGraphqlResponse(url, contentType);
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
      const isJson =
        isJsonContentType(contentType) || isInstagramGraphqlResponse(finalUrl, contentType);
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

  function installXhrWatch(xhr: XMLHttpRequest): void {
    if (disposed || xhrWatches.has(xhr)) {
      return;
    }

    function cleanup(): void {
      // Deleting first makes a terminal event and dispose idempotent.
      if (!xhrWatches.delete(xhr)) {
        return;
      }
      xhrUrls.delete(xhr);
      for (const type of ['load', 'error', 'abort', 'timeout'] as const) {
        try {
          xhr.removeEventListener(type, type === 'load' ? onLoad : onFailure);
        } catch {
          // The instance may already be unusable.
        }
      }
    }

    function onLoad(): void {
      try {
        inspectXhrResponse(xhr, xhrUrls.get(xhr));
      } finally {
        cleanup();
      }
    }

    function onFailure(): void {
      cleanup();
    }

    // Register before adding listeners so a failed add cannot leak the instance.
    xhrWatches.set(xhr, cleanup);
    try {
      xhr.addEventListener('load', onLoad);
      xhr.addEventListener('error', onFailure);
      xhr.addEventListener('abort', onFailure);
      xhr.addEventListener('timeout', onFailure);
    } catch {
      cleanup();
    }
  }

  const fetchOwner = findPropertyOwner(scope, 'fetch');
  let originalFetch: typeof scope.fetch | undefined;
  try {
    originalFetch = scope.fetch;
  } catch {
    originalFetch = undefined;
  }
  let restoreFetch: (() => void) | undefined;
  if (fetchOwner !== undefined && typeof originalFetch === 'function') {
    try {
      const proxy = new Proxy(originalFetch, {
        apply(target, thisArg, args) {
          // Reflect.apply keeps the page's receiver and lets a synchronous
          // throw from the original propagate untouched.
          const result = Reflect.apply(target, thisArg, args) as unknown;
          try {
            const url = toAbsoluteUrl(args[0], baseUrl(scope));
            if (url !== undefined && allowed(url) && isThenable(result)) {
              void (result as Promise<Response>).then(
                (response) => {
                  void inspectFetchResponse(url, response).catch(() => undefined);
                },
                () => undefined,
              );
            }
          } catch {
            // Observation setup must never change the returned promise or throw.
          }
          return result;
        },
      });
      restoreFetch = replaceDataProperty(fetchOwner, 'fetch', proxy);
    } catch {
      restoreFetch = undefined;
    }
  }

  const xhrOwner = findPropertyOwner(scope, 'XMLHttpRequest');
  let OriginalXhr: typeof scope.XMLHttpRequest | undefined;
  try {
    OriginalXhr = scope.XMLHttpRequest;
  } catch {
    OriginalXhr = undefined;
  }
  const xhrPrototype = typeof OriginalXhr === 'function' ? OriginalXhr.prototype : undefined;
  // Kept unbound so the Proxy can apply the page's receiver to the original.
  // eslint-disable-next-line typescript/unbound-method -- called with apply(this)
  const originalOpen = xhrPrototype?.open;
  // eslint-disable-next-line typescript/unbound-method -- called with apply(this)
  const originalSend = xhrPrototype?.send;
  let restoreXhr: (() => void) | undefined;
  let restoreOpen: (() => void) | undefined;
  let restoreSend: (() => void) | undefined;
  let restoreConstructor: (() => void) | undefined;

  if (
    xhrOwner !== undefined &&
    OriginalXhr !== undefined &&
    typeof OriginalXhr === 'function' &&
    xhrPrototype !== undefined &&
    typeof originalOpen === 'function' &&
    typeof originalSend === 'function'
  ) {
    try {
      const patchedOpen = new Proxy(originalOpen, {
        apply(target, thisArg, args) {
          try {
            if (typeof thisArg === 'object' && thisArg !== null) {
              xhrUrls.set(thisArg, toAbsoluteUrl(args[1], baseUrl(scope)));
            }
          } catch {
            // URL capture is optional; the original open call still runs.
          }
          return Reflect.apply(target, thisArg, args);
        },
      });
      const patchedSend = new Proxy(originalSend, {
        apply(target, thisArg, args) {
          const result = Reflect.apply(target, thisArg, args);
          try {
            if (typeof thisArg === 'object' && thisArg !== null) {
              installXhrWatch(thisArg as XMLHttpRequest);
            }
          } catch {
            // A failed instrument still returns a working XHR.
          }
          return result;
        },
      });

      const proxy = new Proxy(OriginalXhr, {
        construct(target, args, newTarget) {
          return Reflect.construct(target, args, newTarget) as XMLHttpRequest;
        },
      });
      restoreOpen = replaceDataProperty(xhrPrototype, 'open', patchedOpen);
      restoreSend = replaceDataProperty(xhrPrototype, 'send', patchedSend);
      // Instances inherit `constructor` from the prototype; leaving it native
      // would expose the wrapper through `xhr.constructor`.
      restoreConstructor = replaceDataProperty(xhrPrototype, 'constructor', proxy);
      if (
        restoreOpen !== undefined &&
        restoreSend !== undefined &&
        restoreConstructor !== undefined
      ) {
        restoreXhr = replaceDataProperty(xhrOwner, 'XMLHttpRequest', proxy);
      }
      if (
        restoreOpen === undefined ||
        restoreSend === undefined ||
        restoreConstructor === undefined ||
        restoreXhr === undefined
      ) {
        restoreOpen?.();
        restoreSend?.();
        restoreConstructor?.();
        restoreXhr?.();
        restoreOpen = undefined;
        restoreSend = undefined;
        restoreConstructor = undefined;
        restoreXhr = undefined;
      }
    } catch {
      restoreOpen?.();
      restoreSend?.();
      restoreConstructor?.();
      restoreXhr?.();
      restoreOpen = undefined;
      restoreSend = undefined;
      restoreConstructor = undefined;
      restoreXhr = undefined;
    }
  }

  return {
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const cleanup of xhrWatches.values()) {
        try {
          cleanup();
        } catch {
          // Continue restoring the rest of the page hooks.
        }
      }
      xhrWatches.clear();

      restoreFetch?.();
      restoreOpen?.();
      restoreSend?.();
      restoreConstructor?.();
      restoreXhr?.();
    },
    observedCount(): number {
      return inspected;
    },
  };
}

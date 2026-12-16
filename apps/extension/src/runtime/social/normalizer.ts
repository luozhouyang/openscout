import {
  IsoDateSchema,
  SOCIAL_CAPTURE_BATCH_MAX_WARNINGS,
  SocialCaptureCommentSchema,
  SocialCaptureRecordSchema,
  type AuthState,
} from '@product-scout/contracts';

import type { SocialAdapterRegistry } from './adapters/registry.ts';
import type { SocialPlatformAdapter } from './adapters/types.ts';
import type { SocialHookObservation } from '../../host/social/bridge.ts';

/**
 * Per-page normalizer for validated hook observations.
 *
 * Responsibilities, in order: resolve the page's adapter, require the response
 * URL to belong to the same platform and to the adapter's response allowlist,
 * call `normalize`, re-validate every record/comment with the wire schema,
 * dedupe by `platform + externalId` and enqueue accepted rows. Adapter warnings
 * are surfaced; an unknown shape or a throwing adapter becomes a warning with
 * zero counts. `accept` never rejects.
 */

/** Maximum characters a single warning may carry (wire batch bound). */
const MAX_WARNING_LENGTH = 500;

/** The only queue operations the normalizer needs. */
export interface SocialCaptureEnqueuePort {
  enqueue(record: unknown): Promise<{ accepted: boolean }>;
  enqueueComment(comment: unknown): Promise<{ accepted: boolean }>;
}

export interface PageNormalizerOptions {
  registry: SocialAdapterRegistry;
  queue: SocialCaptureEnqueuePort;
  /** Document URL that owns this normalizer; fixes the expected platform. */
  pageUrl: URL;
  /**
   * Live document URL for SPA navigation. Social sites change the URL without a
   * reload; comments must join the page the response belongs to, not the URL
   * captured at document_start. Falls back to `pageUrl` when absent/throws.
   */
  getPageUrl?: () => URL;
  /**
   * Clock used only when a caller bypasses the bridge with an invalid
   * `capturedAt`; the bridge already rejects such messages.
   */
  now?: () => string;
  /** Page-level login state forwarded to the adapter; never a credential. */
  authState?: AuthState;
}

export interface PageNormalizerResult {
  /** Records newly accepted by the queue. */
  posts: number;
  /** Comments newly accepted by the queue. */
  comments: number;
  warnings: string[];
}

export interface PageNormalizer {
  accept(message: SocialHookObservation): Promise<PageNormalizerResult>;
}

interface RawNormalizationResult {
  posts: unknown[];
  comments: unknown[];
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Host and path only: a warning must never carry query strings or fragments. */
function endpointLabel(url: URL): string {
  return `${url.host}${url.pathname}`;
}

/**
 * The only statuses the bridge accepts from the page hook. One validator guards
 * both decisions: a valid >= 400 status stops normalization, and only a valid
 * status ever reaches the adapter.
 */
function isHttpStatus(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599;
}

function addWarning(result: PageNormalizerResult, warning: string): void {
  if (result.warnings.length >= SOCIAL_CAPTURE_BATCH_MAX_WARNINGS) {
    return;
  }
  const text = warning.trim();
  if (text.length === 0) {
    return;
  }
  result.warnings.push(
    text.length <= MAX_WARNING_LENGTH ? text : `${text.slice(0, MAX_WARNING_LENGTH - 1)}…`,
  );
}

function issueSummary(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): string {
  const issue = issues[0];
  if (issue === undefined) {
    return 'unknown validation error';
  }
  const path = issue.path.join('.');
  return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
}

function readNormalizationResult(value: unknown): RawNormalizationResult | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const posts = value['posts'];
  const comments = value['comments'];
  const warnings = value['warnings'];
  if (!Array.isArray(posts) || !Array.isArray(comments) || !Array.isArray(warnings)) {
    return undefined;
  }
  if (!warnings.every((warning) => typeof warning === 'string')) {
    return undefined;
  }
  return { posts, comments, warnings };
}

function resolveCapturedAt(
  value: unknown,
  now: () => string,
): { capturedAt: string; usedFallback: boolean } {
  if (typeof value === 'string' && IsoDateSchema.safeParse(value).success) {
    return { capturedAt: value, usedFallback: false };
  }

  let candidate: unknown;
  try {
    candidate = now();
  } catch {
    candidate = undefined;
  }
  if (typeof candidate === 'string' && IsoDateSchema.safeParse(candidate).success) {
    return { capturedAt: candidate, usedFallback: true };
  }
  return { capturedAt: new Date().toISOString(), usedFallback: true };
}

export function createPageNormalizer(options: PageNormalizerOptions): PageNormalizer {
  const { registry, queue, pageUrl } = options;
  const now = options.now ?? (() => new Date().toISOString());

  /** Reads the live URL, falling back to the document_start URL on failure. */
  function resolvePageUrl(): URL {
    if (options.getPageUrl === undefined) {
      return pageUrl;
    }
    try {
      const live = options.getPageUrl();
      return live instanceof URL ? live : pageUrl;
    } catch {
      return pageUrl;
    }
  }
  const seenPosts = new Set<string>();
  const seenComments = new Set<string>();

  async function enqueuePost(
    candidate: unknown,
    adapter: SocialPlatformAdapter,
    result: PageNormalizerResult,
  ): Promise<void> {
    const parsed = SocialCaptureRecordSchema.safeParse(candidate);
    if (!parsed.success) {
      addWarning(
        result,
        `Dropped an invalid ${adapter.platform} post: ${issueSummary(parsed.error.issues)}.`,
      );
      return;
    }
    // The adapter must not smuggle another platform into this page's queue.
    if (parsed.data.platform !== adapter.platform) {
      addWarning(
        result,
        `Dropped a "${parsed.data.platform}" post from the "${adapter.platform}" adapter.`,
      );
      return;
    }

    const key = `${parsed.data.platform}:${parsed.data.externalId}`;
    if (seenPosts.has(key)) {
      return;
    }
    // Reserve before awaiting so concurrent accepts cannot enqueue the same key.
    seenPosts.add(key);
    try {
      const outcome = await queue.enqueue(parsed.data);
      if (outcome.accepted) {
        result.posts += 1;
      }
    } catch (error) {
      seenPosts.delete(key);
      addWarning(
        result,
        `Failed to enqueue post "${parsed.data.externalId}": ${errorMessage(error)}.`,
      );
    }
  }

  async function enqueueComment(
    candidate: unknown,
    adapter: SocialPlatformAdapter,
    result: PageNormalizerResult,
  ): Promise<void> {
    const parsed = SocialCaptureCommentSchema.safeParse(candidate);
    if (!parsed.success) {
      addWarning(
        result,
        `Dropped an invalid ${adapter.platform} comment: ${issueSummary(parsed.error.issues)}.`,
      );
      return;
    }
    if (parsed.data.platform !== adapter.platform) {
      addWarning(
        result,
        `Dropped a "${parsed.data.platform}" comment from the "${adapter.platform}" adapter.`,
      );
      return;
    }

    const key = `${parsed.data.platform}:${parsed.data.externalId}`;
    if (seenComments.has(key)) {
      return;
    }
    seenComments.add(key);
    try {
      const outcome = await queue.enqueueComment(parsed.data);
      if (outcome.accepted) {
        result.comments += 1;
      }
    } catch (error) {
      seenComments.delete(key);
      addWarning(
        result,
        `Failed to enqueue comment "${parsed.data.externalId}": ${errorMessage(error)}.`,
      );
    }
  }

  async function acceptMessage(
    message: SocialHookObservation,
    page: URL,
    result: PageNormalizerResult,
  ): Promise<void> {
    // Defense in depth: a rejection or throttle page is not data. The content
    // script owns the real stop path, but the adapter must never turn a 4xx/5xx
    // body into an empty-but-valid shape (or a burst of shape warnings).
    // A malformed direct-call status (NaN, a fraction, out of range) is not an
    // HTTP failure and is simply not forwarded; keep the pre-guard behavior.
    const status = message.status;
    if (isHttpStatus(status) && status >= 400) {
      const label =
        message.url instanceof URL ? endpointLabel(message.url) : 'the observed endpoint';
      addWarning(result, `HTTP ${status} response skipped for ${label}.`);
      return;
    }

    const adapter = registry.forUrl(page);
    if (adapter === undefined) {
      addWarning(result, `No social adapter is registered for the page host "${page.hostname}".`);
      return;
    }

    if (!(message.url instanceof URL)) {
      addWarning(result, 'Dropped a hook message without a valid response URL.');
      return;
    }

    // A response from a different platform host is not this page's data, even
    // when another adapter knows the host.
    const responseAdapter = registry.forUrl(message.url);
    if (responseAdapter === undefined || responseAdapter.platform !== adapter.platform) {
      addWarning(
        result,
        `Response host "${message.url.hostname}" does not match the "${adapter.platform}" adapter.`,
      );
      return;
    }

    // Embedded page JSON and DOM snapshots carry the page URL, not a network
    // endpoint. They are platform-checked above and trusted only as far as the
    // adapter's own shape validation; network responses must still match the
    // adapter's fixture-backed endpoint list.
    const source = message.source ?? 'network';
    if (source === 'network') {
      let matched: boolean;
      try {
        matched = adapter.matchesResponse(message.url) === true;
      } catch (error) {
        addWarning(
          result,
          `Adapter "${adapter.platform}" response check failed: ${errorMessage(error)}.`,
        );
        return;
      }
      if (!matched) {
        addWarning(result, `No "${adapter.platform}" response rule matched the observed endpoint.`);
        return;
      }
    }

    const captured = resolveCapturedAt(message.capturedAt, now);
    if (captured.usedFallback) {
      addWarning(result, 'Hook message carried an invalid capturedAt; used the current time.');
    }

    let output: unknown;
    try {
      output = adapter.normalize({
        url: message.url,
        ...(isHttpStatus(message.status) ? { status: message.status } : {}),
        body: message.body,
        pageUrl: page,
        capturedAt: captured.capturedAt,
        source,
        ...(options.authState === undefined ? {} : { authState: options.authState }),
      });
    } catch (error) {
      addWarning(result, `Adapter "${adapter.platform}" normalize failed: ${errorMessage(error)}.`);
      return;
    }

    const normalized = readNormalizationResult(output);
    if (normalized === undefined) {
      addWarning(result, `Adapter "${adapter.platform}" returned an unknown normalization shape.`);
      return;
    }

    for (const warning of normalized.warnings) {
      addWarning(result, warning);
    }
    for (const post of normalized.posts) {
      await enqueuePost(post, adapter, result);
    }
    for (const comment of normalized.comments) {
      await enqueueComment(comment, adapter, result);
    }
  }

  return {
    async accept(message: SocialHookObservation): Promise<PageNormalizerResult> {
      const result: PageNormalizerResult = { posts: 0, comments: 0, warnings: [] };
      try {
        await acceptMessage(message, resolvePageUrl(), result);
      } catch (error) {
        addWarning(result, `Social normalization failed: ${errorMessage(error)}.`);
      }
      return result;
    },
  };
}

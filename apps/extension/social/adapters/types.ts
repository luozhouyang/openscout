import type {
  AuthState,
  SocialCaptureComment,
  SocialCaptureRecord,
  SocialPlatform,
} from '@product-scout/contracts';

import type { SocialObservationSource } from '../bridge.ts';

/**
 * Contract every platform adapter implements (design §5.5).
 *
 * Adapters never guess a field: a missing field stays absent, and an unknown
 * response shape yields a warning and no records. Endpoint allowlists come
 * from real captured responses, never from invented paths.
 */

/** Page kinds an adapter can recognize from the current page URL. */
export type SocialPageKind = 'search' | 'detail' | 'unknown';

/** What an adapter has proven against real, committed fixtures and a probe. */
export interface SocialAdapterCapabilities {
  search: boolean;
  detail: boolean;
  comments: boolean;
}

/** One observed response plus the page context it was captured on. */
export interface SocialNormalizeInput {
  /** Response URL the MAIN-world hook observed. */
  url: URL;
  /**
   * HTTP status the hook reported. Adapters see only a valid 100..399 status or
   * an absent status: the normalizer skips 4xx/5xx and invalid values.
   */
  status?: number;
  /** Parsed JSON body or HTML partial text, untrusted until validated. */
  body: unknown;
  /** Page that produced the response. */
  pageUrl: URL;
  /** Page-level login state, never derived from cookies or tokens. */
  authState?: AuthState;
  capturedAt: string;
  /** Network response (default), embedded page JSON, or a DOM snapshot. */
  source?: SocialObservationSource;
}

/** Normalized records and comments plus every reason the shape was skipped. */
export interface SocialNormalizationResult {
  posts: SocialCaptureRecord[];
  comments: SocialCaptureComment[];
  warnings: string[];
}

/** Per-platform response adapter used by the isolated-world normalizer. */
export interface SocialPlatformAdapter {
  platform: SocialPlatform;
  /** Adapter version; `unsupported` until real fixtures replay through it. */
  version: string;
  capabilities: SocialAdapterCapabilities;
  matchesPage(url: URL): SocialPageKind;
  buildSearchUrl(query: string): string | undefined;
  matchesResponse(url: URL): boolean;
  normalize(input: SocialNormalizeInput): SocialNormalizationResult;
  /**
   * Optional structured snapshot of a detail page whose comments are rendered
   * into the DOM rather than fetched as JSON. The isolated world passes the
   * live document; the result goes through `normalize` with source `dom`.
   * Must never throw; undefined means the page has nothing to snapshot.
   */
  extractDomSnapshot?(document: Document): unknown;
}

/** Version marker for an adapter that has not been verified yet. */
export const UNSUPPORTED_ADAPTER_VERSION = 'unsupported';

const NO_CAPABILITIES: SocialAdapterCapabilities = Object.freeze({
  search: false,
  detail: false,
  comments: false,
});

/**
 * Builds the adapter a platform reports until Task B8 lands a real one.
 *
 * It resolves by host like every adapter, but observes no response and
 * normalizes none: every call returns the platform's unsupported reason so the
 * daemon can report the platform as unsupported instead of silently empty.
 */
export function createUnsupportedAdapter(
  platform: SocialPlatform,
  reason: string,
): SocialPlatformAdapter {
  const warning = `Unsupported social platform "${platform}": ${reason}`;

  return {
    platform,
    version: UNSUPPORTED_ADAPTER_VERSION,
    capabilities: { ...NO_CAPABILITIES },
    matchesPage: () => 'unknown',
    buildSearchUrl: () => undefined,
    matchesResponse: () => false,
    normalize: () => ({ posts: [], comments: [], warnings: [warning] }),
  };
}

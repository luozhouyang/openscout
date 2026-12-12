import {
  detectLoginState,
  isPlatformId,
  platformForUrl,
  type PlatformId,
  type PlatformKind,
} from './catalog';
import type { PlatformLoginState } from './status';

/** Content → background: one page-level login observation. */
export const PLATFORM_STATUS_REPORT_MESSAGE = 'platform.status.report';
/** Popup → content: report the current page state now. */
export const PLATFORM_STATUS_CHECK_MESSAGE = 'platform.status.check';

const MAX_PAGE_URL_LENGTH = 2_048;

export interface PlatformStatusReportMessage {
  type: typeof PLATFORM_STATUS_REPORT_MESSAGE;
  platform: PlatformId;
  login: PlatformLoginState;
  pageUrl: string;
}

export interface PlatformStatusCheckMessage {
  type: typeof PLATFORM_STATUS_CHECK_MESSAGE;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLoginState(value: unknown): value is PlatformLoginState {
  return value === 'logged_in' || value === 'logged_out' || value === 'unknown';
}

/**
 * Reads the current document and builds a report, or undefined when the URL is
 * outside the catalog (or outside the requested platform kind).
 */
export function buildPlatformStatusReport(
  document: Document,
  pageUrl: string,
  kind?: PlatformKind,
): PlatformStatusReportMessage | undefined {
  const entry = platformForUrl(pageUrl, kind);
  if (entry === undefined) {
    return undefined;
  }
  return {
    type: PLATFORM_STATUS_REPORT_MESSAGE,
    platform: entry.id,
    login: detectLoginState(document, entry),
    pageUrl: pageUrl.slice(0, MAX_PAGE_URL_LENGTH),
  };
}

/**
 * Validates one untrusted runtime report.
 *
 * The URL is only used to prove the report came from a catalog host; the
 * background stores the observed login state and never the URL.
 */
export function parsePlatformStatusReport(value: unknown): PlatformStatusReportMessage | undefined {
  if (!isRecord(value) || value['type'] !== PLATFORM_STATUS_REPORT_MESSAGE) {
    return undefined;
  }
  const platform = value['platform'];
  const login = value['login'];
  const pageUrl = value['pageUrl'];
  if (!isPlatformId(platform) || !isLoginState(login)) {
    return undefined;
  }
  if (typeof pageUrl !== 'string' || pageUrl.length === 0 || pageUrl.length > MAX_PAGE_URL_LENGTH) {
    return undefined;
  }

  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username.length > 0 || url.password.length > 0) {
    return undefined;
  }
  if (platformForUrl(url.toString())?.id !== platform) {
    return undefined;
  }

  return { type: PLATFORM_STATUS_REPORT_MESSAGE, platform, login, pageUrl: url.toString() };
}

export function isPlatformStatusCheckMessage(value: unknown): value is PlatformStatusCheckMessage {
  return isRecord(value) && value['type'] === PLATFORM_STATUS_CHECK_MESSAGE;
}

export interface PlatformStatusReportingOptions {
  document: Document;
  pageUrl: () => string;
  send: (report: PlatformStatusReportMessage) => void;
  kind?: PlatformKind;
  /** Test seam; defaults to the document's own visibility state. */
  isVisible?: () => boolean;
  /** Event target for `load`; defaults to the document's window. */
  target?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
}

/**
 * Reports on page load and whenever the tab becomes visible.
 *
 * There is deliberately no timer: a background tab can stay hidden for hours
 * and must not keep probing the platform. A manual popup check sends
 * `platform.status.check` instead.
 */
export function installPlatformStatusReporting(
  options: PlatformStatusReportingOptions,
): () => void {
  const target = options.target ?? options.document.defaultView ?? undefined;
  const isVisible = options.isVisible ?? (() => options.document.visibilityState === 'visible');

  const report = (): void => {
    if (!isVisible()) {
      return;
    }
    const message = buildPlatformStatusReport(options.document, options.pageUrl(), options.kind);
    if (message !== undefined) {
      options.send(message);
    }
  };

  const onVisibilityChange = (): void => {
    if (isVisible()) {
      report();
    }
  };

  target?.addEventListener('load', report);
  options.document.addEventListener('visibilitychange', onVisibilityChange);
  if (options.document.readyState === 'complete') {
    report();
  }

  return () => {
    target?.removeEventListener('load', report);
    options.document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}

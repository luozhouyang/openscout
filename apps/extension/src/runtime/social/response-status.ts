/**
 * Stable classification of allowlisted social HTTP responses.
 *
 * The content script must treat an authentication, permission, rate-limit or
 * server failure as a stop signal instead of normalizing an error page. Only
 * the status is consulted: never the URL, headers or body.
 */

/** One stable stop classification for an allowlisted response. */
export interface SocialResponseStatus {
  /** Stable wire code; never derived from the response body. */
  code: string;
  /** Bounded message safe to forward in a status update or warning. */
  message: string;
  /** The capture must stop instead of retrying the same page. */
  stop: boolean;
  /** Retrying needs a login/consent change, not just a delay. */
  fatal: boolean;
}

function statusResult(code: string, message: string, fatal: boolean): SocialResponseStatus {
  return { code, message, stop: true, fatal };
}

/**
 * Classifies an allowlisted HTTP status.
 *
 * Returns undefined for success/redirect statuses and for any status that is not
 * a known stop signal (other 4xx, non-finite, zero or negative values). 503 is
 * grouped with 429 because platforms use it for rate limiting as well.
 */
export function classifySocialResponseStatus(status: number): SocialResponseStatus | undefined {
  if (!Number.isFinite(status) || status <= 0) {
    return undefined;
  }

  switch (status) {
    case 401:
      return statusResult(
        'AUTH_STATE_MISMATCH',
        'The platform rejected the captured login state (HTTP 401).',
        true,
      );
    case 403:
      return statusResult('FORBIDDEN', 'The platform denied access to this page (HTTP 403).', true);
    case 429:
      return statusResult(
        'RATE_LIMITED',
        'The platform rate limited this capture (HTTP 429).',
        true,
      );
    case 503:
      return statusResult(
        'RATE_LIMITED',
        'The platform is rate limited or temporarily unavailable (HTTP 503).',
        true,
      );
    default:
      if (status >= 500 && status <= 599) {
        return statusResult('SERVER_ERROR', 'The platform returned a server error.', false);
      }
      return undefined;
  }
}

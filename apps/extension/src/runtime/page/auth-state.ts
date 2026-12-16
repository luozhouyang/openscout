import type { AuthState } from '@product-scout/contracts';

import { PLATFORM_MANIFESTS } from '../../platforms/platform-manifest.ts';

/**
 * Detects the page-level login state from rendered markers.
 *
 * This is an environment fact, not a credential: only visible DOM markers are
 * inspected, never cookies, tokens or request headers. Authenticated markers
 * win over anonymous ones because signed-in pages often still contain a footer
 * or modal sign-in link. An unregistered platform is `unknown`.
 */
export function detectAuthState(platform: string, document: Document): AuthState {
  const manifest = PLATFORM_MANIFESTS.find((entry) => entry.platform === platform);
  if (manifest === undefined) return 'unknown';

  const hasAny = (selectors: readonly string[]): boolean =>
    selectors.some((selector) => {
      try {
        return document.querySelector(selector) !== null;
      } catch {
        // A malformed selector must not break detection for the rest.
        return false;
      }
    });

  if (hasAny(manifest.auth.authenticated)) return 'authenticated';
  if (hasAny(manifest.auth.anonymous)) return 'anonymous';
  return 'unknown';
}

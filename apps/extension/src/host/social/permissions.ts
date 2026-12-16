import type { SocialPlatform } from '@product-scout/contracts';
import { browser } from 'wxt/browser';

import { SOCIAL_PLATFORM_HOST_PATTERNS } from '../../runtime/social/hosts.ts';

export {
  SOCIAL_HOST_PATTERNS,
  SOCIAL_OPTIONAL_HOST_PERMISSIONS,
  SOCIAL_PLATFORM_HOST_PATTERNS,
} from '../../runtime/social/hosts.ts';

/**
 * Social host permissions (design §5.1).
 *
 * The six platform hosts are declared as `optional_host_permissions` in the
 * manifest and requested from a real user gesture (the popup button) on first
 * use. Nothing here requests `<all_urls>` or a non-social host.
 *
 * Why the content scripts stay statically registered:
 *
 * - WXT's `registration: 'runtime'` adds the entrypoint `matches` to
 *   `host_permissions`, which would silently grant all six hosts at install
 *   time and defeat optional-only access.
 * - A static `content_scripts` entry is injected without a host permission.
 *   The isolated controller and the MAIN-world hook must start observing
 *   platform responses before any popup gesture; a runtime-registered script
 *   would miss the initial network traffic and comments opened by the user's
 *   own navigation.
 *
 * The permission API is still the control point for the platform host: the
 * popup calls `ensureSocialHostPermission` inside its click handler before
 * asking the background to arm the session. Chrome shows the static
 * `content_scripts.matches` social hosts in the install prompt even though
 * they are not in `host_permissions`, so the optional permission is not an
 * install-prompt control; it is a consent gate for session start and a way for
 * the user to revoke site access later.
 */

/** The subset of `browser.permissions` this module needs. */
export interface SocialPermissionsApi {
  contains(permissions: { origins: string[] }): Promise<boolean>;
  request(permissions: { origins: string[] }): Promise<boolean>;
}

function defaultPermissionsApi(): SocialPermissionsApi {
  return {
    contains: (permissions) => browser.permissions.contains(permissions),
    request: (permissions) => browser.permissions.request(permissions),
  };
}

/**
 * Ensures the platform host is granted before a session starts.
 *
 * `request` is called first and directly inside the popup click handler. The
 * user gesture is consumed by the first await, so checking `contains` first
 * can lose the gesture (Firefox always requires the request first; Chrome's
 * guidance is the same). `request` resolves true immediately when the host is
 * already granted, so no prompt is shown in that case.
 *
 * Any rejection or missing API is treated as not granted instead of throwing
 * into the UI.
 */
export async function ensureSocialHostPermission(
  platform: SocialPlatform,
  permissions?: SocialPermissionsApi,
): Promise<boolean> {
  const origins = [...SOCIAL_PLATFORM_HOST_PATTERNS[platform]];
  try {
    const api = permissions ?? defaultPermissionsApi();
    return (await api.request({ origins })) === true;
  } catch {
    return false;
  }
}

/** Display-only status: never call this before `ensureSocialHostPermission`. */
export async function hasSocialHostPermission(
  platform: SocialPlatform,
  permissions?: SocialPermissionsApi,
): Promise<boolean> {
  const origins = [...SOCIAL_PLATFORM_HOST_PATTERNS[platform]];
  try {
    const api = permissions ?? defaultPermissionsApi();
    return await api.contains({ origins });
  } catch {
    return false;
  }
}

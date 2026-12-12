import type { SocialPlatform } from '@product-scout/contracts';

import { createPinterestAdapter } from './pinterest.ts';
import { createTiktokAdapter } from './tiktok.ts';
import { createUnsupportedAdapter, type SocialPlatformAdapter } from './types.ts';
import { createXAdapter } from './x.ts';
import { createYoutubeAdapter } from './youtube.ts';

/**
 * Registry that resolves a URL or platform name to its adapter.
 *
 * Resolution is by hostname, not by guessing a page shape: the content bridge
 * resolves the platform first, then asks the adapter's `matchesPage` whether
 * the page is a search/detail page it can capture. Unknown hosts never resolve.
 * Adapters are inspected in host-table order, so resolution is deterministic.
 */

/** Registrable hosts for each supported platform; subdomains are included. */
const SOCIAL_PLATFORM_HOSTS = {
  tiktok: ['tiktok.com'],
  pinterest: ['pinterest.com'],
  reddit: ['reddit.com'],
  instagram: ['instagram.com'],
  youtube: ['youtube.com'],
  x: ['x.com', 'twitter.com'],
} as const satisfies Record<SocialPlatform, readonly string[]>;

/** Every platform the extension can attempt, in host-table order. */
export const SOCIAL_CAPTURE_PLATFORMS = Object.keys(
  SOCIAL_PLATFORM_HOSTS,
) as readonly SocialPlatform[];

/**
 * Adapters with recorded search fixtures. Reddit and Instagram stay
 * unsupported until their real responses are captured (Reddit's page is SSR
 * HTML; Instagram needs a logged-in session).
 */
const SOCIAL_ADAPTER_FACTORIES = {
  tiktok: createTiktokAdapter,
  pinterest: createPinterestAdapter,
  youtube: createYoutubeAdapter,
  x: createXAdapter,
} as const satisfies Partial<Record<SocialPlatform, () => SocialPlatformAdapter>>;

const SOCIAL_ADAPTER_UNSUPPORTED_REASONS = {
  reddit: 'no sanitized response fixture has been captured yet',
  instagram: 'no sanitized response fixture has been captured yet',
} as const satisfies Partial<Record<SocialPlatform, string>>;

/** Resolves a hostname to its platform, accepting `www`/`m`/other subdomains. */
function platformForHostname(hostname: string): SocialPlatform | undefined {
  // URL lowercases hostnames, but normalize defensively for callers that pass
  // a hostname-shaped string in their own case. A trailing dot is the same DNS
  // name as the bare domain.
  const host = hostname.toLowerCase().replace(/\.$/, '');

  for (const platform of SOCIAL_CAPTURE_PLATFORMS) {
    for (const domain of SOCIAL_PLATFORM_HOSTS[platform]) {
      if (host === domain || host.endsWith(`.${domain}`)) {
        return platform;
      }
    }
  }

  return undefined;
}

export interface SocialAdapterRegistry {
  /** Adapter for the URL's host, or undefined for a host outside the six. */
  forUrl(url: URL): SocialPlatformAdapter | undefined;
  get(platform: SocialPlatform): SocialPlatformAdapter | undefined;
  /** Every registered adapter, in registration order. */
  all(): readonly SocialPlatformAdapter[];
}

/**
 * Builds a registry from explicit adapters.
 *
 * Duplicate platforms are rejected at construction so a later registration can
 * never silently shadow an earlier one. An adapter for an unsupported platform
 * is still registered: `forUrl` resolves the host and the adapter reports its
 * own capabilities (all false) instead of the registry pretending the platform
 * does not exist.
 */
export function createSocialAdapterRegistry(
  adapters: SocialPlatformAdapter[],
): SocialAdapterRegistry {
  const byPlatform = new Map<SocialPlatform, SocialPlatformAdapter>();

  for (const adapter of adapters) {
    if (byPlatform.has(adapter.platform)) {
      throw new Error(`Duplicate social platform adapter: ${adapter.platform}`);
    }
    byPlatform.set(adapter.platform, adapter);
  }

  return {
    forUrl(url) {
      const platform = platformForHostname(url.hostname);
      return platform === undefined ? undefined : byPlatform.get(platform);
    },
    get(platform) {
      return byPlatform.get(platform);
    },
    all() {
      return [...byPlatform.values()];
    },
  };
}

/** Registry with every adapter that has a replayed fixture, others unsupported. */
export function createDefaultSocialAdapterRegistry(): SocialAdapterRegistry {
  return createSocialAdapterRegistry(
    SOCIAL_CAPTURE_PLATFORMS.map((platform) => {
      const factory = SOCIAL_ADAPTER_FACTORIES[platform as keyof typeof SOCIAL_ADAPTER_FACTORIES];
      if (factory !== undefined) {
        return factory();
      }
      const reason =
        SOCIAL_ADAPTER_UNSUPPORTED_REASONS[
          platform as keyof typeof SOCIAL_ADAPTER_UNSUPPORTED_REASONS
        ] ?? 'the adapter is not implemented yet';
      return createUnsupportedAdapter(platform, reason);
    }),
  );
}

export const socialAdapterRegistry = createDefaultSocialAdapterRegistry();

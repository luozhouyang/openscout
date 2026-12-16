import type { SocialPlatform } from '@product-scout/contracts';
import {
  UNSUPPORTED_ADAPTER_VERSION,
  type SocialAdapterCapabilities,
  type SocialCaptureComment,
  type SocialCaptureRecord,
  type SocialPlatformAdapter,
} from '@product-scout/contracts';

import type { SocialAdapterRegistry } from '../runtime/task/ports.ts';
import { createInstagramAdapter } from './instagram/adapter.ts';
import { createPinterestAdapter } from './pinterest/adapter.ts';
import { createRedditAdapter } from './reddit/adapter.ts';
import { createTiktokAdapter } from './tiktok/adapter.ts';
import { createXAdapter } from './x/adapter.ts';
import { createYoutubeAdapter } from './youtube/adapter.ts';

/**
 * Registry that resolves a URL or platform name to its social adapter.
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

/** Adapters with recorded search fixtures. */
const SOCIAL_ADAPTER_FACTORIES = {
  tiktok: createTiktokAdapter,
  pinterest: createPinterestAdapter,
  reddit: createRedditAdapter,
  instagram: createInstagramAdapter,
  youtube: createYoutubeAdapter,
  x: createXAdapter,
} as const satisfies Partial<Record<SocialPlatform, () => SocialPlatformAdapter>>;

const NO_CAPABILITIES: SocialAdapterCapabilities = Object.freeze({
  search: false,
  detail: false,
  comments: false,
});

export function createUnsupportedAdapter(
  platform: SocialPlatform,
  reason: string,
): SocialPlatformAdapter {
  const warning = 'Unsupported social platform "' + platform + '": ' + reason;
  return {
    platform,
    version: UNSUPPORTED_ADAPTER_VERSION,
    capabilities: { ...NO_CAPABILITIES },
    matchesPage: () => 'unknown',
    buildSearchUrl: () => undefined,
    matchesResponse: () => false,
    normalize: () => ({
      posts: [] as SocialCaptureRecord[],
      comments: [] as SocialCaptureComment[],
      warnings: [warning],
    }),
  };
}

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
      return createUnsupportedAdapter(platform, 'the adapter is not implemented yet');
    }),
  );
}

export const socialAdapterRegistry = createDefaultSocialAdapterRegistry();

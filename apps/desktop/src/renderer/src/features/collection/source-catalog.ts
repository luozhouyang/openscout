import { COLLECT_PLATFORMS, type SocialPlatform } from '@product-scout/contracts';

export type SourceFamily = 'marketplace' | 'social';

export interface SourceOption {
  family: SourceFamily;
  /** Platform id; the family decides which contract it belongs to. */
  platform: string;
}

export const SOCIAL_PLATFORMS = [
  'tiktok',
  'instagram',
  'youtube',
  'pinterest',
  'reddit',
  'x',
] as const satisfies readonly SocialPlatform[];

export const SOURCES: readonly SourceOption[] = [
  ...COLLECT_PLATFORMS.map((platform) => ({ family: 'marketplace' as const, platform })),
  ...SOCIAL_PLATFORMS.map((platform) => ({ family: 'social' as const, platform })),
];

export function sourceKey(source: SourceOption): string {
  return `${source.family}:${source.platform}`;
}

/** The namespace that already owns the platform's display name. */
export function platformLabelKey(source: SourceOption): string {
  return source.family === 'marketplace'
    ? `collection.platform.${source.platform}`
    : `social.platform.${source.platform}`;
}

const SOCIAL_HOSTS: Record<SocialPlatform, readonly string[]> = {
  tiktok: ['tiktok.com'],
  instagram: ['instagram.com'],
  youtube: ['youtube.com', 'youtu.be'],
  pinterest: ['pinterest.com', 'pinterest.co.uk', 'pinterest.de', 'pin.it'],
  reddit: ['reddit.com', 'redd.it'],
  x: ['x.com', 'twitter.com'],
};

/**
 * Which social platform a URL belongs to, or undefined. Suffix matching keeps
 * lookalike hosts such as `tiktok.com.evil.example` out.
 */
export function socialPlatformForUrl(value: string): SocialPlatform | undefined {
  let host: string;
  try {
    host = new URL(value).hostname.toLowerCase();
  } catch {
    return undefined;
  }

  for (const platform of SOCIAL_PLATFORMS) {
    if (SOCIAL_HOSTS[platform].some((domain) => host === domain || host.endsWith(`.${domain}`))) {
      return platform;
    }
  }
  return undefined;
}

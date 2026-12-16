import { describe, expect, it, vi } from 'vitest';

import { SOCIAL_CAPTURE_MATCHES } from '../../runtime/social/allowlists.ts';
import {
  SOCIAL_HOST_PATTERNS,
  SOCIAL_OPTIONAL_HOST_PERMISSIONS,
  SOCIAL_PLATFORM_HOST_PATTERNS,
  ensureSocialHostPermission,
  hasSocialHostPermission,
  type SocialPermissionsApi,
} from './permissions.ts';

function api(
  overrides: {
    contains?: ReturnType<typeof vi.fn>;
    request?: ReturnType<typeof vi.fn>;
  } = {},
): {
  permissions: SocialPermissionsApi;
  contains: ReturnType<typeof vi.fn>;
  request: ReturnType<typeof vi.fn>;
} {
  const contains = overrides.contains ?? vi.fn().mockResolvedValue(false);
  const request = overrides.request ?? vi.fn().mockResolvedValue(true);
  return {
    // Vitest's generic mock type is wider than the promise-shaped API.
    permissions: {
      contains: contains as unknown as SocialPermissionsApi['contains'],
      request: request as unknown as SocialPermissionsApi['request'],
    },
    contains,
    request,
  };
}

describe('social host permissions', () => {
  it('keeps one pattern set per platform aligned with the content-script matches', () => {
    const patterns = Object.values(SOCIAL_HOST_PATTERNS);
    const platformPatterns = Object.values(SOCIAL_PLATFORM_HOST_PATTERNS);
    expect(patterns).toHaveLength(6);
    expect(platformPatterns).toHaveLength(6);
    expect(platformPatterns.flat().sort()).toEqual([...SOCIAL_CAPTURE_MATCHES].sort());
    expect(SOCIAL_OPTIONAL_HOST_PERMISSIONS).toEqual(platformPatterns.flat());
    expect(SOCIAL_HOST_PATTERNS.x).toBe('https://x.com/*');
    expect(SOCIAL_PLATFORM_HOST_PATTERNS.x).toEqual(['https://x.com/*', 'https://*.twitter.com/*']);
    expect(SOCIAL_HOST_PATTERNS.reddit).toBe('https://*.reddit.com/*');
  });

  it('requests first and never probes contains before the gesture', async () => {
    const calls: string[] = [];
    const fake = api({
      contains: vi.fn(async () => {
        calls.push('contains');
        return false;
      }),
      request: vi.fn(async () => {
        calls.push('request');
        return true;
      }),
    });

    await expect(ensureSocialHostPermission('reddit', fake.permissions)).resolves.toBe(true);
    expect(calls).toEqual(['request']);
    expect(fake.request.mock.calls).toEqual([[{ origins: ['https://*.reddit.com/*'] }]]);
    expect(fake.contains.mock.calls).toEqual([]);
  });

  it('returns granted when the browser grants the request', async () => {
    const fake = api({ request: vi.fn().mockResolvedValue(true) });

    await expect(ensureSocialHostPermission('youtube', fake.permissions)).resolves.toBe(true);
    expect(fake.request.mock.calls).toEqual([[{ origins: ['https://*.youtube.com/*'] }]]);
  });

  it('requests both X host origins together', async () => {
    const fake = api({ request: vi.fn().mockResolvedValue(true) });

    await expect(ensureSocialHostPermission('x', fake.permissions)).resolves.toBe(true);
    expect(fake.request.mock.calls).toEqual([
      [{ origins: ['https://x.com/*', 'https://*.twitter.com/*'] }],
    ]);
  });

  it('reports a denied prompt as not granted', async () => {
    const fake = api({ request: vi.fn().mockResolvedValue(false) });

    await expect(ensureSocialHostPermission('tiktok', fake.permissions)).resolves.toBe(false);
    expect(fake.request.mock.calls).toHaveLength(1);
  });

  it('swallows a request failure without falling back to contains', async () => {
    const fake = api({
      request: vi.fn().mockRejectedValue(new Error('no user gesture')),
    });

    await expect(ensureSocialHostPermission('instagram', fake.permissions)).resolves.toBe(false);
    expect(fake.request.mock.calls).toHaveLength(1);
    expect(fake.contains.mock.calls).toEqual([]);
  });

  it('uses contains only for display/status', async () => {
    const granted = api({ contains: vi.fn().mockResolvedValue(true) });
    const missing = api({ contains: vi.fn().mockResolvedValue(false) });

    await expect(hasSocialHostPermission('x', granted.permissions)).resolves.toBe(true);
    await expect(hasSocialHostPermission('x', missing.permissions)).resolves.toBe(false);
    expect(granted.contains.mock.calls).toEqual([
      [{ origins: ['https://x.com/*', 'https://*.twitter.com/*'] }],
    ]);
    expect(missing.contains.mock.calls).toEqual([
      [{ origins: ['https://x.com/*', 'https://*.twitter.com/*'] }],
    ]);
    expect(granted.request.mock.calls).toEqual([]);
    expect(missing.request.mock.calls).toEqual([]);
  });

  it('swallows a contains failure in the display helper', async () => {
    const fake = api({
      contains: vi.fn().mockRejectedValue(new Error('permissions unavailable')),
    });

    await expect(hasSocialHostPermission('x', fake.permissions)).resolves.toBe(false);
  });
});

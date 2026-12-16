import { describe, expect, it } from 'vitest';

import { DESKTOP_LAUNCH_URL, isDesktopLaunchUrl } from './envelope.ts';

describe('desktop launch URL', () => {
  it('accepts the open deep link in its common forms', () => {
    expect(isDesktopLaunchUrl(DESKTOP_LAUNCH_URL)).toBe(true);
    expect(isDesktopLaunchUrl('openscout://open')).toBe(true);
    expect(isDesktopLaunchUrl('openscout:///open')).toBe(true);
  });

  it('rejects other schemes, hosts and malformed URLs', () => {
    expect(isDesktopLaunchUrl('https://open')).toBe(false);
    expect(isDesktopLaunchUrl('openscout://pause')).toBe(false);
    expect(isDesktopLaunchUrl('not a url')).toBe(false);
  });
});

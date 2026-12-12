import { describe, expect, it } from 'vitest';

import {
  PLATFORM_CATALOG,
  PLATFORM_IDS,
  detectLoginState,
  getPlatformEntry,
  isPlatformId,
  isSocialPlatformId,
  matchesAuthMarker,
  platformForUrl,
} from './catalog';

function page(html: string): Document {
  const doc = document.implementation.createHTMLDocument('test');
  doc.body.innerHTML = html;
  return doc;
}

const PAGES: Record<string, { authenticated: string; anonymous: string }> = {
  tiktok: {
    authenticated: '<div data-e2e="profile-icon"></div>',
    anonymous: '<button data-e2e="login-button">Log in</button>',
  },
  pinterest: {
    authenticated: '<div data-testid="header-profile"></div>',
    anonymous: '<a href="/login/">Log in</a>',
  },
  reddit: {
    authenticated: '<button id="expand-user-drawer-button"></button>',
    anonymous: '<a data-testid="login-button" href="/login/">Log in</a>',
  },
  instagram: {
    authenticated: '<a href="/explore/">Explore</a>',
    anonymous: '<input name="username" />',
  },
  youtube: {
    authenticated: '<button id="avatar-btn"></button>',
    anonymous: '<a href="https://accounts.google.com/ServiceLogin?service=youtube">Sign in</a>',
  },
  x: {
    authenticated: '<button data-testid="SideNav_AccountSwitcher_Button"></button>',
    anonymous: '<a data-testid="loginButton" href="/login">Sign in</a>',
  },
  etsy: {
    authenticated: '<div data-account-menu></div>',
    anonymous: '<a href="/signin">Sign in</a>',
  },
  temu: {
    authenticated: '<div data-testid="user-menu"></div>',
    anonymous: '<a data-testid="login" href="/login">Log in</a>',
  },
  amazon: {
    authenticated: '<div id="nav-link-accountList">Hello, Alex</div>',
    anonymous: '<div id="nav-link-accountList">Hello, sign in</div>',
  },
};

describe('platform catalog', () => {
  it('lists every login-required platform once, in popup order', () => {
    expect(PLATFORM_IDS).toEqual([
      'tiktok',
      'pinterest',
      'reddit',
      'instagram',
      'youtube',
      'x',
      'etsy',
      'temu',
      'amazon',
    ]);
    expect(new Set(PLATFORM_IDS).size).toBe(PLATFORM_IDS.length);
    expect(PLATFORM_CATALOG.every((entry) => entry.hostPattern.startsWith('https://'))).toBe(true);
  });

  it('keeps the existing defaults and marks Amazon unavailable', () => {
    for (const entry of PLATFORM_CATALOG) {
      const expected = entry.id === 'etsy' || entry.id === 'temu';
      expect(entry.enabledByDefault).toBe(expected);
    }
    const amazon = getPlatformEntry('amazon');
    expect(amazon?.availability).toBe('unavailable');
    expect(amazon?.unavailableReason).toBeTruthy();
    expect(amazon?.statusCheck).toBe(false);
    expect(amazon?.loginUrl).toBe('https://www.amazon.com/ap/signin');
  });

  it.each(Object.entries(PAGES))('detects %s login markers', (id, html) => {
    const entry = getPlatformEntry(id);
    expect(entry).toBeDefined();
    if (entry === undefined) {
      return;
    }
    expect(detectLoginState(page(html.authenticated), entry)).toBe('logged_in');
    expect(detectLoginState(page(html.anonymous), entry)).toBe('logged_out');
  });

  it('reports unknown when neither marker matches', () => {
    const reddit = getPlatformEntry('reddit');
    expect(reddit).toBeDefined();
    expect(detectLoginState(page('<main>loading</main>'), reddit!)).toBe('unknown');
  });

  it('prefers an authenticated marker when both signals exist', () => {
    const x = getPlatformEntry('x');
    expect(x).toBeDefined();
    expect(x?.hostPatterns).toContain('https://twitter.com/*');
    const document = page(
      '<button data-testid="SideNav_AccountSwitcher_Button"></button>' +
        '<a data-testid="loginButton" href="/login">Sign in</a>',
    );
    expect(detectLoginState(document, x!)).toBe('logged_in');
  });

  it('requires the text condition on a shared container', () => {
    const amazon = getPlatformEntry('amazon');
    expect(amazon).toBeDefined();
    const marker = amazon!.markers.authenticated[0];
    expect(marker).toBeDefined();
    expect(
      matchesAuthMarker(page('<div id="nav-link-accountList">Hello, sign in</div>'), marker!),
    ).toBe(false);
    expect(
      matchesAuthMarker(page('<div id="nav-link-accountList">Hello, Sam</div>'), marker!),
    ).toBe(true);
  });

  it('resolves hosts and rejects lookalikes or insecure URLs', () => {
    expect(platformForUrl('https://www.reddit.com/r/mugs')?.id).toBe('reddit');
    expect(platformForUrl('https://old.reddit.com/r/mugs')?.id).toBe('reddit');
    expect(platformForUrl('https://m.youtube.com/watch?v=1')?.id).toBe('youtube');
    expect(platformForUrl('https://x.com/home')?.id).toBe('x');
    expect(platformForUrl('https://twitter.com/home')?.id).toBe('x');
    expect(platformForUrl('https://mobile.twitter.com/home')?.id).toBe('x');
    expect(platformForUrl('https://notreddit.com/')?.id).toBeUndefined();
    expect(platformForUrl('http://www.reddit.com/')?.id).toBeUndefined();
    expect(platformForUrl('https://accounts.google.com/ServiceLogin')?.id).toBeUndefined();
    expect(platformForUrl('https://www.etsy.com/search', 'social')?.id).toBeUndefined();
    expect(platformForUrl('https://www.etsy.com/search', 'marketplace')?.id).toBe('etsy');
  });

  it('exposes stable platform guards', () => {
    expect(isPlatformId('reddit')).toBe(true);
    expect(isPlatformId('facebook')).toBe(false);
    expect(isSocialPlatformId('x')).toBe(true);
    expect(isSocialPlatformId('etsy')).toBe(false);
  });
});

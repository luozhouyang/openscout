import { describe, expect, it } from 'vitest';

import {
  PLATFORM_STATUS_REPORT_MESSAGE,
  buildPlatformStatusReport,
  installPlatformStatusReporting,
  isPlatformStatusCheckMessage,
  parsePlatformStatusReport,
  type PlatformStatusReportMessage,
} from './reporting';

function page(html: string): Document {
  const doc = document.implementation.createHTMLDocument('test');
  doc.body.innerHTML = html;
  return doc;
}

describe('buildPlatformStatusReport', () => {
  it('reports a catalog page login state', () => {
    const report = buildPlatformStatusReport(
      page('<button id="expand-user-drawer-button"></button>'),
      'https://www.reddit.com/r/mugs',
    );
    expect(report).toEqual({
      type: PLATFORM_STATUS_REPORT_MESSAGE,
      platform: 'reddit',
      login: 'logged_in',
      pageUrl: 'https://www.reddit.com/r/mugs',
    });
  });

  it('reports Amazon login state on amazon.com', () => {
    const signedIn = buildPlatformStatusReport(
      page('<a id="nav-item-signout" href="/gp/sign-in.html">Sign Out</a>'),
      'https://www.amazon.com/s?k=ceramic+mug',
      'marketplace',
    );
    expect(signedIn).toEqual({
      type: PLATFORM_STATUS_REPORT_MESSAGE,
      platform: 'amazon',
      login: 'logged_in',
      pageUrl: 'https://www.amazon.com/s?k=ceramic+mug',
    });

    const signedOut = buildPlatformStatusReport(
      page('<a data-nav-role="signin" href="/ap/signin">Hello, sign in</a>'),
      'https://www.amazon.com/dp/B0DCGLKZCQ',
      'marketplace',
    );
    expect(signedOut).toMatchObject({ platform: 'amazon', login: 'logged_out' });
  });

  it('ignores hosts outside the requested platform kind', () => {
    expect(
      buildPlatformStatusReport(page('<main></main>'), 'https://www.reddit.com/', 'marketplace'),
    ).toBeUndefined();
    expect(
      buildPlatformStatusReport(page('<main></main>'), 'https://example.com/', 'social'),
    ).toBeUndefined();
  });
});

describe('parsePlatformStatusReport', () => {
  const valid: PlatformStatusReportMessage = {
    type: PLATFORM_STATUS_REPORT_MESSAGE,
    platform: 'reddit',
    login: 'logged_out',
    pageUrl: 'https://www.reddit.com/r/mugs',
  };

  it('accepts a bounded catalog-host report', () => {
    expect(parsePlatformStatusReport(valid)).toEqual(valid);
  });

  it('rejects unknown platforms, invalid login states and foreign hosts', () => {
    expect(parsePlatformStatusReport({ ...valid, platform: 'facebook' })).toBeUndefined();
    expect(
      parsePlatformStatusReport({
        ...valid,
        platform: 'amazon',
        pageUrl: 'https://www.amazon.com/s?k=ceramic+mug',
      }),
    ).toMatchObject({ platform: 'amazon', pageUrl: 'https://www.amazon.com/s?k=ceramic+mug' });
    expect(
      parsePlatformStatusReport({
        ...valid,
        platform: 'amazon',
        pageUrl: 'https://www.amazon.co.jp/dp/B0DCGLKZCQ',
      }),
    ).toBeUndefined();
    expect(
      parsePlatformStatusReport({
        ...valid,
        platform: 'amazon',
        pageUrl: 'https://www.amazon.com.example.net/dp/B0DCGLKZCQ',
      }),
    ).toBeUndefined();
    expect(parsePlatformStatusReport({ ...valid, login: 'signed-in' })).toBeUndefined();
    expect(
      parsePlatformStatusReport({ ...valid, pageUrl: 'https://example.com/' }),
    ).toBeUndefined();
    expect(
      parsePlatformStatusReport({ ...valid, pageUrl: 'https://www.tiktok.com/' }),
    ).toBeUndefined();
    expect(
      parsePlatformStatusReport({ ...valid, pageUrl: 'http://www.reddit.com/' }),
    ).toBeUndefined();
    expect(
      parsePlatformStatusReport({
        ...valid,
        pageUrl: `https://www.reddit.com/${'x'.repeat(2_100)}`,
      }),
    ).toBeUndefined();
    expect(parsePlatformStatusReport(null)).toBeUndefined();
    expect(parsePlatformStatusReport({ type: 'other' })).toBeUndefined();
  });

  it('recognizes the popup check message', () => {
    expect(isPlatformStatusCheckMessage({ type: 'platform.status.check' })).toBe(true);
    expect(isPlatformStatusCheckMessage({ type: 'platform.status.report' })).toBe(false);
  });
});

describe('installPlatformStatusReporting', () => {
  it('reports only while visible and stops after disposal', () => {
    const document = page('<div data-testid="header-profile"></div>');
    const sent: PlatformStatusReportMessage[] = [];
    let visible = false;
    const view = document.defaultView;
    const dispose = installPlatformStatusReporting({
      document,
      pageUrl: () => 'https://www.pinterest.com/',
      send: (report) => {
        sent.push(report);
      },
      isVisible: () => visible,
      ...(view === null ? {} : { target: view }),
    });

    document.defaultView?.dispatchEvent(new Event('load'));
    expect(sent).toEqual([]);

    visible = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      platform: 'pinterest',
      login: 'logged_in',
    });

    dispose();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(sent).toHaveLength(1);
  });
});

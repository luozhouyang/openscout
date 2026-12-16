import { describe, expect, it } from 'vitest';

import { listBrowserTrendSources } from './browser-trend-sources.ts';

describe('listBrowserTrendSources', () => {
  it('lists supported enabled platforms and reflects extension connectivity', () => {
    const connected = listBrowserTrendSources({ platforms: ['amazon', 'etsy'], connected: true });
    expect(connected.map((source) => source.id)).toEqual(['amazon-browser', 'etsy-browser']);
    expect(
      connected.every(
        (source) => source.kind === 'browser_capture' && source.status === 'available',
      ),
    ).toBe(true);
    const disconnected = listBrowserTrendSources({ platforms: ['temu'], connected: false });
    expect(disconnected[0]).toMatchObject({
      id: 'temu-browser',
      status: 'waiting_for_browser',
      authRequired: false,
    });
  });
  it('ignores unsupported platforms', () => {
    expect(listBrowserTrendSources({ platforms: ['unknown'], connected: true })).toEqual([]);
  });
});

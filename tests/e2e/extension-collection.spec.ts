import { expect, test } from '@playwright/test';

import { launchExtensionOrSkip } from './extension-harness.ts';

/**
 * Extension collection E2E.
 *
 * This spec loads the built MV3 extension into a real Chromium, serves the
 * captured Etsy/Temu pages from the local fixture server and drives the
 * extension's existing `pi.collect` content-script message through the popup.
 * It proves page detection, DOM extraction and the content overlay work in the
 * browser. Desktop transport, IndexedDB persistence and SQLite writes are
 * covered by the integration tests, so this spec deliberately does not invent a
 * test-only collection RPC.
 *
 * It skips (rather than fails) when the extension build or a Playwright
 * Chromium binary is absent, so a machine that never downloaded a browser can
 * still run the rest of the suite.
 */

const ETSY_SEARCH_URL = 'https://www.etsy.com/search?q=wall+art+print';

interface ChromeTab {
  id?: number;
}

interface ChromeCollectOutcome {
  ok?: boolean;
  action?: string;
  errorCode?: string;
  page?: { platform?: string; pageType?: string };
  result?: { data?: unknown[] };
}

interface ChromeApi {
  tabs: {
    query(queryInfo: { url: string }): Promise<ChromeTab[]>;
    sendMessage(tabId: number, message: unknown): Promise<ChromeCollectOutcome>;
  };
}

test('extension extracts a fixture Etsy search page and updates its overlay', async () => {
  test.setTimeout(90_000);

  const harness = await launchExtensionOrSkip(ETSY_SEARCH_URL);
  if (harness === undefined) {
    return;
  }

  try {
    const { fixtures, page } = harness;

    const fixtureVersion = await page.evaluate(() =>
      document.documentElement.getAttribute('data-fixture-version'),
    );
    expect(fixtureVersion).toBe(fixtures.version);

    const overlayHost = page.locator('product-intelligence-overlay');
    await expect(overlayHost).toBeAttached({ timeout: 20_000 });

    const panel = overlayHost.locator('[role="region"]');
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await expect(panel).toContainText('etsy');
    await expect(panel).toContainText('search');

    const { popup } = harness;
    expect(harness.extensionId.length).toBeGreaterThan(0);

    // `pi.collect` is the extension's real content-script message. Driving it
    // from the popup exercises the same extraction path the background uses
    // without introducing a production test hook.
    const outcome = await popup.evaluate(
      async ({ searchUrl }) => {
        const chromeApi = (globalThis as unknown as { chrome?: ChromeApi }).chrome;
        if (chromeApi === undefined) {
          return { error: 'chrome API is unavailable' };
        }

        const tabs = await chromeApi.tabs.query({ url: 'https://www.etsy.com/*' });
        const tab = tabs.find((candidate) => typeof candidate.id === 'number');
        if (tab?.id === undefined) {
          return { error: 'no fixture tab was found' };
        }

        const result = await chromeApi.tabs.sendMessage(tab.id, {
          type: 'pi.collect',
          taskId: 'e2e-etsy-search',
          action: 'search',
          url: searchUrl,
        });

        return {
          ok: result.ok,
          action: result.action,
          errorCode: result.errorCode,
          platform: result.page?.platform,
          pageType: result.page?.pageType,
          dataLength: Array.isArray(result.result?.data) ? result.result.data.length : 0,
        };
      },
      { searchUrl: ETSY_SEARCH_URL },
    );

    expect(outcome).toEqual({
      ok: true,
      action: 'search',
      errorCode: undefined,
      platform: 'etsy',
      pageType: 'search',
      dataLength: 6,
    });

    // The captured search fixture's first card is listing 8123456001.
    await page
      .locator('[data-listing-id="8123456001"] a.listing-link')
      .first()
      .dispatchEvent('contextmenu');

    const quickTarget = await popup.evaluate(async () => {
      const chromeApi = (globalThis as unknown as { chrome?: ChromeApi }).chrome;
      if (chromeApi === undefined) return { error: 'chrome API is unavailable' };
      const tabs = await chromeApi.tabs.query({ url: 'https://www.etsy.com/*' });
      const tab = tabs.find((candidate) => typeof candidate.id === 'number');
      if (tab?.id === undefined) return { error: 'no fixture tab was found' };
      return chromeApi.tabs.sendMessage(tab.id, { type: 'ps.quick-target' });
    });

    expect(quickTarget).toMatchObject({
      target: { url: 'https://www.etsy.com/listing/8123456001' },
    });

    const quickOutcome = await popup.evaluate(async () => {
      const chromeApi = (globalThis as unknown as { chrome?: ChromeApi }).chrome;
      if (chromeApi === undefined) return { error: 'chrome API is unavailable' };
      const tabs = await chromeApi.tabs.query({ url: 'https://www.etsy.com/*' });
      const tab = tabs.find((candidate) => typeof candidate.id === 'number');
      if (tab?.id === undefined) return { error: 'no fixture tab was found' };
      return chromeApi.tabs.sendMessage(tab.id, {
        type: 'ps.quick-extract',
        targetUrl: 'https://www.etsy.com/listing/8123456001',
        targetKind: 'card',
      });
    });

    expect(quickOutcome).toMatchObject({
      ok: true,
      action: 'search',
      result: { data: [expect.objectContaining({ externalId: '8123456001' })] },
    });

    // The content script commits the completed overlay state before it returns
    // the extraction outcome, so this assertion is deterministic.
    await expect(panel).toContainText('已完成');
    await expect(panel).toContainText('已采集');
    await expect(panel).toContainText('6');
  } finally {
    await harness.close();
  }
});

test('quick add reconstructs a card from its listing URL on an unknown page type', async () => {
  test.setTimeout(90_000);

  const harness = await launchExtensionOrSkip(
    'https://www.etsy.com/sg-en/r/curated/fresh-garden-finds',
  );
  if (harness === undefined) {
    return;
  }

  try {
    const { page, popup } = harness;
    await page.waitForSelector('[data-listing-id="8123456001"] a.listing-link', {
      timeout: 20_000,
    });
    // The fixture deliberately has no search-results wrapper, so the adapter
    // cannot classify the page even though it renders listing cards.
    expect(await page.locator('[data-search-results]').count()).toBe(0);

    await page
      .locator('[data-listing-id="8123456001"] a.listing-link')
      .first()
      .dispatchEvent('contextmenu');

    const quickTarget = await popup.evaluate(async () => {
      const chromeApi = (globalThis as unknown as { chrome?: ChromeApi }).chrome;
      if (chromeApi === undefined) return { error: 'chrome API is unavailable' };
      const tabs = await chromeApi.tabs.query({ url: 'https://www.etsy.com/*' });
      const tab = tabs.find((candidate) => typeof candidate.id === 'number');
      if (tab?.id === undefined) return { error: 'no fixture tab was found' };
      return chromeApi.tabs.sendMessage(tab.id, { type: 'ps.quick-target' });
    });

    expect(quickTarget).toMatchObject({
      target: { url: 'https://www.etsy.com/listing/8123456001' },
    });

    const quickOutcome = await popup.evaluate(async () => {
      const chromeApi = (globalThis as unknown as { chrome?: ChromeApi }).chrome;
      if (chromeApi === undefined) return { error: 'chrome API is unavailable' };
      const tabs = await chromeApi.tabs.query({ url: 'https://www.etsy.com/*' });
      const tab = tabs.find((candidate) => typeof candidate.id === 'number');
      if (tab?.id === undefined) return { error: 'no fixture tab was found' };
      return chromeApi.tabs.sendMessage(tab.id, {
        type: 'ps.quick-extract',
        targetUrl: 'https://www.etsy.com/listing/8123456001',
        targetKind: 'card',
      });
    });

    expect(quickOutcome).toMatchObject({
      ok: true,
      action: 'search',
      result: {
        data: [
          expect.objectContaining({
            externalId: '8123456001',
            title: 'Botanical Wall Art Print',
          }),
        ],
      },
    });
    expect(quickOutcome).toMatchObject({
      result: { warnings: ['页面结构未完全识别，已使用 URL 与基础信息保存'] },
    });
  } finally {
    await harness.close();
  }
});

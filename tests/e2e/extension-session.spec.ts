import { expect, test } from '@playwright/test';

import { launchExtensionOrSkip } from './extension-harness.ts';

const SESSION_SEARCH_URL = 'https://www.etsy.com/search/session-dedupe?q=session+dedupe';
const INITIAL_LISTING_IDS = ['8123457001', '8123457002', '8123457003'] as const;
const FRESH_LISTING_IDS = ['8123457101', '8123457102'] as const;

interface StoredTask {
  taskId: string;
  kind?: string;
  status: string;
  recordsCollected?: number;
  errorCode?: string;
}

interface StoredRecord {
  platform?: string;
  externalId?: string;
}

interface StoredResult {
  taskId: string;
  records: StoredRecord[];
}

/**
 * User-assisted capture E2E.
 *
 * Starts a session from the content overlay, mutates the fixture search
 * results in place (fresh cards, a duplicate identity and a removal), then
 * stops it. The extension must count each platform + externalId once and
 * persist a completed `kind: 'session'` task plus its result rows in
 * IndexedDB. No desktop app is required; desktop ingestion is covered by the
 * core/desktop integration tests.
 */
test('user-assisted capture dedupes DOM mutations and persists a completed session', async () => {
  test.setTimeout(120_000);

  const harness = await launchExtensionOrSkip(SESSION_SEARCH_URL);
  if (harness === undefined) {
    return;
  }

  try {
    const { fixtures, page, popup } = harness;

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

    const start = panel.getByTestId('session-start');
    const stop = panel.getByTestId('session-stop');
    const count = panel.getByTestId('session-count');
    const currentCount = async (): Promise<number> => Number((await count.textContent()) ?? '0');

    await expect(start).toBeVisible({ timeout: 20_000 });
    await start.click();

    // The initial container holds three cards; all enter the session.
    await expect.poll(currentCount, { timeout: 20_000 }).toBe(INITIAL_LISTING_IDS.length);

    const mutated = await page.evaluate(
      ({ freshIds }) => {
        const container = document.querySelector('[data-search-results]');
        if (!(container instanceof HTMLElement)) {
          throw new Error('missing search-results container');
        }
        const template = container.querySelector('li[data-listing-id]');
        if (!(template instanceof HTMLElement)) {
          throw new Error('missing template card');
        }

        const card = (externalId: string, title: string): HTMLElement => {
          const clone = template.cloneNode(true) as HTMLElement;
          clone.dataset.listingId = externalId;
          const link = clone.querySelector('a.listing-link');
          if (link instanceof HTMLAnchorElement) {
            link.href = `https://www.etsy.com/listing/${externalId}/session-mutation-${externalId}`;
          }
          const heading = clone.querySelector('.v2-listing-card__title');
          if (heading !== null) {
            heading.textContent = title;
          }
          const image = clone.querySelector('img');
          if (image instanceof HTMLImageElement) {
            image.src = `https://i.etsystatic.com/150/r/il/ee44ff/${externalId}/il_794xN.${externalId}_ee44.jpg`;
          }
          return clone;
        };

        container.append(
          card(freshIds[0], 'Session Mutation Print A'),
          card(freshIds[1], 'Session Mutation Print B'),
          // Same platform + externalId as an already-seen card: must not add
          // a second record.
          template.cloneNode(true),
        );
        // Removing an already-seen card changes only the DOM; the session
        // must keep counting what it already collected.
        container.querySelector('li[data-listing-id="8123457002"]')?.remove();

        // A listing card outside the search-results container must not join
        // the session, even if its markup looks collectable.
        const outside = document.createElement('ul');
        outside.append(card('8123457201', 'Outside Results Print'));
        document.body.append(outside);

        return { rendered: container.querySelectorAll('li[data-listing-id]').length };
      },
      { freshIds: FRESH_LISTING_IDS },
    );

    // 2 remaining initial cards + 2 fresh + 1 duplicate = 5 rendered cards.
    expect(mutated.rendered).toBe(5);

    // 3 initial + 2 fresh = 5 records: the duplicate and the outside card are
    // ignored, and the removed card is not subtracted.
    await expect.poll(currentCount, { timeout: 20_000 }).toBe(5);
    await page.waitForTimeout(1_500);
    expect(await currentCount()).toBe(5);

    await stop.click();
    await expect(start).toBeVisible({ timeout: 20_000 });
    await expect(count).toBeHidden();

    const persisted = await popup.evaluate(async () => {
      const request = indexedDB.open('product-intelligence');
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const readAll = <T>(store: string): Promise<T[]> =>
          new Promise<T[]>((resolve, reject) => {
            const tx = db.transaction(store, 'readonly');
            const read = tx.objectStore(store).getAll();
            read.onsuccess = () => resolve(read.result as T[]);
            read.onerror = () => reject(read.error);
          });
        const tasks = await readAll<StoredTask>('tasks');
        const results = await readAll<StoredResult>('results');
        return { tasks, results };
      } finally {
        db.close();
      }
    });

    const sessionTasks = persisted.tasks.filter((task) => task.kind === 'session');
    expect(sessionTasks).toHaveLength(1);
    const task = sessionTasks[0];
    expect(task).toBeDefined();
    if (task === undefined) {
      throw new Error('the session task was not persisted');
    }

    expect(task).toMatchObject({ status: 'completed' });
    expect(task.recordsCollected).toBeGreaterThan(0);
    expect(task.recordsCollected).toBe(INITIAL_LISTING_IDS.length + FRESH_LISTING_IDS.length);
    expect(task.errorCode).toBeUndefined();

    const rows = persisted.results.filter((row) => row.taskId === task.taskId);
    const records = rows.flatMap((row) => row.records);
    const identities = records.map(
      (record) => `${record.platform ?? ''}:${record.externalId ?? ''}`,
    );

    expect(identities).toHaveLength(INITIAL_LISTING_IDS.length + FRESH_LISTING_IDS.length);
    expect(new Set(identities).size, 'result rows must be unique by platform + externalId').toBe(
      identities.length,
    );
    expect(identities.sort()).toEqual(
      [...INITIAL_LISTING_IDS, ...FRESH_LISTING_IDS].map((id) => `etsy:${id}`).sort(),
    );

    // The URL stayed on the local fixture; nothing navigated to a marketplace.
    expect(page.url()).toContain('/search/session-dedupe');
  } finally {
    await harness.close();
  }
});

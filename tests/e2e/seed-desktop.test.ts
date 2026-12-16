import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createDatabase, type DatabaseHandle } from '@openscout/database';

import { seedDesktopUserData } from './seed-desktop.ts';

/**
 * Verifies the seed helper without Electron or the network: the helper builds a
 * real SQLite file and the assertions read it back through the same schema the
 * desktop uses.
 */
describe('seedDesktopUserData', () => {
  let userDataDir: string | undefined;
  let handle: DatabaseHandle | undefined;

  afterEach(async () => {
    handle?.close();
    handle = undefined;
    if (userDataDir !== undefined) {
      await rm(userDataDir, { recursive: true, force: true });
      userDataDir = undefined;
    }
  });

  it('writes a desktop user-data layout with deterministic rows', async () => {
    userDataDir = await mkdtemp(join(tmpdir(), 'openscout-seed-e2e-'));
    const seed = await seedDesktopUserData(userDataDir);

    expect(seed.userDataDir).toBe(userDataDir);
    expect(seed.databasePath).toBe(join(userDataDir, 'database', 'openscout.sqlite'));
    expect(seed.reportPath).toBe(join(userDataDir, 'files', 'reports', 'report-e2e.md'));

    const report = await readFile(seed.reportPath, 'utf8');
    expect(report).toContain('# Botanical Wall Art Opportunity');
    expect(report.trim().length).toBeGreaterThan(0);

    handle = createDatabase({ path: seed.databasePath });

    const platforms = handle.sqlite
      .prepare("SELECT name, enabled FROM platforms WHERE name IN ('etsy', 'temu') ORDER BY name")
      .all();
    expect(platforms).toEqual([
      { name: 'etsy', enabled: 1 },
      { name: 'temu', enabled: 1 },
    ]);

    const task = handle.sqlite
      .prepare('SELECT status, progress FROM research_tasks WHERE id = ?')
      .get(seed.ids.task);
    expect(task).toEqual({ status: 'completed', progress: 1 });
    expect(
      handle.sqlite
        .prepare('SELECT COUNT(*) AS count FROM research_task_steps WHERE task_id = ?')
        .get(seed.ids.task),
    ).toEqual({ count: 2 });

    expect(
      handle.sqlite
        .prepare('SELECT goal, status, metadata_json FROM agent_sessions WHERE id = ?')
        .get(seed.ids.session),
    ).toEqual({
      goal: 'Botanical wall art validation',
      status: 'completed',
      metadata_json: '{}',
    });
    expect(
      handle.sqlite
        .prepare(
          `SELECT role, content FROM agent_messages WHERE session_id = ? ORDER BY created_at`,
        )
        .all(seed.ids.session),
    ).toEqual([
      { role: 'user', content: 'Validate botanical wall art demand on Etsy and Temu.' },
      {
        role: 'assistant',
        content: 'Seeded E2E conversation for the botanical wall art validation.',
      },
    ]);

    expect(
      handle.sqlite
        .prepare('SELECT format, file_path FROM research_reports WHERE id = ?')
        .get(seed.ids.report),
    ).toEqual({ format: 'markdown', file_path: seed.reportPath });

    expect(
      handle.sqlite
        .prepare('SELECT score, status FROM opportunities WHERE id = ?')
        .get(seed.ids.opportunity),
    ).toEqual({ score: 78, status: 'validated' });
    expect(
      handle.sqlite
        .prepare(
          'SELECT dimension FROM opportunity_evidence WHERE opportunity_id = ? AND evidence_id = ?',
        )
        .get(seed.ids.opportunity, seed.ids.evidence),
    ).toEqual({ dimension: 'demand' });

    expect(
      handle.sqlite
        .prepare(
          `SELECT source_type, source_url, field_path, raw_value, normalized_value,
                  methodology, confidence
             FROM evidence WHERE id = ?`,
        )
        .get(seed.ids.evidence),
    ).toEqual({
      source_type: 'marketplace',
      source_url: 'https://www.etsy.com/listing/1001',
      field_path: 'price',
      raw_value: '$24.50',
      normalized_value: '24.50',
      methodology: 'deterministic E2E fixture',
      confidence: 0.95,
    });

    const listing = handle.sqlite
      .prepare('SELECT price, currency FROM platform_listings WHERE id = ?')
      .get(seed.ids.listing);
    expect(listing).toEqual({ price: 24.5, currency: 'USD' });
    expect(
      handle.sqlite
        .prepare('SELECT term, market_id FROM keywords WHERE id = ?')
        .get(seed.ids.keyword),
    ).toEqual({ term: 'botanical wall art', market_id: 'US' });
    expect(
      handle.sqlite
        .prepare('SELECT COUNT(*) AS count FROM keyword_observations WHERE keyword_id = ?')
        .get(seed.ids.keyword),
    ).toEqual({ count: 4 });
    expect(
      handle.sqlite
        .prepare('SELECT COUNT(*) AS count FROM trend_observations WHERE keyword_id = ?')
        .get(seed.ids.keyword),
    ).toEqual({ count: 4 });

    // The second market keeps cross-market leakage detectable: its keyword is
    // tagged DE and its two trend points are distinct from the US series.
    expect(
      handle.sqlite
        .prepare('SELECT term, market_id FROM keywords WHERE id = ?')
        .get(seed.ids.keywordDe),
    ).toEqual({ term: 'botanische wandkunst', market_id: 'DE' });
    expect(
      handle.sqlite
        .prepare('SELECT COUNT(*) AS count FROM trend_observations WHERE keyword_id = ?')
        .get(seed.ids.keywordDe),
    ).toEqual({ count: 2 });
    expect(
      handle.sqlite
        .prepare('SELECT COUNT(*) AS count FROM keywords WHERE id IN (?, ?)')
        .get(seed.ids.keyword, seed.ids.keywordDe),
    ).toEqual({ count: 2 });

    expect(
      handle.sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM reviews
            WHERE listing_id = ? AND evidence_id = ?`,
        )
        .get(seed.ids.listing, seed.ids.evidence),
    ).toEqual({ count: 2 });

    expect(
      handle.sqlite
        .prepare('SELECT verification_status FROM suppliers WHERE id = ?')
        .get(seed.ids.supplier),
    ).toEqual({ verification_status: 'verified' });
    expect(
      handle.sqlite
        .prepare('SELECT unit_price, currency FROM supplier_quotes WHERE id = ?')
        .get(seed.ids.quote),
    ).toEqual({ unit_price: 4.25, currency: 'USD' });

    const scenario = handle.sqlite
      .prepare('SELECT result_json FROM profit_scenarios WHERE id = ?')
      .get(seed.ids.scenario) as { result_json: string } | undefined;
    expect(scenario).toBeDefined();
    const result = JSON.parse(scenario?.result_json ?? '{}') as {
      revenue?: number;
      netProfit?: number;
    };
    expect(result.revenue).toBeGreaterThan(0);
    expect(typeof result.netProfit).toBe('number');

    const providers = JSON.parse(
      await readFile(join(userDataDir, 'ai-providers.json'), 'utf8'),
    ) as {
      version: number;
      providers: Array<Record<string, unknown>>;
    };
    expect(providers.version).toBe(1);
    expect(providers.providers).toEqual([
      {
        id: seed.ids.provider,
        name: 'E2E Provider',
        kind: 'openai',
        model: 'gpt-4o-mini',
        enabled: true,
      },
    ]);
    expect(providers.providers[0]).not.toHaveProperty('hasApiKey');
    expect(providers.providers[0]).not.toHaveProperty('apiKey');
  });

  it('is repeatable against the same directory', async () => {
    userDataDir = await mkdtemp(join(tmpdir(), 'openscout-seed-e2e-'));
    const first = await seedDesktopUserData(userDataDir);
    const second = await seedDesktopUserData(userDataDir);

    expect(second).toEqual(first);

    handle = createDatabase({ path: second.databasePath });
    expect(
      handle.sqlite
        .prepare('SELECT COUNT(*) AS count FROM platform_listings WHERE id = ?')
        .get(second.ids.listing),
    ).toEqual({ count: 1 });
    expect(
      handle.sqlite
        .prepare('SELECT COUNT(*) AS count FROM research_task_steps WHERE task_id = ?')
        .get(second.ids.task),
    ).toEqual({ count: 2 });
    expect(
      handle.sqlite
        .prepare('SELECT COUNT(*) AS count FROM keywords WHERE id IN (?, ?)')
        .get(second.ids.keyword, second.ids.keywordDe),
    ).toEqual({ count: 2 });
    expect(
      handle.sqlite
        .prepare('SELECT COUNT(*) AS count FROM agent_sessions WHERE id = ?')
        .get(second.ids.session),
    ).toEqual({ count: 1 });
    expect(
      handle.sqlite
        .prepare('SELECT COUNT(*) AS count FROM agent_messages WHERE session_id = ?')
        .get(second.ids.session),
    ).toEqual({ count: 2 });
  });
});

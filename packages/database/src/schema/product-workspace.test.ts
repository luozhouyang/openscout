import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';

let handle: ReturnType<typeof createDatabase>;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
});

afterEach(() => {
  handle.close();
});

function columns(table: string): string[] {
  return (handle.sqlite.prepare(`PRAGMA table_info('${table}')`).all() as { name: string }[]).map(
    (row) => row.name,
  );
}

function tables(): string[] {
  return (
    handle.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
      name: string;
    }[]
  ).map((row) => row.name);
}

describe('product workspace schema', () => {
  it('adds product lifecycle columns', () => {
    expect(columns('products')).toEqual(
      expect.arrayContaining(['status', 'decision', 'merged_into_id', 'notes']),
    );
  });

  it('creates the link tables', () => {
    expect(tables()).toEqual(
      expect.arrayContaining([
        'product_keywords',
        'product_competitors',
        'product_opportunities',
        'niche_listings',
      ]),
    );
  });

  it('links profit scenarios and reports to products', () => {
    expect(columns('profit_scenarios')).toContain('product_id');
    expect(columns('research_reports')).toContain('product_ids_json');
  });

  it('creates keyword research tables and the product_keywords source kind', () => {
    expect(tables()).toEqual(
      expect.arrayContaining([
        'keyword_serp_snapshots',
        'keyword_serp_results',
        'keyword_metric_estimates',
      ]),
    );
    expect(columns('product_keywords')).toContain('source_kind');
    expect(columns('keyword_serp_snapshots')).toEqual(
      expect.arrayContaining(['keyword_id', 'platform_id', 'observed_at', 'source_task_id']),
    );
    expect(columns('keyword_serp_results')).toEqual(
      expect.arrayContaining(['snapshot_id', 'position', 'result_type', 'listing_id']),
    );
    expect(columns('keyword_metric_estimates')).toEqual(
      expect.arrayContaining(['keyword_id', 'metric', 'value', 'source_id', 'method']),
    );
  });
});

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
});

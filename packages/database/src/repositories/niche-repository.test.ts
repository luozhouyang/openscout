import { NicheSchema } from '@product-scout/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { NicheRepository } from './niche-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repository: NicheRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repository = new NicheRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

function insertNiche(input: {
  id: string;
  name: string;
  marketId?: string;
  description?: string;
  createdAt?: string;
}): void {
  handle.sqlite
    .prepare(
      `INSERT INTO niches (id, name, market_id, description, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.name,
      input.marketId ?? null,
      input.description ?? null,
      input.createdAt ?? '2026-12-01T00:00:00.000Z',
    );
}

function linkKeyword(nicheId: string, keywordId: string, weight = 1): void {
  handle.sqlite
    .prepare(
      `INSERT INTO niche_keywords (niche_id, keyword_id, weight)
       VALUES (?, ?, ?)`,
    )
    .run(nicheId, keywordId, weight);
}

describe('NicheRepository.findById', () => {
  it('joins keyword links and sorts keyword ids ascending', () => {
    insertNiche({
      id: 'niche-1',
      name: 'Ceramic mugs',
      marketId: 'US',
      description: 'Handmade stoneware mugs',
    });
    linkKeyword('niche-1', 'kw-b');
    linkKeyword('niche-1', 'kw-a', 0.5);

    const niche = repository.findById('niche-1');

    expect(niche).toEqual({
      id: 'niche-1',
      name: 'Ceramic mugs',
      marketId: 'US',
      description: 'Handmade stoneware mugs',
      keywordIds: ['kw-a', 'kw-b'],
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    expect(NicheSchema.parse(niche)).toEqual(niche);
  });

  it('omits absent optional fields and returns an empty keyword cohort', () => {
    insertNiche({ id: 'niche-2', name: 'Untagged' });

    const niche = repository.findById('niche-2');

    expect(niche).toEqual({
      id: 'niche-2',
      name: 'Untagged',
      keywordIds: [],
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    expect(niche).not.toHaveProperty('marketId');
    expect(niche).not.toHaveProperty('description');
    expect(repository.findById('missing')).toBeUndefined();
  });
});

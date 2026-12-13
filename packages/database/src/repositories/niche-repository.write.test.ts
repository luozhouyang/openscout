import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { NicheRepository } from './niche-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let niches: NicheRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  niches = new NicheRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

describe('NicheRepository writes', () => {
  it('upserts a niche and replaces keyword/listing membership', () => {
    niches.upsert({ id: 'n1', name: 'Botanical wall art', marketId: 'US' });
    niches.replaceKeywords('n1', ['k1', 'k2']);
    niches.replaceListings('n1', ['l1', 'l2']);

    expect(niches.findById('n1')).toMatchObject({ id: 'n1', keywordIds: ['k1', 'k2'] });
    expect(niches.listListings('n1')).toEqual(['l1', 'l2']);
  });
});

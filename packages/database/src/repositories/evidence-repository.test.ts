import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { EvidenceRepository, type EvidenceInput } from './evidence-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repository: EvidenceRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repository = new EvidenceRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

function evidenceInput(overrides: Partial<EvidenceInput> = {}): EvidenceInput {
  return {
    id: 'ev-1',
    sourceType: 'user_provided',
    sourceId: 'run-1',
    sourceUrl: 'https://www.reddit.com/r/demo/comments/r-1/',
    observedAt: '2026-12-12T00:00:00.000Z',
    collectedAt: '2026-12-12T00:00:01.000Z',
    fieldPath: 'url',
    rawValue: 'https://www.reddit.com/r/demo/comments/r-1/',
    normalizedValue: 'https://www.reddit.com/r/demo/comments/r-1/',
    methodology: 'captured from the rendered page',
    confidence: 1,
    metadata: { adapter: 'reddit-v1' },
    ...overrides,
  };
}

describe('EvidenceRepository.insertMany', () => {
  it('batch-writes evidence and returns only inserted rows in input order', () => {
    const inserted = repository.insertMany([
      evidenceInput({ id: 'ev-1' }),
      evidenceInput({ id: 'ev-2', fieldPath: 'title' }),
      evidenceInput({ id: 'ev-1', fieldPath: 'text' }),
    ]);

    expect(inserted.map((entry) => entry.id)).toEqual(['ev-1', 'ev-2']);
    expect(inserted[0]?.fieldPath).toBe('text');

    const replay = repository.insertMany([
      evidenceInput({ id: 'ev-1', fieldPath: 'replayed' }),
      evidenceInput({ id: 'ev-3' }),
    ]);
    expect(replay.map((entry) => entry.id)).toEqual(['ev-3']);
    expect(repository.findByIds(['ev-1', 'ev-2', 'ev-3'])).toHaveLength(3);
    expect(repository.findById('ev-1')?.fieldPath).toBe('text');
  });

  it('joins a caller transaction and rolls the batch back with it', () => {
    expect(() =>
      handle.db.transaction((tx) => {
        repository.insertMany([evidenceInput({ id: 'ev-tx' })], tx);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(repository.findById('ev-tx')).toBeUndefined();
  });

  it('returns an empty list for an empty batch', () => {
    expect(repository.insertMany([])).toEqual([]);
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import {
  SocialSignalRepository,
  type InsertSocialSignalInput,
} from './social-signal-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repository: SocialSignalRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repository = new SocialSignalRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

function signalInput(overrides: Partial<InsertSocialSignalInput> = {}): InsertSocialSignalInput {
  return {
    id: 'signal-1',
    subjectType: 'listing',
    subjectId: 'listing-1',
    platform: '*',
    signalType: 'demand',
    score: 72,
    confidence: 0.8,
    sampleSize: 40,
    windowFrom: '2026-11-01T00:00:00.000Z',
    windowTo: '2026-12-01T00:00:00.000Z',
    methodology: 'local sample engagement',
    version: 'social-signal-v1',
    computedAt: '2026-12-02T00:00:00.000Z',
    evidenceIds: ['evidence-1', 'evidence-2'],
    createdAt: '2026-12-02T00:05:00.000Z',
    ...overrides,
  };
}

describe('SocialSignalRepository', () => {
  it('inserts signals in input order and keeps a missing score absent', () => {
    const records = repository.insertMany([
      signalInput(),
      signalInput({ id: 'signal-2', signalType: 'pain_point', score: undefined }),
    ]);

    expect(records.map((signal) => signal.id)).toEqual(['signal-1', 'signal-2']);
    expect(records[0]?.score).toBe(72);
    expect(records[0]?.evidenceIds).toEqual(['evidence-1', 'evidence-2']);
    expect(records[1]).not.toHaveProperty('score');
  });

  it('lists every signal for a subject newest computed first, then id ascending', () => {
    repository.insertMany([
      signalInput({ id: 'signal-demand-old', computedAt: '2026-12-01T00:00:00.000Z' }),
      signalInput({ id: 'signal-demand-new', computedAt: '2026-12-03T00:00:00.000Z' }),
      signalInput({
        id: 'signal-demand-tt',
        platform: 'tiktok',
        computedAt: '2026-12-02T00:00:00.000Z',
      }),
      signalInput({
        id: 'signal-pain',
        signalType: 'pain_point',
        computedAt: '2026-12-02T00:00:00.000Z',
      }),
      signalInput({ id: 'signal-other', subjectId: 'listing-2' }),
    ]);

    expect(repository.listBySubject('listing', 'listing-1').map((signal) => signal.id)).toEqual([
      'signal-demand-new',
      'signal-demand-tt',
      'signal-pain',
      'signal-demand-old',
    ]);
    expect(repository.listBySubject('listing', 'listing-1', 2).map((signal) => signal.id)).toEqual([
      'signal-demand-new',
      'signal-demand-tt',
    ]);
    expect(repository.listBySubject('product', 'listing-1')).toEqual([]);
  });

  it('returns the newest row per platform and signal type for a subject', () => {
    repository.insertMany([
      signalInput({ id: 'signal-demand-old', computedAt: '2026-12-01T00:00:00.000Z' }),
      signalInput({ id: 'signal-demand-new', computedAt: '2026-12-03T00:00:00.000Z' }),
      signalInput({
        id: 'signal-demand-tt',
        platform: 'tiktok',
        computedAt: '2026-12-02T00:00:00.000Z',
      }),
      signalInput({
        id: 'signal-pain',
        signalType: 'pain_point',
        computedAt: '2026-12-02T00:00:00.000Z',
      }),
      signalInput({ id: 'signal-other', subjectId: 'listing-2' }),
    ]);

    expect(
      repository.listLatestForSubject('listing', 'listing-1').map((signal) => signal.id),
    ).toEqual(['signal-demand-new', 'signal-demand-tt', 'signal-pain']);
    expect(
      repository
        .listLatestForSubject('listing', 'listing-1', { signalType: 'demand' })
        .map((signal) => signal.id),
    ).toEqual(['signal-demand-new', 'signal-demand-tt']);
    expect(
      repository
        .listLatestForSubject('listing', 'listing-1', { platform: '*' })
        .map((signal) => signal.id),
    ).toEqual(['signal-demand-new', 'signal-pain']);
    expect(repository.listLatestForSubject('listing', 'missing')).toEqual([]);
  });

  it('returns an empty list for an empty batch or database', () => {
    expect(repository.insertMany([])).toEqual([]);
    expect(repository.listBySubject('listing', 'listing-1')).toEqual([]);
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { ResearchRepository } from './research-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repo: ResearchRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repo = new ResearchRepository(handle.db);
});
afterEach(() => handle.close());

describe('ResearchRepository report documents', () => {
  it('round-trips a stored document snapshot', () => {
    repo.saveReport({
      id: 'r-doc',
      taskId: 'task-1',
      opportunityIds: [],
      format: 'markdown',
      filePath: '/tmp/r-doc.md',
      generatedAt: '2026-12-15T00:00:00.000Z',
      evidenceIds: [],
      document: { title: 'saved', customers: 'kept' },
    });
    expect(repo.findReportDocument('r-doc')).toEqual({ title: 'saved', customers: 'kept' });
  });

  it('returns undefined for legacy reports saved without a document', () => {
    repo.saveReport({
      id: 'r-legacy',
      taskId: 'task-1',
      opportunityIds: [],
      format: 'markdown',
      filePath: '/tmp/r-legacy.md',
      generatedAt: '2026-12-15T00:00:00.000Z',
      evidenceIds: [],
    });
    expect(repo.findReportDocument('r-legacy')).toBeUndefined();
    expect(repo.findReportDocument('missing')).toBeUndefined();
  });
});

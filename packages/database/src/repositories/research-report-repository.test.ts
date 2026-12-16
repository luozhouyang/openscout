import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { ResearchReportRepository } from './research-report-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repo: ResearchReportRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repo = new ResearchReportRepository(handle.db);
});
afterEach(() => handle.close());

describe('ResearchReportRepository', () => {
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

  it('deletes all reports owned by one task', () => {
    for (const id of ['r-1', 'r-2']) {
      repo.saveReport({
        id,
        taskId: 'task-1',
        opportunityIds: [],
        format: 'markdown',
        filePath: '/tmp/' + id + '.md',
        generatedAt: '2026-12-15T00:00:00.000Z',
        evidenceIds: [],
      });
    }
    repo.saveReport({
      id: 'r-other',
      taskId: 'task-2',
      opportunityIds: [],
      format: 'markdown',
      filePath: '/tmp/r-other.md',
      generatedAt: '2026-12-15T00:00:00.000Z',
      evidenceIds: [],
    });

    expect(repo.deleteReportsForTask('task-1')).toBe(2);
    expect(repo.listReports('task-1')).toEqual([]);
    expect(repo.listReports('task-2').map((report) => report.id)).toEqual(['r-other']);
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import {
  RESEARCH_COLLECTION_KIND,
  ResearchReportRepository,
} from './research-report-repository.ts';
import { TaskJobRepository } from './task-job-repository.ts';
import { ResearchRunRepository } from './research-run-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let runs: ResearchRunRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  runs = new ResearchRunRepository(handle.db);
});
afterEach(() => handle.close());

describe('ResearchRunRepository', () => {
  it('creates one run per session and updates objective', () => {
    const run = runs.create({
      sessionId: 's1',
      objective: 'wall art',
      markets: ['US'],
      platforms: ['etsy'],
      constraints: { minMargin: 0.3 },
      createdAt: '2026-12-10T00:00:00.000Z',
    });
    expect(runs.findBySessionId('s1')?.id).toBe(run.id);
    expect(() =>
      runs.create({
        sessionId: 's1',
        objective: 'other',
        markets: [],
        platforms: [],
        constraints: {},
        createdAt: '2026-12-10T00:00:00.000Z',
      }),
    ).toThrow();
    expect(runs.updateObjective(run.id, 'wall art, US only')?.objective).toBe('wall art, US only');
  });

  it('keeps notes append-only in order', () => {
    const run = runs.create({
      sessionId: 's1',
      objective: 'x',
      markets: [],
      platforms: [],
      constraints: {},
      createdAt: '2026-12-10T00:00:00.000Z',
    });
    runs.appendNote({
      researchId: run.id,
      kind: 'hypothesis',
      content: 'price gap',
      evidenceIds: [],
    });
    runs.appendNote({
      researchId: run.id,
      kind: 'finding',
      content: 'priced 94%',
      evidenceIds: ['ev-1'],
    });
    const notes = runs.listNotes(run.id);
    expect(notes.map((note) => note.kind)).toEqual(['hypothesis', 'finding']);
    expect(notes[1]?.evidenceIds).toEqual(['ev-1']);
  });

  it('upserts artifacts by kind and input hash', () => {
    const run = runs.create({
      sessionId: 's1',
      objective: 'x',
      markets: [],
      platforms: [],
      constraints: {},
      createdAt: '2026-12-10T00:00:00.000Z',
    });
    const input = {
      researchId: run.id,
      kind: 'competition' as const,
      scope: { query: 'wall art' },
      output: { topSellerShare: 0.4 },
      evidenceIds: ['ev-1'],
      unknowns: [],
      inputHash: 'h1',
      computedAt: '2026-12-10T00:00:00.000Z',
    };
    const first = runs.saveArtifact(input);
    const second = runs.saveArtifact({
      ...input,
      output: { topSellerShare: 0.5 },
      inputHash: 'h2',
    });
    expect(second.id).not.toBe(first.id);
    expect(runs.listArtifacts(run.id)).toHaveLength(2);
    expect(runs.setArtifactStatus(first.id, 'stale')?.status).toBe('stale');
  });

  it('records events and links existing collection tasks only', () => {
    const run = runs.create({
      sessionId: 's1',
      objective: 'x',
      markets: [],
      platforms: [],
      constraints: {},
      createdAt: '2026-12-10T00:00:00.000Z',
    });
    const jobs = new TaskJobRepository(handle.db);
    jobs.createJob({
      id: 'task-1',
      kind: RESEARCH_COLLECTION_KIND,
      name: 'collect wall art',
      payload: { input: { goal: 'collect wall art', platforms: ['etsy'] }, platforms: ['etsy'] },
    });
    runs.appendEvent({
      researchId: run.id,
      tool: 'analyze_competition',
      inputHash: 'h1',
      outcome: 'ok',
      durationMs: 12,
      evidenceIds: ['ev-1'],
    });
    expect(runs.listEvents(run.id)[0]?.tool).toBe('analyze_competition');
    expect(runs.linkTask(run.id, 'task-1')).toBe(true);
    expect(runs.listTaskIds(run.id)).toEqual(['task-1']);
    expect(runs.linkTask(run.id, 'task-unknown')).toBe(false);
    expect(jobs.findJob('task-unknown')).toBeUndefined();
    expect(runs.listTaskIds(run.id)).toEqual(['task-1']);
  });

  it('stores run reports under the research id', () => {
    const run = runs.create({
      sessionId: 's1',
      objective: 'x',
      markets: [],
      platforms: [],
      constraints: {},
      createdAt: '2026-12-10T00:00:00.000Z',
    });
    runs.saveReport({
      id: 'rep1',
      researchId: run.id,
      format: 'markdown',
      filePath: '/reports/rep1.md',
      generatedAt: '2026-12-10T00:00:00.000Z',
      evidenceIds: ['ev-1'],
      productIds: ['product-1'],
    });
    expect(runs.listReports(run.id)[0]?.filePath).toBe('/reports/rep1.md');
    expect(runs.listReports(run.id)[0]?.productIds).toEqual(['product-1']);
  });

  it('stores the report document snapshot for lossless re-export', () => {
    const run = runs.create({
      sessionId: 's1',
      objective: 'x',
      markets: [],
      platforms: [],
      constraints: {},
      createdAt: '2026-12-10T00:00:00.000Z',
    });
    runs.saveReport({
      id: 'rep2',
      researchId: run.id,
      format: 'markdown',
      filePath: '/reports/rep2.md',
      generatedAt: '2026-12-10T00:00:00.000Z',
      evidenceIds: [],
      document: { title: 'run report', profit: 'kept' },
    });
    expect(new ResearchReportRepository(handle.db).findReportDocument('rep2')).toEqual({
      title: 'run report',
      profit: 'kept',
    });
  });
});

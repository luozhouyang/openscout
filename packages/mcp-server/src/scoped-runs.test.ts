import type { ResearchArtifact, ResearchContext, ResearchRun } from '@product-scout/contracts';
import type { CreateResearchRunInput, ResearchRunServicePort } from '@product-scout/core';
import { AppError } from '@product-scout/shared';
import { describe, expect, it } from 'vitest';

import { scopeRuns } from './scoped-runs.ts';

const NOW = '2026-12-08T00:00:00.000Z';

function contextFor(id: string, sessionId?: string): ResearchContext {
  const research: ResearchRun = {
    id,
    ...(sessionId === undefined ? {} : { sessionId }),
    objective: 'wall art',
    markets: [],
    platforms: ['etsy'],
    constraints: {},
    status: 'open',
    createdAt: NOW,
  };
  return {
    research,
    coverage: { listings: 0, priced: 0, sellers: 0, observationPoints: 0, reviews: 0 },
    unknowns: [],
    gaps: [],
    artifacts: [],
    notes: [],
    budget: { toolCalls: 0, collections: 0, elapsedMs: 0 },
  };
}

interface FakeRuns extends ResearchRunServicePort {
  /** Inputs accepted by `create`, in call order. */
  created: CreateResearchRunInput[];
  /** Delegated writes, as `method:id`, in call order. */
  writes: string[];
}

/** Run service holding one run per session, plus one unowned run. */
function createFakeRuns(): FakeRuns {
  const contexts = new Map<string, ResearchContext>([
    ['r1', contextFor('r1', 's1')],
    ['r2', contextFor('r2', 's2')],
    ['r3', contextFor('r3')],
  ]);
  const created: CreateResearchRunInput[] = [];
  const writes: string[] = [];

  const context = (researchId: string): ResearchContext => {
    const found = contexts.get(researchId);
    if (found === undefined) {
      throw new AppError('INVALID_INPUT', `research run not found: ${researchId}`);
    }
    return found;
  };

  return {
    created,
    writes,
    create: (input) => {
      created.push(input);
      const run: ResearchRun = {
        id: `r${contexts.size + 1}`,
        ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
        objective: input.objective,
        markets: [...(input.markets ?? [])],
        platforms: [...(input.platforms ?? [])],
        constraints: {},
        status: 'open',
        createdAt: NOW,
      };
      return run;
    },
    getBySession: () => undefined,
    getContext: (researchId) => context(researchId),
    updateObjective: (researchId, objective) => {
      writes.push(`updateObjective:${researchId}`);
      return { ...context(researchId).research, objective };
    },
    note: (researchId, kind, noteContent, evidenceIds = []) => {
      writes.push(`note:${researchId}`);
      return {
        id: 'rn-1',
        researchId,
        kind,
        content: noteContent,
        evidenceIds: [...evidenceIds],
        createdAt: NOW,
      };
    },
    recordArtifact: (input) => {
      writes.push(`recordArtifact:${input.researchId}`);
      const artifact: ResearchArtifact = {
        id: 'ra-1',
        researchId: input.researchId,
        kind: input.kind,
        scope: input.scope as ResearchArtifact['scope'],
        output: input.output,
        evidenceIds: [...(input.evidenceIds ?? [])],
        unknowns: [],
        inputHash: 'hash-1',
        status: 'fresh',
        computedAt: NOW,
      };
      return artifact;
    },
    review: (researchId) => {
      writes.push(`review:${researchId}`);
      return { findings: [], checkedAt: NOW };
    },
    finalize: async (researchId) => {
      writes.push(`finalize:${researchId}`);
      return {
        status: 'published',
        reportId: 'rp-1',
        filePath: '/tmp/rp-1.md',
        confidence: 0.5,
        unknowns: [],
        nextDataToCollect: [],
        findings: [],
      };
    },
    persistOpportunities: (researchId) => {
      writes.push(`persistOpportunities:${researchId}`);
    },
    linkTask: (researchId, taskId) => {
      writes.push(`linkTask:${researchId}`);
      return taskId.length > 0;
    },
    listTaskIds: (researchId) => {
      writes.push(`listTaskIds:${researchId}`);
      return [];
    },
    saveReport: (input) => {
      writes.push(`saveReport:${input.researchId}`);
    },
    recordEvent: (input) => {
      writes.push(`recordEvent:${input.researchId}`);
    },
  };
}

/** One call per researchId-taking method, so ownership is enforced on all of them. */
const scopedCalls: Array<
  [string, (runs: ReturnType<typeof scopeRuns>, researchId: string) => unknown]
> = [
  ['getContext', (runs, researchId) => runs.getContext(researchId)],
  ['updateObjective', (runs, researchId) => runs.updateObjective(researchId, 'objective')],
  ['note', (runs, researchId) => runs.note(researchId, 'finding', 'content')],
  [
    'recordArtifact',
    (runs, researchId) =>
      runs.recordArtifact({ researchId, kind: 'market', scope: {}, output: {} }),
  ],
  ['review', (runs, researchId) => runs.review(researchId)],
  ['finalize', (runs, researchId) => runs.finalize(researchId)],
  ['persistOpportunities', (runs, researchId) => runs.persistOpportunities(researchId, [], [])],
  ['linkTask', (runs, researchId) => runs.linkTask(researchId, 't1')],
  ['listTaskIds', (runs, researchId) => runs.listTaskIds(researchId)],
  [
    'saveReport',
    (runs, researchId) =>
      runs.saveReport({
        id: 'rp-1',
        researchId,
        format: 'markdown',
        filePath: '/tmp/rp-1.md',
        generatedAt: NOW,
        evidenceIds: [],
      }),
  ],
  [
    'recordEvent',
    (runs, researchId) =>
      runs.recordEvent({ researchId, tool: 'x', inputHash: 'h', outcome: 'ok' }),
  ],
];

describe('scopeRuns', () => {
  it.each(scopedCalls)('allows %s on a run owned by the scoped session', async (_name, call) => {
    const runs = createFakeRuns();
    const scoped = scopeRuns(runs, 's1');

    await expect(
      Promise.resolve().then(async () => {
        await call(scoped, 'r1');
        return 'delegated';
      }),
    ).resolves.toBe('delegated');
  });

  it.each(scopedCalls)('refuses %s on a run owned by another session', async (_name, call) => {
    const runs = createFakeRuns();
    const scoped = scopeRuns(runs, 's1');

    await expect(Promise.resolve().then(() => call(scoped, 'r2'))).rejects.toMatchObject({
      code: 'RESEARCH_FORBIDDEN',
    });
    // Refused before any delegated write reaches the service.
    expect(runs.writes).toEqual([]);
  });

  it.each(scopedCalls)('maps %s on an unknown run to RESEARCH_NOT_FOUND', async (_name, call) => {
    const runs = createFakeRuns();
    const scoped = scopeRuns(runs, 's1');

    await expect(Promise.resolve().then(() => call(scoped, 'missing'))).rejects.toMatchObject({
      code: 'RESEARCH_NOT_FOUND',
    });
    expect(runs.writes).toEqual([]);
  });

  it('allows a run that carries no session at all', () => {
    const scoped = scopeRuns(createFakeRuns(), 's1');

    expect(scoped.getContext('r3').research.id).toBe('r3');
  });

  it('delegates create with the scoped session stamp', () => {
    const runs = createFakeRuns();
    const scoped = scopeRuns(runs, 's1');

    const run = scoped.create({ objective: 'wall art', platforms: ['etsy'] });

    expect(run.sessionId).toBe('s1');
    expect(runs.created).toEqual([{ objective: 'wall art', platforms: ['etsy'], sessionId: 's1' }]);
  });

  it('forwards niche drafts, including undefined for three-argument callers', () => {
    const runs = createFakeRuns();
    const delegated: unknown[] = [];
    runs.persistOpportunities = (_researchId, _opportunities, _evidenceIds, niches) => {
      delegated.push(niches);
    };
    const scoped = scopeRuns(runs, 's1');
    const niches = [
      {
        id: 'n1',
        name: 'Botanical wall art',
        marketIds: ['US'],
        keywords: ['botanical wall art'],
        listingIds: ['l1', 'l2'],
      },
    ];

    scoped.persistOpportunities('r1', [], [], niches);
    scoped.persistOpportunities('r1', [], []);

    expect(delegated).toEqual([niches, undefined]);
  });
});

import { describe, expect, it, vi } from 'vitest';

import type { ResearchArtifact, ResearchRun } from '@product-scout/contracts';
import type { SaveResearchArtifactInput } from '@product-scout/database';
import type { ReportDocument } from '@product-scout/report-engine';

import { ResearchRunService } from './research-run-service.ts';

function createService(options: { status?: ResearchRun['status'] } = {}) {
  const run = {
    id: 'r1',
    sessionId: 's1',
    objective: 'wall art',
    markets: [],
    platforms: ['etsy'],
    constraints: {},
    status: options.status ?? ('open' as const),
    createdAt: '2026-12-10T00:00:00.000Z',
  };
  const artifacts: ResearchArtifact[] = [];
  const repository = {
    create: vi.fn(() => run),
    findBySessionId: vi.fn(() => run),
    findById: vi.fn(() => run),
    updateStatus: vi.fn(() => run),
    updateObjective: vi.fn(() => run),
    appendNote: vi.fn((input: { researchId: string; kind: string; content: string }) => ({
      id: 'n1',
      ...input,
      evidenceIds: [],
      createdAt: run.createdAt,
    })),
    listNotes: vi.fn(() => []),
    saveArtifact: vi.fn((input: SaveResearchArtifactInput): ResearchArtifact => {
      const artifact: ResearchArtifact = {
        id: `a${artifacts.length + 1}`,
        researchId: input.researchId,
        kind: input.kind,
        scope: input.scope,
        output: input.output,
        evidenceIds: [...(input.evidenceIds ?? [])],
        unknowns: [...(input.unknowns ?? [])],
        inputHash: input.inputHash,
        status: 'fresh',
        computedAt: input.computedAt,
      };
      artifacts.push(artifact);
      return artifact;
    }),
    listArtifacts: vi.fn(() => artifacts),
    setArtifactStatus: vi.fn((id: string, status: ResearchArtifact['status']) => {
      const artifact = artifacts.find((entry) => entry.id === id);
      if (artifact === undefined) return undefined;
      artifact.status = status;
      return artifact;
    }),
    appendEvent: vi.fn((input: { researchId: string; tool: string; inputHash: string }) => ({
      id: 'e1',
      ...input,
      outcome: 'ok',
      durationMs: 0,
      evidenceIds: [],
      createdAt: run.createdAt,
    })),
    listEvents: vi.fn(() => []),
    linkTask: vi.fn(() => true),
    listTaskIds: vi.fn(() => []),
    saveReport: vi.fn(),
  };
  const writes: { document: ReportDocument; evidenceIds: string[] }[] = [];
  const writer = {
    write: vi.fn(async (input: { document: ReportDocument; evidenceIds: string[] }) => {
      writes.push(input);
      return { reportId: 'rep1', filePath: '/reports/rep1.md' };
    }),
  };
  const service = new ResearchRunService({
    runs: repository as never,
    listings: {
      list: () => [{ id: 'l1', platformId: 'etsy', price: 20, sellerId: 's1' }],
    } as never,
    observations: {
      listByListing: () => [
        { observedAt: '2026-12-01T00:00:00Z' },
        { observedAt: '2026-12-08T00:00:00Z' },
      ],
    } as never,
    reviews: { listByListing: () => [{}] } as never,
    writer,
    now: () => new Date('2026-12-10T00:00:00.000Z'),
    createId: () => 'a1',
  });
  return { service, repository, writer, writes, run, artifacts };
}

function staleArtifact(): ResearchArtifact {
  return {
    id: 'a0',
    researchId: 'r1',
    kind: 'competition',
    scope: {},
    output: { ok: true },
    evidenceIds: [],
    unknowns: [],
    inputHash: 'h0',
    status: 'stale',
    computedAt: '2026-12-10T00:00:00.000Z',
  };
}

const competitionInput = {
  researchId: 'r1',
  kind: 'competition' as const,
  scope: { query: 'wall art' },
  output: { ok: true },
  evidenceIds: ['ev-1'],
  unknowns: ['growth'],
};

describe('ResearchRunService', () => {
  it('returns context with coverage and gaps', () => {
    const { service } = createService();
    const context = service.getContext('r1');
    expect(context.coverage.listings).toBe(1);
    expect(context.gaps).toEqual([]);
  });

  it('records artifacts only with a research id', () => {
    const { service, repository } = createService();
    service.recordArtifact(competitionInput);
    expect(repository.saveArtifact).toHaveBeenCalledOnce();
  });

  it('does not append a research event, the tool-call recorder owns that', () => {
    const { service, repository } = createService();
    service.recordArtifact(competitionInput);
    expect(repository.appendEvent).not.toHaveBeenCalled();
  });

  it('marks previous artifacts of the same kind and scope stale', () => {
    const { service, artifacts } = createService();
    artifacts.push({
      ...staleArtifact(),
      id: 'a-old',
      scope: { ...competitionInput.scope },
      status: 'fresh',
    });
    service.recordArtifact(competitionInput);
    expect(artifacts.find((artifact) => artifact.id === 'a-old')?.status).toBe('stale');
  });

  it('keeps artifacts from different read tools of the same kind fresh', () => {
    const { service, artifacts } = createService();
    service.recordArtifact({
      researchId: 'r1',
      kind: 'market',
      scope: { tool: 'search_marketplace_products', query: 'wall art' },
      output: { items: 1 },
      evidenceIds: ['ev-1'],
    });
    service.recordArtifact({
      researchId: 'r1',
      kind: 'market',
      scope: { tool: 'get_listing_detail', listingId: 'l1' },
      output: { listing: 'l1' },
      evidenceIds: ['ev-1'],
    });
    expect(artifacts).toHaveLength(2);
    expect(artifacts.map((artifact) => artifact.status)).toEqual(['fresh', 'fresh']);
  });

  it('stales only the previous artifact from the same read tool', () => {
    const { service, artifacts } = createService();
    const first = service.recordArtifact({
      researchId: 'r1',
      kind: 'market',
      scope: { tool: 'search_marketplace_products', query: 'wall art' },
      output: { items: 1 },
      evidenceIds: ['ev-1'],
    });
    const other = service.recordArtifact({
      researchId: 'r1',
      kind: 'market',
      scope: { tool: 'get_listing_detail', listingId: 'l1' },
      output: { listing: 'l1' },
      evidenceIds: ['ev-1'],
    });
    const rerun = service.recordArtifact({
      researchId: 'r1',
      kind: 'market',
      scope: { tool: 'search_marketplace_products', query: 'wall art' },
      output: { items: 2 },
      evidenceIds: ['ev-1'],
    });
    expect(artifacts.find((artifact) => artifact.id === first.id)?.status).toBe('stale');
    expect(artifacts.find((artifact) => artifact.id === other.id)?.status).toBe('fresh');
    expect(rerun.status).toBe('fresh');
  });

  it('keeps listing details for different listings fresh', () => {
    const { service, artifacts } = createService();
    service.recordArtifact({
      researchId: 'r1',
      kind: 'competition',
      scope: { tool: 'get_listing_detail', listingId: 'l1' },
      output: { listingId: 'l1', price: 20 },
      evidenceIds: ['ev-1'],
    });
    service.recordArtifact({
      researchId: 'r1',
      kind: 'competition',
      scope: { tool: 'get_listing_detail', listingId: 'l2' },
      output: { listingId: 'l2', price: 30 },
      evidenceIds: ['ev-1'],
    });
    expect(artifacts).toHaveLength(2);
    expect(artifacts.map((artifact) => artifact.status)).toEqual(['fresh', 'fresh']);
  });

  it('stales the previous artifact when the same listing detail changes', () => {
    const { service, artifacts } = createService();
    const first = service.recordArtifact({
      researchId: 'r1',
      kind: 'competition',
      scope: { tool: 'get_listing_detail', listingId: 'l1' },
      output: { listingId: 'l1', price: 20 },
      evidenceIds: ['ev-1'],
    });
    const second = service.recordArtifact({
      researchId: 'r1',
      kind: 'competition',
      scope: { tool: 'get_listing_detail', listingId: 'l1' },
      output: { listingId: 'l1', price: 25 },
      evidenceIds: ['ev-1'],
    });
    expect(artifacts).toHaveLength(2);
    expect(artifacts.find((artifact) => artifact.id === first.id)?.status).toBe('stale');
    expect(second.status).toBe('fresh');
  });

  it('compares scopes independently of key order', () => {
    const { service, artifacts } = createService();
    const first = service.recordArtifact({
      researchId: 'r1',
      kind: 'market',
      scope: { tool: 'search_marketplace_products', market: 'us', query: 'wall art' },
      output: { items: 1 },
      evidenceIds: ['ev-1'],
    });
    service.recordArtifact({
      researchId: 'r1',
      kind: 'market',
      scope: { query: 'wall art', tool: 'search_marketplace_products', market: 'us' },
      output: { items: 2 },
      evidenceIds: ['ev-1'],
    });
    expect(artifacts.find((artifact) => artifact.id === first.id)?.status).toBe('stale');
  });

  it('reuses the row on a replay with identical evidence', () => {
    const { service, repository, artifacts } = createService();
    const first = service.recordArtifact(competitionInput);
    const second = service.recordArtifact(competitionInput);
    expect(repository.saveArtifact).toHaveBeenCalledOnce();
    expect(artifacts).toHaveLength(1);
    expect(second.id).toBe(first.id);
  });

  it('writes a new artifact and stales the old one when evidence changes', () => {
    const { service, repository, artifacts } = createService();
    const first = service.recordArtifact(competitionInput);
    const second = service.recordArtifact({
      ...competitionInput,
      evidenceIds: ['ev-1', 'ev-2'],
    });
    expect(repository.saveArtifact).toHaveBeenCalledTimes(2);
    expect(artifacts).toHaveLength(2);
    expect(second.id).not.toBe(first.id);
    expect(artifacts.find((artifact) => artifact.id === first.id)?.status).toBe('stale');
    expect(second.status).toBe('fresh');
  });

  it('publishes an inconclusive report when data is stale', async () => {
    const { service, repository, writer, artifacts } = createService();
    artifacts.push(staleArtifact());
    const result = await service.finalize('r1', { allowInconclusive: true });
    expect(result.status).toBe('inconclusive');
    expect(writer.write).toHaveBeenCalledOnce();
    expect(repository.saveReport).toHaveBeenCalledOnce();
    expect(repository.updateStatus).toHaveBeenCalledWith('r1', 'finalized');
  });

  it('saves the written report document snapshot with the report record', async () => {
    const { service, repository, writes, artifacts } = createService();
    artifacts.push(staleArtifact());
    await service.finalize('r1', { allowInconclusive: true });
    expect(writes[0]).toBeDefined();
    expect(repository.saveReport).toHaveBeenCalledWith(
      expect.objectContaining({ document: writes[0]!.document }),
    );
  });

  it('records the publish outcome and critic findings in the report document', async () => {
    const { service, writes, artifacts } = createService();
    artifacts.push(staleArtifact());
    await service.finalize('r1', { allowInconclusive: true });
    const risks = writes[0]?.document.risks ?? [];
    expect(risks.some((line) => line.includes('不确定发布'))).toBe(true);
    expect(risks.some((line) => line.includes('置信度'))).toBe(true);
    expect(risks.some((line) => line.includes('stale_artifact'))).toBe(true);
    expect(writes[0]?.document.executiveSummary).toContain('发布状态');
  });

  it('refuses a normal publish when the contract fails', async () => {
    const { service, repository, writer, artifacts } = createService();
    artifacts.push(staleArtifact());
    await expect(service.finalize('r1')).rejects.toMatchObject({ code: 'CONTRACT_REFUSED' });
    expect(writer.write).not.toHaveBeenCalled();
    expect(repository.saveReport).not.toHaveBeenCalled();
    expect(repository.updateStatus).not.toHaveBeenCalled();
  });

  it('refuses to finalize a run that is already finalized', async () => {
    const { service, repository, writer } = createService({ status: 'finalized' });
    await expect(service.finalize('r1')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'research run is already finalized',
    });
    expect(writer.write).not.toHaveBeenCalled();
    expect(repository.saveReport).not.toHaveBeenCalled();
  });

  it('returns whether a task was linked', () => {
    const { service, repository } = createService();
    expect(service.linkTask('r1', 'task-1')).toBe(true);
    expect(repository.linkTask).toHaveBeenCalledWith('r1', 'task-1');
  });
});

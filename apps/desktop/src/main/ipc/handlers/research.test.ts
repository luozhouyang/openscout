import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ResearchService } from '@product-scout/core';
import type {
  CollectionTaskEvent,
  ResearchContext,
  ResearchRun,
  ResearchTask,
  ResearchTaskStep,
} from '@product-scout/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RESEARCH_IPC_CHANNELS, createResearchIpcHandlers } from './research';

const TASK: ResearchTask = {
  id: 'task-1',
  name: 'wall art',
  status: 'pending',
  input: { goal: 'wall art', platforms: ['etsy'] },
  platforms: ['etsy'],
  progress: 0,
  createdAt: '2026-12-07T00:00:00.000Z',
};

const STEP: ResearchTaskStep = {
  id: 'step-1',
  taskId: 'task-1',
  name: 'Collect listings',
  status: 'pending',
  retryCount: 0,
};

const EVENT: CollectionTaskEvent = {
  id: 'event-1',
  taskId: 'task-1',
  at: '2026-12-07T00:00:00.000Z',
  level: 'info',
  type: 'created',
  message: 'Task created',
  stage: 'created',
  data: {},
};

const RUN: ResearchRun = {
  id: 'r1',
  sessionId: 's1',
  objective: 'wall art',
  markets: [],
  platforms: ['etsy'],
  constraints: {},
  status: 'open',
  createdAt: '2026-12-10T00:00:00.000Z',
};

const CONTEXT: ResearchContext = {
  research: RUN,
  coverage: { listings: 1, priced: 1, sellers: 1, observationPoints: 1, reviews: 0 },
  unknowns: [],
  gaps: [],
  artifacts: [],
  notes: [],
  budget: { toolCalls: 0, collections: 0, elapsedMs: 0 },
};

let reportsDir: string;

beforeEach(async () => {
  reportsDir = await mkdtemp(join(tmpdir(), 'research-ipc-reports-'));
});

afterEach(async () => {
  await rm(reportsDir, { recursive: true, force: true });
});

function fakeService(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    create: vi.fn(),
    list: vi.fn(() => [TASK]),
    get: vi.fn(() => TASK),
    update: vi.fn(() => ({ ...TASK, name: 'renamed' })),
    delete: vi.fn(async () => ({ deleted: true, reportFilePaths: [] })),
    start: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
    rerunStep: vi.fn(),
    steps: vi.fn(() => [STEP]),
    listEvents: vi.fn(() => [EVENT]),
    ...overrides,
  };
}

function handlersFor(service: ReturnType<typeof fakeService>) {
  return createResearchIpcHandlers({
    research: service as unknown as ResearchService,
    reportsDir,
  });
}

type RemoveReportFiles = (filePaths: readonly string[]) => Promise<void>;

/** A double that runs the handler's remover before "deleting" rows, like the real service. */
function deletingService(reportFilePaths: string[], onDeleted?: () => void) {
  return fakeService({
    delete: vi.fn(async (_id: string, options?: { removeReportFiles?: RemoveReportFiles }) => {
      await options?.removeReportFiles?.(reportFilePaths);
      onDeleted?.();
      return { deleted: true, reportFilePaths };
    }),
  });
}

describe('research IPC handlers', () => {
  it('exposes the crud channels alongside the lifecycle controls', () => {
    expect(RESEARCH_IPC_CHANNELS).toEqual([
      'research.create',
      'research.collectReviews',
      'research.list',
      'research.get',
      'research.getSummary',
      'research.updateObjective',
      'research.update',
      'research.delete',
      'research.start',
      'research.pause',
      'research.resume',
      'research.cancel',
      'research.retry',
      'research.rerunStep',
    ]);
  });

  it('delegates a review capture to the service', async () => {
    const collectReviews = vi.fn(async () => TASK);
    const service = fakeService({ collectReviews });
    const handlers = handlersFor(service);

    await expect(
      handlers['research.collectReviews']({ productId: 'p1', listingId: 'l1' }),
    ).resolves.toEqual(TASK);
    expect(collectReviews).toHaveBeenCalledWith({ productId: 'p1', listingId: 'l1' });
  });

  it('returns the task row together with its step records and event timeline', async () => {
    const service = fakeService();
    const handlers = handlersFor(service);

    await expect(handlers['research.get']({ id: 'task-1' })).resolves.toMatchObject({
      id: 'task-1',
      steps: [STEP],
      events: [EVENT],
    });
    expect(service.steps).toHaveBeenCalledWith('task-1');
    expect(service.listEvents).toHaveBeenCalledWith('task-1');
  });

  it('omits events when the service has no timeline reader', async () => {
    const service = fakeService({ listEvents: undefined });
    const handlers = handlersFor(service);

    const result = await handlers['research.get']({ id: 'task-1' });
    expect(result).toMatchObject({ id: 'task-1', steps: [STEP] });
    expect(result).not.toHaveProperty('events');
  });

  it('returns a research summary by session id', async () => {
    const updateObjective = vi.fn();
    const handlers = createResearchIpcHandlers({
      research: fakeService() as unknown as ResearchService,
      runs: {
        getBySession: (sessionId: string) => (sessionId === 's1' ? RUN : undefined),
        getContext: () => CONTEXT,
        updateObjective,
      },
    });

    const result = await handlers['research.getSummary']({ sessionId: 's1' });

    expect(result?.research.id).toBe('r1');
    expect(result?.context.coverage.listings).toBe(1);
    expect(updateObjective).not.toHaveBeenCalled();
  });

  it('returns no summary when the session has no research run', async () => {
    const handlers = createResearchIpcHandlers({
      research: fakeService() as unknown as ResearchService,
      runs: {
        getBySession: () => undefined,
        getContext: vi.fn(),
        updateObjective: vi.fn(),
      },
    });

    await expect(
      handlers['research.getSummary']({ sessionId: 'missing' }),
    ).resolves.toBeUndefined();
  });

  it('updates the run objective through the run service', async () => {
    const updated = { ...RUN, objective: 'garden wall art' };
    const updateObjective = vi.fn(() => updated);
    const handlers = createResearchIpcHandlers({
      research: fakeService() as unknown as ResearchService,
      runs: {
        getBySession: (sessionId: string) => (sessionId === 's1' ? RUN : undefined),
        getContext: () => CONTEXT,
        updateObjective,
      },
    });

    await expect(
      handlers['research.updateObjective']({ sessionId: 's1', objective: 'garden wall art' }),
    ).resolves.toEqual(updated);
    expect(updateObjective).toHaveBeenCalledWith('r1', 'garden wall art');
  });

  it('renames a task and returns the updated row', async () => {
    const service = fakeService();
    const handlers = handlersFor(service);

    await expect(
      handlers['research.update']({ id: 'task-1', name: 'renamed' }),
    ).resolves.toMatchObject({ id: 'task-1', name: 'renamed' });
    expect(service.update).toHaveBeenCalledWith('task-1', 'renamed');
  });

  it('rejects a missing task when renaming', async () => {
    const service = fakeService({ update: vi.fn(() => undefined) });
    const handlers = handlersFor(service);

    await expect(
      handlers['research.update']({ id: 'missing', name: 'renamed' }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'not_found', taskId: 'missing' },
    });
  });

  it('deletes a task and removes only report files inside the reports root', async () => {
    const filePath = join(reportsDir, 'report-1.md');
    await writeFile(filePath, '# report', 'utf8');
    const service = deletingService([filePath]);
    const handlers = handlersFor(service);

    await expect(handlers['research.delete']({ id: 'task-1' })).resolves.toEqual({
      deleted: true,
    });
    expect(service.delete).toHaveBeenCalledWith('task-1', expect.anything());
    await expect(readFile(filePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('never removes a report file outside the reports root', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'research-ipc-outside-'));
    const filePath = join(outside, 'secret.md');
    await writeFile(filePath, 'keep me', 'utf8');
    const service = deletingService([filePath]);
    const handlers = handlersFor(service);

    try {
      await expect(handlers['research.delete']({ id: 'task-1' })).resolves.toEqual({
        deleted: true,
      });
      await expect(readFile(filePath, 'utf8')).resolves.toBe('keep me');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('keeps the task when a safe report file cannot be unlinked', async () => {
    const filePath = join(reportsDir, 'report-as-directory');
    await mkdir(filePath, { recursive: true });
    let rowsDeleted = false;
    const service = deletingService([filePath], () => {
      rowsDeleted = true;
    });
    const handlers = handlersFor(service);

    await expect(handlers['research.delete']({ id: 'task-1' })).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      context: { reason: 'unlink_failed', taskId: 'task-1' },
    });
    expect(rowsDeleted).toBe(false);
  });

  it('deletes a task idempotently through the service', async () => {
    const service = fakeService();
    const handlers = handlersFor(service);

    await expect(handlers['research.delete']({ id: 'task-1' })).resolves.toEqual({
      deleted: true,
    });
    expect(service.delete).toHaveBeenCalledWith('task-1', expect.anything());

    const missing = fakeService({
      delete: vi.fn(async () => ({ deleted: false, reportFilePaths: [] })),
    });
    const missingHandlers = handlersFor(missing);
    await expect(missingHandlers['research.delete']({ id: 'task-1' })).resolves.toEqual({
      deleted: false,
    });
  });
});

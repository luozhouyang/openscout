import type { CollectResultPayload } from '@openscout/contracts';
import { ListingRepository, type DatabaseHandle } from '@openscout/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase } from '../../../../tests/fixtures/database/seed.ts';
import {
  CollectionService,
  type CollectionControlRequest,
  type CollectionTransport,
} from './collection-service.ts';

const NOW = '2026-12-07T00:00:00.000Z';

function createIds(prefix: string): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}-${counter}`;
  };
}

function payload(overrides: Partial<CollectResultPayload> = {}): CollectResultPayload {
  return {
    taskId: 'task-1',
    platform: 'etsy',
    pageUrl: 'https://www.etsy.com/search?q=wall+art',
    records: [{ externalId: '123', title: 'Wall art', url: 'https://www.etsy.com/listing/123' }],
    extractedAt: NOW,
    pageIndex: 0,
    chunkIndex: 0,
    totalChunks: 1,
    warnings: [],
    ...overrides,
  };
}

let handle: DatabaseHandle;

beforeEach(() => {
  handle = createTestDatabase();
});

afterEach(() => {
  handle.close();
});

function serviceWith(transport?: CollectionTransport): CollectionService {
  return new CollectionService({
    database: handle,
    ...(transport === undefined ? {} : { transport }),
    now: () => new Date(NOW),
    createId: createIds('control'),
  });
}

describe('CollectionService controls', () => {
  it('persists pause and propagates collect.pause to every active platform', async () => {
    const controls: CollectionControlRequest[] = [];
    const transport: CollectionTransport = {
      sendTask: () => new Promise(() => undefined),
      sendControl: async (request) => {
        controls.push(request);
      },
    };
    const service = serviceWith(transport);
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy', 'temu'] });

    await service.start(task.id);
    expect(service.status(task.id)?.status).toBe('running');

    expect((await service.pause(task.id)).status).toBe('paused');
    expect(controls.map((request) => request.action)).toEqual(['pause', 'pause']);
    expect(controls.map((request) => request.taskId).sort()).toEqual([
      `${task.id}::etsy`,
      `${task.id}::temu`,
    ]);

    // Pausing an already paused task is idempotent and sends no control twice.
    await service.pause(task.id);
    expect(controls).toHaveLength(2);
  });

  it('persists resume, sends collect.resume, and rejects resumes after cancel', async () => {
    const controls: CollectionControlRequest[] = [];
    const transport: CollectionTransport = {
      sendTask: () => new Promise(() => undefined),
      sendControl: async (request) => {
        controls.push(request);
      },
    };
    const service = serviceWith(transport);
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });

    await service.start(task.id);
    await service.pause(task.id);
    controls.length = 0;

    expect((await service.resume(task.id)).status).toBe('running');
    expect(controls).toEqual([{ taskId: `${task.id}::etsy`, action: 'resume' }]);

    // Resuming a running task is a no-op.
    await service.resume(task.id);
    expect(controls).toHaveLength(1);

    expect((await service.cancel(task.id)).status).toBe('cancelled');
    expect(controls.at(-1)).toEqual({ taskId: `${task.id}::etsy`, action: 'cancel' });
    await expect(service.resume(task.id)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('cancel is idempotent and never rewrites terminal tasks', async () => {
    const controls: CollectionControlRequest[] = [];
    const transport: CollectionTransport = {
      sendTask: () => new Promise(() => undefined),
      sendControl: async (request) => {
        controls.push(request);
      },
    };
    const service = serviceWith(transport);
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });

    await service.start(task.id);
    expect((await service.cancel(task.id)).status).toBe('cancelled');
    const count = controls.length;

    expect((await service.cancel(task.id)).status).toBe('cancelled');
    expect(controls).toHaveLength(count);
  });

  it('keeps the other platform and reports partial when one platform fails', async () => {
    const service = serviceWith();
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy', 'temu'] });

    await service.handleResult(payload({ taskId: `${task.id}::etsy` }));
    service.handleCompleted(`${task.id}::etsy`);
    service.handleFailed(`${task.id}::temu`, 'EXTRACTION_FAILED: captcha');

    expect(service.status(task.id)).toMatchObject({ status: 'partial' });
    expect(service.getStoredResultCount(task.id)).toBe(1);
    expect(new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123')).toBeDefined();
    expect(
      service.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'completed' });
    expect(
      service.steps(task.id).find((step) => step.name === 'collect_marketplace:temu'),
    ).toMatchObject({ status: 'failed', error: 'EXTRACTION_FAILED: captcha' });
  });

  it('reruns only the requested failed step and preserves the other steps', async () => {
    const sendTask = vi.fn(async (request: { taskId?: string }) => ({
      taskId: request.taskId ?? 'ext',
      chunkCount: 0,
    }));
    const service = serviceWith({ sendTask });
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy', 'temu'] });

    await service.handleResult(payload({ taskId: `${task.id}::etsy` }));
    service.handleCompleted(`${task.id}::etsy`);
    service.handleFailed(`${task.id}::temu`, 'EXTRACTION_FAILED: captcha');
    expect(service.status(task.id)?.status).toBe('partial');

    const failedStep = service
      .steps(task.id)
      .find((step) => step.name === 'collect_marketplace:temu');
    const completedStep = service
      .steps(task.id)
      .find((step) => step.name === 'collect_marketplace:etsy');

    const rerun = service.rerunStep(task.id, failedStep!.id);
    expect(rerun).toMatchObject({ id: failedStep!.id, retryCount: 1 });
    expect(rerun.status === 'pending' || rerun.status === 'running').toBe(true);
    expect(service.status(task.id)?.status).toBe('running');

    await service.whenIdle(task.id);

    expect(sendTask).toHaveBeenCalledTimes(1);
    expect(sendTask).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: `${task.id}::temu`, rerun: true }),
    );
    expect(service.status(task.id)?.status).toBe('completed');
    expect(
      service.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'completed', retryCount: 0 });
    expect(
      service.steps(task.id).find((step) => step.name === 'collect_marketplace:temu'),
    ).toMatchObject({ status: 'completed', retryCount: 1 });
    expect(completedStep?.status).toBe('completed');
  });

  it('allows rerunning a completed step but rejects pending or unknown steps', async () => {
    const sendTask = vi.fn(async (request: { taskId?: string }) => ({
      taskId: request.taskId ?? 'ext',
      chunkCount: 0,
    }));
    const service = serviceWith({ sendTask });
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });

    const pendingStep = service.steps(task.id).find((step) => step.name.startsWith('collect_'))!;
    expect(() => service.rerunStep(task.id, pendingStep.id)).toThrowError(/failed or completed/u);
    expect(() => service.rerunStep(task.id, 'missing-step')).toThrowError(/not found/u);

    await service.handleResult(payload({ taskId: `${task.id}::etsy` }));
    service.handleCompleted(`${task.id}::etsy`);

    const completedStep = service
      .steps(task.id)
      .find((step) => step.name === 'collect_marketplace:etsy')!;
    const rerun = service.rerunStep(task.id, completedStep.id);
    expect(rerun.retryCount).toBe(1);
    expect(rerun.status === 'pending' || rerun.status === 'running').toBe(true);
    await service.whenIdle(task.id);
    expect(service.status(task.id)?.status).toBe('completed');
    expect(sendTask).toHaveBeenCalledTimes(1);
  });
});

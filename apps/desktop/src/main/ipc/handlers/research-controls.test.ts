import type { ResearchService } from '@product-scout/core';
import type { ResearchTask, ResearchTaskStep } from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import { RESEARCH_CONTROL_CHANNELS, createResearchControlIpcHandlers } from './research-controls';

const TASK = {
  id: 'task-1',
  name: 'wall art',
  status: 'running',
  input: { goal: 'wall art', platforms: ['etsy'] },
  platforms: ['etsy'],
  progress: 0.1,
  createdAt: '2026-12-07T00:00:00.000Z',
} satisfies ResearchTask;

const STEP = {
  id: 'step-1',
  taskId: 'task-1',
  name: 'collect_marketplace:etsy',
  status: 'pending',
  retryCount: 1,
} satisfies ResearchTaskStep;

function fakeService() {
  return {
    pause: vi.fn(async () => ({ ...TASK, status: 'paused' as const })),
    resume: vi.fn(async () => TASK),
    cancel: vi.fn(async () => ({ ...TASK, status: 'cancelled' as const })),
    retry: vi.fn(async () => TASK),
    rerunStep: vi.fn(() => STEP),
  };
}

describe('research control IPC handlers', () => {
  it('exposes pause/resume/cancel/rerunStep channels', () => {
    expect(RESEARCH_CONTROL_CHANNELS).toEqual([
      'research.pause',
      'research.resume',
      'research.cancel',
      'research.retry',
      'research.rerunStep',
    ]);
  });

  it('delegates every control to the research service', async () => {
    const service = fakeService();
    const handlers = createResearchControlIpcHandlers(service as unknown as ResearchService);

    await expect(handlers['research.pause']({ id: 'task-1' })).resolves.toMatchObject({
      status: 'paused',
    });
    await expect(handlers['research.resume']({ id: 'task-1' })).resolves.toMatchObject({
      status: 'running',
    });
    await expect(handlers['research.cancel']({ id: 'task-1' })).resolves.toMatchObject({
      status: 'cancelled',
    });
    await expect(handlers['research.retry']({ id: 'task-1' })).resolves.toMatchObject({
      status: 'running',
    });
    await expect(
      handlers['research.rerunStep']({ taskId: 'task-1', stepId: 'step-1' }),
    ).resolves.toEqual(STEP);

    expect(service.pause).toHaveBeenCalledWith('task-1');
    expect(service.resume).toHaveBeenCalledWith('task-1');
    expect(service.cancel).toHaveBeenCalledWith('task-1');
    expect(service.retry).toHaveBeenCalledWith('task-1');
    expect(service.rerunStep).toHaveBeenCalledWith('task-1', 'step-1');
  });

  it('forwards an explicit retry mode to the research service', async () => {
    const service = fakeService();
    const handlers = createResearchControlIpcHandlers(service as unknown as ResearchService);

    await expect(
      handlers['research.retry']({ id: 'task-1', mode: 'rerun' }),
    ).resolves.toMatchObject({ status: 'running' });

    expect(service.retry).toHaveBeenCalledWith('task-1', { mode: 'rerun' });
  });
});

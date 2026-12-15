import { describe, expect, it, vi } from 'vitest';

import type { TrackingServicePort } from './tracking.ts';
import { createTrackingIpcHandlers, TRACKING_IPC_CHANNELS } from './tracking.ts';

const LIST_RESULT = { items: [], total: 0, counts: { watch: 0, pursue: 0 }, warnings: [] };
const TRACKED = {
  productId: 'p1',
  name: 'Ceramic mug',
  decision: 'watch' as const,
  platforms: ['etsy'],
  listingCount: 1,
  tracking: { cadence: 'manual' as const },
  observationCount: 0,
  nextActions: [],
};

function createService(): TrackingServicePort {
  return {
    list: vi.fn(() => LIST_RESULT),
    updateSettings: vi.fn(() => TRACKED),
    refresh: vi.fn(async () => ({ status: 'started' as const, taskId: 't1' })),
  };
}

describe('tracking IPC handlers', () => {
  it('registers exactly the tracking channels', () => {
    const handlers = createTrackingIpcHandlers({ tracking: createService() });
    expect(Object.keys(handlers).sort()).toEqual([...TRACKING_IPC_CHANNELS].sort());
  });

  it('delegates list, updateSettings and refresh unchanged', async () => {
    const service = createService();
    const handlers = createTrackingIpcHandlers({ tracking: service });

    const listInput = { stage: 'watch' as const, limit: 50, offset: 0 };
    await expect(handlers['tracking.list'](listInput)).resolves.toEqual(LIST_RESULT);
    expect(service.list).toHaveBeenCalledWith(listInput);

    const updateInput = { productId: 'p1', cadence: 'daily' as const };
    await expect(handlers['tracking.updateSettings'](updateInput)).resolves.toEqual(TRACKED);
    expect(service.updateSettings).toHaveBeenCalledWith(updateInput);

    await expect(handlers['tracking.refresh']({ productId: 'p1' })).resolves.toEqual({
      status: 'started',
      taskId: 't1',
    });
    expect(service.refresh).toHaveBeenCalledWith({ productId: 'p1' });
  });
});

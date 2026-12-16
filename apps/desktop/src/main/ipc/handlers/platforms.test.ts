import type { Platform } from '@openscout/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  listPlatforms,
  setPlatformEnabled,
  updatePlatform,
  type PlatformsService,
} from './platforms';

const PLATFORM: Platform = {
  id: 'etsy',
  name: 'etsy',
  displayName: 'Etsy',
  enabled: true,
};

function stubService(overrides: Partial<PlatformsService> = {}): PlatformsService {
  return {
    list: vi.fn(() => [PLATFORM]),
    setEnabled: vi.fn((_id, enabled) => ({ ...PLATFORM, enabled })),
    update: vi.fn((_id, displayName) => ({ ...PLATFORM, displayName })),
    ...overrides,
  };
}

describe('platform IPC handlers', () => {
  it('lists and toggles through the service', async () => {
    const service = stubService();

    await expect(listPlatforms(service)).resolves.toEqual([PLATFORM]);
    await expect(setPlatformEnabled(service, { id: 'etsy', enabled: false })).resolves.toEqual({
      ...PLATFORM,
      enabled: false,
    });
    // eslint-disable-next-line typescript/unbound-method -- vitest mock
    expect(service.setEnabled).toHaveBeenCalledWith('etsy', false);
  });

  it('updates the display name and returns the platform', async () => {
    const service = stubService();

    await expect(updatePlatform(service, { id: 'etsy', displayName: 'Etsy US' })).resolves.toEqual({
      ...PLATFORM,
      displayName: 'Etsy US',
    });
    // eslint-disable-next-line typescript/unbound-method -- vitest mock
    expect(service.update).toHaveBeenCalledWith('etsy', 'Etsy US');
  });

  it('rejects an unknown platform with INVALID_INPUT', async () => {
    const service = stubService({ update: vi.fn(() => undefined) });

    await expect(
      updatePlatform(service, { id: 'missing', displayName: 'Nope' }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'not_found', id: 'missing' },
    });
  });

  it('reports every channel as NOT_IMPLEMENTED without a service', async () => {
    await expect(listPlatforms(undefined)).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    await expect(
      setPlatformEnabled(undefined, { id: 'etsy', enabled: true }),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    await expect(
      updatePlatform(undefined, { id: 'etsy', displayName: 'Etsy' }),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
  });
});

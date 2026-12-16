import type { UpdateStatus } from '@openscout/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  checkForUpdates,
  getUpdateStatus,
  installUpdate,
  openUpdateReleasePage,
} from './update.ts';

const STATUS: UpdateStatus = {
  state: 'idle',
  currentVersion: '0.1.0',
  installable: false,
  channel: 'stable',
};

function controller() {
  return {
    getStatus: vi.fn(() => STATUS),
    check: vi.fn(async () => STATUS),
    install: vi.fn(async () => ({ ok: true })),
    openReleasePage: vi.fn(async () => ({ ok: true })),
  };
}

describe('update handlers', () => {
  it('delegates each action to the controller', async () => {
    const update = controller();

    await expect(getUpdateStatus(update)).resolves.toEqual(STATUS);
    await expect(checkForUpdates(update)).resolves.toEqual(STATUS);
    await expect(installUpdate(update)).resolves.toEqual({ ok: true });
    await expect(openUpdateReleasePage(update)).resolves.toEqual({ ok: true });

    expect(update.getStatus).toHaveBeenCalledTimes(1);
    expect(update.check).toHaveBeenCalledTimes(1);
    expect(update.install).toHaveBeenCalledTimes(1);
    expect(update.openReleasePage).toHaveBeenCalledTimes(1);
  });

  it('reports NOT_IMPLEMENTED without a controller', async () => {
    await expect(getUpdateStatus(undefined)).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    await expect(checkForUpdates(undefined)).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    await expect(installUpdate(undefined)).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    await expect(openUpdateReleasePage(undefined)).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    });
  });
});

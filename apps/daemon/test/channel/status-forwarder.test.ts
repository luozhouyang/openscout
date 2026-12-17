import { describe, expect, it, vi } from 'vitest';

import type { ChannelService } from '../../src/channel/service.ts';
import { createStatusForwarder } from '../../src/channel/status-forwarder.ts';

function makeChannel(getStatus: ChannelService['getStatus']): ChannelService {
  return {
    getStatus,
    revokePairing: vi.fn(),
    respondToPairing: vi.fn(),
    openStorePage: vi.fn(async () => ({ ok: false })),
  };
}

describe('createStatusForwarder', () => {
  it('forwards the live status to the send callback', async () => {
    const status = { installed: true, connected: true, port: 47831, auth: 'paired' as const };
    const send = vi.fn();
    const forward = createStatusForwarder({
      channel: () => makeChannel(vi.fn(async () => status)),
      send,
    });

    forward();

    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('extension.statusChanged', status);
    });
  });

  it('no-ops while the channel service is not yet built', () => {
    const send = vi.fn();
    const forward = createStatusForwarder({ channel: () => undefined, send });

    forward();

    expect(send).not.toHaveBeenCalled();
  });

  it('forwards once the channel service is assigned after construction', async () => {
    const status = { installed: false, connected: false, port: 47831, auth: 'unpaired' as const };
    let channel: ChannelService | undefined;
    const send = vi.fn();
    const forward = createStatusForwarder({ channel: () => channel, send });

    forward();
    expect(send).not.toHaveBeenCalled();

    channel = makeChannel(vi.fn(async () => status));
    forward();

    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('extension.statusChanged', status);
    });
  });
});

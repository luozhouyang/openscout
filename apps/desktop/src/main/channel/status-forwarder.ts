import type { IpcEventChannel } from '@openscout/contracts';

import type { ChannelService } from './service.ts';

export interface StatusForwarderOptions {
  /** Lazily resolves the channel service; `undefined` until the container is built. */
  channel: () => ChannelService | undefined;
  /** Sends a validated IPC event to every renderer window. */
  send: (channelName: IpcEventChannel, payload: unknown) => void;
}

/**
 * Builds the `onStatusChanged` callback shared by the container (connection
 * transitions: authenticated/disconnected) and the pairing manager (pairing
 * transitions). Both funnel here so the renderer always receives the current
 * combined status, including a fresh `connected` flag after the socket is
 * marked active.
 */
export function createStatusForwarder(options: StatusForwarderOptions): () => void {
  return () => {
    const service = options.channel();
    if (service === undefined) {
      return;
    }
    void service
      .getStatus()
      .then((status) => {
        options.send('extension.statusChanged', status);
      })
      .catch(() => {
        // A status read is best-effort; a rejection here must not surface as an
        // unhandled promise rejection.
      });
  };
}

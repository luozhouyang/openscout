import {
  EXTENSION_STORE_URL,
  RECOMMENDED_EXTENSION_VERSION,
  type ExtensionStatus,
  type RespondPairingInput,
  type RespondPairingResult,
  type RevokePairingResult,
} from '@product-scout/contracts';
import { compareSemverVersions } from '@product-scout/shared';

import type { PairingManager } from './pairing.ts';

export interface ChannelConnectionStatus {
  connected: boolean;
  pending: boolean;
  port: number;
}

export interface ChannelServiceOptions {
  pairing: PairingManager;
  status: () => ChannelConnectionStatus;
  /**
   * Revokes pairing and terminates the live authenticated socket. Routed
   * through the container, which owns the server, so a revoked extension stops
   * exchanging envelopes immediately rather than when the socket drops.
   */
  revoke: () => Promise<boolean>;
  /** Opens the store listing; omitted in tests and non-Electron shells. */
  openStorePage?: () => Promise<boolean>;
}

export interface ChannelService {
  getStatus(): Promise<ExtensionStatus>;
  revokePairing(): Promise<RevokePairingResult>;
  respondToPairing(input: RespondPairingInput): Promise<RespondPairingResult>;
  openStorePage(): Promise<{ ok: boolean }>;
}

export function createDesktopChannelService(options: ChannelServiceOptions): ChannelService {
  return {
    async getStatus() {
      const status = options.status();
      const pairing = options.pairing.status();
      const pendingRequest = options.pairing.pendingRequest;
      const comparison =
        pairing.extensionVersion === undefined
          ? undefined
          : compareSemverVersions(pairing.extensionVersion, RECOMMENDED_EXTENSION_VERSION);
      return {
        // `installed` predates the WebSocket channel and now means "paired".
        installed: pairing.auth === 'paired',
        connected: status.connected,
        port: status.port,
        auth: status.pending ? 'pending' : pairing.auth,
        ...(pendingRequest === undefined ? {} : { pendingRequest }),
        recommendedVersion: RECOMMENDED_EXTENSION_VERSION,
        storeUrl: EXTENSION_STORE_URL,
        updateRecommended: comparison === -1,
        ...(pairing.extensionId === undefined ? {} : { extensionId: pairing.extensionId }),
        ...(pairing.extensionVersion === undefined
          ? {}
          : { extensionVersion: pairing.extensionVersion }),
        ...(pairing.lastSeenAt === undefined ? {} : { lastSeenAt: pairing.lastSeenAt }),
      };
    },
    async revokePairing() {
      return { revoked: await options.revoke() };
    },
    async respondToPairing(input) {
      return { ok: await options.pairing.respondToPairing(input.requestId, input.approve) };
    },
    async openStorePage() {
      const openStorePage = options.openStorePage;
      if (openStorePage === undefined) {
        return { ok: false };
      }
      return { ok: await openStorePage() };
    },
  };
}

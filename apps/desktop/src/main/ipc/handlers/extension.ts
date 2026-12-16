import type {
  ExtensionStatus,
  RespondPairingInput,
  RespondPairingResult,
  RevokePairingResult,
} from '@openscout/contracts';
import { AppError } from '@openscout/shared';

import type { ChannelService } from '../../channel/service.ts';

/**
 * Browser extension status and pairing lifecycle.
 *
 * Status must reflect the live browser channel; pairing decisions are made by
 * the user through the renderer and forwarded to the channel service.
 */

export async function getChannelStatus(
  service: ChannelService | undefined,
): Promise<ExtensionStatus> {
  if (service === undefined) {
    throw new AppError('NOT_IMPLEMENTED', 'Browser channel is not available');
  }
  return service.getStatus();
}

export async function revokePairing(
  service: ChannelService | undefined,
): Promise<RevokePairingResult> {
  if (service === undefined) {
    throw new AppError('NOT_IMPLEMENTED', 'Browser channel is not available');
  }
  return service.revokePairing();
}

export async function respondToPairing(
  service: ChannelService | undefined,
  input: RespondPairingInput,
): Promise<RespondPairingResult> {
  if (service === undefined) {
    throw new AppError('NOT_IMPLEMENTED', 'Browser channel is not available');
  }
  return service.respondToPairing(input);
}

export async function openExtensionStorePage(
  service: ChannelService | undefined,
): Promise<{ ok: boolean }> {
  if (service === undefined) {
    throw new AppError('NOT_IMPLEMENTED', 'Browser channel is not available');
  }
  return service.openStorePage();
}

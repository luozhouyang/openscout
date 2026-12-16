import type { Platform } from '@openscout/contracts';
import { AppError } from '@openscout/shared';

/** Platform catalogue backed by the `platforms` table. */
export interface PlatformsService {
  list(): Platform[] | Promise<Platform[]>;
  setEnabled(id: string, enabled: boolean): Platform | Promise<Platform>;
  /** Returns `undefined` when the platform does not exist. */
  update(id: string, displayName: string): Platform | undefined | Promise<Platform | undefined>;
}

export async function listPlatforms(service: PlatformsService | undefined): Promise<Platform[]> {
  if (service === undefined) {
    throw new AppError('NOT_IMPLEMENTED', 'Platform catalogue is not available yet');
  }
  return service.list();
}

export async function setPlatformEnabled(
  service: PlatformsService | undefined,
  input: { id: string; enabled: boolean },
): Promise<Platform> {
  if (service === undefined) {
    throw new AppError('NOT_IMPLEMENTED', 'Platform catalogue is not available yet');
  }
  return service.setEnabled(input.id, input.enabled);
}

export async function updatePlatform(
  service: PlatformsService | undefined,
  input: { id: string; displayName: string },
): Promise<Platform> {
  if (service === undefined) {
    throw new AppError('NOT_IMPLEMENTED', 'Platform catalogue is not available yet');
  }
  const platform = await service.update(input.id, input.displayName);
  if (platform === undefined) {
    throw new AppError('INVALID_INPUT', `platform not found: ${input.id}`, {
      context: { reason: 'not_found', id: input.id },
    });
  }
  return platform;
}

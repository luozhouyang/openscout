import type { UpdateStatus } from '@openscout/contracts';
import { AppError } from '@openscout/shared';

/** The main-process surface the IPC layer may call. */
export interface UpdateController {
  getStatus(): UpdateStatus;
  check(): Promise<UpdateStatus>;
  install(): Promise<{ ok: boolean }>;
  openReleasePage(): Promise<{ ok: boolean }>;
}

function requireUpdates(service: UpdateController | undefined): UpdateController {
  if (service === undefined) {
    throw new AppError('NOT_IMPLEMENTED', 'Application updates are not available');
  }
  return service;
}

export async function getUpdateStatus(
  service: UpdateController | undefined,
): Promise<UpdateStatus> {
  return requireUpdates(service).getStatus();
}

export async function checkForUpdates(
  service: UpdateController | undefined,
): Promise<UpdateStatus> {
  return requireUpdates(service).check();
}

export async function installUpdate(
  service: UpdateController | undefined,
): Promise<{ ok: boolean }> {
  return requireUpdates(service).install();
}

export async function openUpdateReleasePage(
  service: UpdateController | undefined,
): Promise<{ ok: boolean }> {
  return requireUpdates(service).openReleasePage();
}

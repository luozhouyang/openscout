import type { AppInfo } from '@openscout/contracts';
import { AppError } from '@openscout/shared';

/**
 * Read-only application metadata used by `app.getInfo`.
 *
 * The desktop container supplies this from Electron's `app` module and
 * `appPaths`; IPC never reaches into Electron directly so the router stays
 * testable without an Electron runtime.
 */
export interface AppService {
  getInfo(): AppInfo | Promise<AppInfo>;
}

export async function getAppInfo(service: AppService | undefined): Promise<AppInfo> {
  if (service === undefined) {
    throw new AppError('NOT_IMPLEMENTED', 'Application information is not available yet');
  }
  return service.getInfo();
}

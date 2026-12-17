import type { UpdateStatus } from '@openscout/contracts';

export interface UpdateController {
  getStatus(): UpdateStatus;
  check(): Promise<UpdateStatus>;
  install(): Promise<{ ok: boolean }>;
  openReleasePage(): Promise<{ ok: boolean }>;
}

/** The daemon has no self-updater; report an explicit disabled status. */
export class DaemonUpdateService implements UpdateController {
  readonly #status: UpdateStatus;

  constructor(currentVersion: string) {
    this.#status = {
      state: 'disabled',
      currentVersion: currentVersion.length > 0 ? currentVersion : '0.0.0',
      installable: false,
      channel: 'stable',
      disabledReason: 'unsupported-platform',
    };
  }

  getStatus(): UpdateStatus {
    return this.#status;
  }

  async check(): Promise<UpdateStatus> {
    return this.#status;
  }

  async install(): Promise<{ ok: boolean }> {
    return { ok: false };
  }

  async openReleasePage(): Promise<{ ok: boolean }> {
    return { ok: false };
  }
}

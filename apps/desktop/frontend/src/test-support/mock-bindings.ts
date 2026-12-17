import { vi } from 'vitest';

import type { BindingApiDeps, SystemBindingService } from '../lib/binding-api';

type MockFunction = ReturnType<typeof vi.fn>;

export type SystemBindingMocks = {
  [K in keyof SystemBindingService]: MockFunction;
};

export interface BindingMocks {
  system: SystemBindingMocks;
}

/**
 * Creates vi.fn mocks for the generated SystemService binding methods with
 * schema-shaped default resolved values. Tests can override individual
 * methods with mockResolvedValue/mockRejectedValue.
 */
export function createSystemServiceMocks(): SystemBindingMocks {
  return {
    GetAppInfo: vi.fn().mockResolvedValue({
      name: 'OpenScout',
      version: '0.0.0-test',
      isPackaged: false,
      platform: 'darwin',
      userDataPath: '/tmp/openscout-test',
    }),
    GetAutostart: vi.fn().mockResolvedValue({
      enabled: false,
      supported: false,
    }),
    SetAutostart: vi.fn().mockResolvedValue({
      enabled: true,
      supported: true,
    }),
    CheckUpdate: vi.fn().mockResolvedValue({
      state: 'idle',
      version: '0.0.0-test',
      currentVersion: '0.0.0-test',
      installable: false,
      channel: 'stable',
    }),
    GetUpdateStatus: vi.fn().mockResolvedValue({
      state: 'idle',
      version: '0.0.0-test',
      currentVersion: '0.0.0-test',
      installable: false,
      channel: 'stable',
    }),
    InstallUpdate: vi.fn().mockResolvedValue({ ok: false }),
    OpenReleasePage: vi.fn().mockResolvedValue({ ok: true }),
  };
}

/** Creates binding deps suitable for createBindingApi() injection. */
export function createBindingMocks(
  overrides: { system?: Partial<SystemBindingMocks> } = {},
): BindingMocks {
  return {
    system: {
      ...createSystemServiceMocks(),
      ...overrides.system,
    },
  };
}

/** Narrows mocked deps for direct injection into createBindingApi. */
export function toBindingApiDeps(mocks: BindingMocks): BindingApiDeps {
  // vi.fn() mocks are callable; cast across the test-only seam.
  return { system: mocks.system as unknown as NonNullable<BindingApiDeps['system']> };
}

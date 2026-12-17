import type { ApiOperations } from '@openscout/api-client';
import type {
  AppGetInfoOutput,
  AutostartGetInput,
  AutostartGetOutput,
  AutostartSetInput,
  AutostartSetOutput,
  UpdateCheckInput,
  UpdateCheckOutput,
  UpdateGetStatusInput,
  UpdateGetStatusOutput,
  UpdateOpenReleasePageInput,
  UpdateOpenReleasePageOutput,
} from '@openscout/api-schema';

import { IpcClientError, normalizeIpcError } from './ipc';

/**
 * Raw AppInfo returned by the generated Wails SystemService binding.
 * Kept structural so tests and generated classes both satisfy it.
 */
export interface AppInfoBindingDTO {
  name: string;
  version: string;
  isPackaged: boolean;
  platform: string;
  userDataPath: string;
}

/** Raw AutoStartStatus returned by the generated Wails SystemService binding. */
export interface AutoStartStatusBindingDTO {
  enabled: boolean;
  supported: boolean;
  path?: string;
}

/** Raw UpdateStatus returned by the generated Wails SystemService binding. */
export interface UpdateStatusBindingDTO {
  state: string;
  /** Legacy Go DTO field; normalized to currentVersion by the adapter. */
  version?: string;
  currentVersion?: string;
  installable: boolean;
  disabledReason?: string;
  availableVersion?: string;
  releaseUrl?: string;
  releaseNotes?: string;
  checkedAt?: string;
  channel?: string;
}

/**
 * Subset of the generated Wails SystemService binding module consumed by the
 * adapter. Generated functions return CancellablePromise, which extends
 * Promise, so they satisfy these signatures directly.
 */
export interface SystemBindingService {
  GetAppInfo(): Promise<AppInfoBindingDTO>;
  GetAutostart(): Promise<AutoStartStatusBindingDTO>;
  SetAutostart(input: { enabled: boolean }): Promise<AutoStartStatusBindingDTO>;
  CheckUpdate(): Promise<UpdateStatusBindingDTO>;
  GetUpdateStatus(): Promise<UpdateStatusBindingDTO>;
  OpenReleasePage(): Promise<{ ok: boolean }>;
}

/**
 * Injectable binding dependencies. Each service/method is optional so tests
 * can override only the binding under test; missing methods fall back to the
 * generated Wails binding module loaded lazily on first call.
 */
export interface BindingApiDeps {
  system?: Partial<SystemBindingService>;
}

/**
 * Shape compatibility with the retained api-client operation subset.
 * update.install is intentionally omitted until a corresponding generated
 * binding lands on the Go side.
 */
export type BindingApi = Pick<ApiOperations, 'app' | 'autostart'> & {
  update: Pick<ApiOperations['update'], 'check' | 'getStatus' | 'openReleasePage'>;
};

/**
 * Converts a rejected Wails binding promise into the shared IpcClientError
 * shape. Structured Go errors use the same __PI_IPC_ERROR__: prefix as IPC.
 */
export function normalizeBindingError(error: unknown): IpcClientError {
  if (error instanceof IpcClientError) {
    return error;
  }
  if (error instanceof Error || typeof error === 'string') {
    return normalizeIpcError(error);
  }
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') {
      return normalizeIpcError(new Error(message));
    }
  }
  return normalizeIpcError(error);
}

/** Runs a binding call and normalizes any rejection to IpcClientError. */
export async function wrapBindingCall<T>(operation: () => Promise<T> | T): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw normalizeBindingError(error);
  }
}

interface GeneratedBindingsModule {
  SystemService?: Partial<SystemBindingService>;
}

let generatedSystemPromise: Promise<SystemBindingService> | undefined;

function importGeneratedSystemService(): Promise<SystemBindingService> {
  if (generatedSystemPromise !== undefined) {
    return generatedSystemPromise;
  }
  // Using a variable specifier with @vite-ignore keeps this module importable
  // in tests/builds where the generated module (and @wailsio/runtime) is not
  // resolvable yet. Once the runtime dependency is wired, callers can inject
  // the generated SystemService through createBindingApi({ system }).
  const specifier =
    '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/index';
  generatedSystemPromise = import(/* @vite-ignore */ specifier)
    .then((module) => {
      const generated = module as GeneratedBindingsModule;
      const service = generated.SystemService ?? (module as Partial<SystemBindingService>);
      if (typeof service?.GetAppInfo !== 'function') {
        throw new Error('Generated SystemService bindings are unavailable');
      }
      return service as SystemBindingService;
    })
    .catch((error: unknown) => {
      generatedSystemPromise = undefined;
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Wails generated SystemService bindings are not available: ${detail}`);
    });
  return generatedSystemPromise;
}

async function resolveSystemMethod<K extends keyof SystemBindingService>(
  overrides: Partial<SystemBindingService> | undefined,
  name: K,
): Promise<SystemBindingService[K]> {
  const override = overrides?.[name];
  if (typeof override === 'function') {
    return override.bind(overrides) as SystemBindingService[K];
  }
  const service = await importGeneratedSystemService();
  const method = service[name];
  if (typeof method !== 'function') {
    throw new Error(`Generated binding SystemService.${String(name)} is not available`);
  }
  return method.bind(service) as SystemBindingService[K];
}

function normalizeAppInfo(raw: AppInfoBindingDTO): AppGetInfoOutput {
  return {
    name: raw.name,
    version: raw.version,
    isPackaged: Boolean(raw.isPackaged),
    platform: raw.platform as AppGetInfoOutput['platform'],
    userDataPath: raw.userDataPath,
  };
}

function normalizeAutoStartStatus(
  raw: AutoStartStatusBindingDTO,
): AutostartGetOutput {
  return {
    enabled: Boolean(raw.enabled),
    supported: Boolean(raw.supported),
    ...(raw.path === undefined || raw.path === '' ? {} : { path: raw.path }),
  };
}

function normalizeUpdateStatus(raw: UpdateStatusBindingDTO): UpdateCheckOutput {
  const currentVersion = raw.currentVersion ?? raw.version ?? '';
  const status: UpdateCheckOutput = {
    state: raw.state as UpdateCheckOutput['state'],
    currentVersion,
    installable: Boolean(raw.installable),
    channel: 'stable',
  };
  if (raw.disabledReason !== undefined && raw.disabledReason !== '') {
    status.disabledReason = raw.disabledReason as UpdateCheckOutput['disabledReason'];
  }
  if (raw.availableVersion !== undefined && raw.availableVersion !== '') {
    status.availableVersion = raw.availableVersion;
  }
  if (raw.releaseUrl !== undefined && raw.releaseUrl !== '') {
    status.releaseUrl = raw.releaseUrl;
  }
  if (raw.releaseNotes !== undefined) {
    status.releaseNotes = raw.releaseNotes;
  }
  if (raw.checkedAt !== undefined && raw.checkedAt !== '') {
    status.checkedAt = raw.checkedAt;
  }
  return status;
}

/**
 * Builds the operation adapter backed by Wails generated bindings.
 * The returned shape matches the retained api-client resource methods so
 * callers can keep using useApiQuery/apiClient without changing call sites.
 */
export function createBindingApi(overrides: BindingApiDeps = {}): BindingApi {
  const system = overrides.system;
  return {
    app: {
      getInfo: () =>
        wrapBindingCall(async () => {
          const GetAppInfo = await resolveSystemMethod(system, 'GetAppInfo');
          return normalizeAppInfo(await GetAppInfo());
        }),
    },
    autostart: {
      get: () =>
        wrapBindingCall(async () => {
          const GetAutostart = await resolveSystemMethod(system, 'GetAutostart');
          return normalizeAutoStartStatus(await GetAutostart());
        }),
      set: (input: AutostartSetInput) =>
        wrapBindingCall(async () => {
          const SetAutostart = await resolveSystemMethod(system, 'SetAutostart');
          return normalizeAutoStartStatus(
            await SetAutostart({ enabled: Boolean(input?.enabled) }),
          );
        }),
    },
    update: {
      check: (_input?: UpdateCheckInput) =>
        wrapBindingCall(async () => {
          const CheckUpdate = await resolveSystemMethod(system, 'CheckUpdate');
          return normalizeUpdateStatus(await CheckUpdate());
        }),
      getStatus: (_input?: UpdateGetStatusInput) =>
        wrapBindingCall(async () => {
          const GetUpdateStatus = await resolveSystemMethod(system, 'GetUpdateStatus');
          return normalizeUpdateStatus(await GetUpdateStatus());
        }),
      openReleasePage: (_input?: UpdateOpenReleasePageInput) =>
        wrapBindingCall(async () => {
          const OpenReleasePage = await resolveSystemMethod(system, 'OpenReleasePage');
          const result = await OpenReleasePage();
          return { ok: Boolean(result?.ok) } satisfies UpdateOpenReleasePageOutput;
        }),
    },
  };
}

/** Default lazy instance; safe to import in tests without generated bindings. */
export const bindingApi: BindingApi = createBindingApi();

export default bindingApi;

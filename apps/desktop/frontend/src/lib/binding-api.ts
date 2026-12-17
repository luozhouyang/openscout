import type { ApiOperations } from '@openscout/api-client';
import type * as ApiTypes from '@openscout/api-schema';
import { EXTENSION_STORE_URL } from '@openscout/contracts';

import type * as DatabaseServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/databaseservice';
import type * as ExtensionServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/extensionservice';
import type * as PlatformsServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/platformsservice';
import type * as ProductsServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/productsservice';
import type * as ProfitServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/profitservice';
import type * as ReportsServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/reportsservice';
import { IpcClientError, normalizeIpcError } from './ipc';
import { defaultOpenWindow } from './wails-runtime';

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
 * Maps a generated binding module (whose functions return CancellablePromise)
 * to the same methods returning a plain Promise, which is what the adapter
 * injects in tests and consumes at runtime.
 */
type BindingModuleShape<Module> = {
  [K in keyof Module as Module[K] extends (...args: never[]) => unknown ? K : never]: Module[K] extends (
    ...args: infer Args
  ) => Promise<infer Result>
    ? (...args: Args) => Promise<Result>
    : never;
};

export type ExtensionBindingService = BindingModuleShape<typeof ExtensionServiceModule>;
export type DatabaseBindingService = BindingModuleShape<typeof DatabaseServiceModule>;
export type PlatformsBindingService = BindingModuleShape<typeof PlatformsServiceModule>;
export type ProductsBindingService = BindingModuleShape<typeof ProductsServiceModule>;
export type ProfitBindingService = BindingModuleShape<typeof ProfitServiceModule>;
export type ReportsBindingService = BindingModuleShape<typeof ReportsServiceModule>;

/**
 * Injectable binding dependencies. Each service/method is optional so tests
 * can override only the binding under test; missing methods fall back to the
 * generated Wails binding module loaded lazily on first call.
 */
export interface BindingApiDeps {
  system?: Partial<SystemBindingService>;
  extension?: Partial<ExtensionBindingService>;
  database?: Partial<DatabaseBindingService>;
  platforms?: Partial<PlatformsBindingService>;
  products?: Partial<ProductsBindingService>;
  profit?: Partial<ProfitBindingService>;
  reports?: Partial<ReportsBindingService>;
  /** Browser-opener seam; defaults to window.open. */
  openWindow?: (url: string) => void;
}

/**
 * Shape compatibility with the retained api-client operation subset.
 * update.install and the un-migrated product/report operations stay on the
 * legacy api-client until corresponding generated bindings land on the Go side.
 */
export type BindingApi = Pick<
  ApiOperations,
  'app' | 'autostart' | 'extension' | 'database' | 'platforms' | 'profit'
> & {
  update: Pick<ApiOperations['update'], 'check' | 'getStatus' | 'openReleasePage'>;
  products: Pick<
    ApiOperations['products'],
    | 'archive'
    | 'delete'
    | 'get'
    | 'getEvidence'
    | 'list'
    | 'listKeywordFacets'
    | 'listMatches'
    | 'merge'
    | 'resolveMatch'
    | 'split'
    | 'update'
    | 'updateCompetitors'
    | 'updateKeywords'
    | 'updateOpportunities'
  >;
  reports: Pick<
    ApiOperations['reports'],
    'delete' | 'export' | 'generateForProduct' | 'list' | 'open'
  >;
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

/**
 * Converts generated Wails model instances (which may carry null for absent
 * optional Go pointers) into plain JSON-style objects matching the frontend
 * schema: class prototypes are stripped and null/undefined optional fields are
 * omitted so they read as absent rather than null.
 */
export function normalizeBindingOutput<T>(value: unknown): T {
  if (value === null || value === undefined) {
    return undefined as T;
  }
  if (Array.isArray(value)) {
    return value
      .filter((entry) => entry !== null && entry !== undefined)
      .map((entry) => normalizeBindingOutput(entry)) as T;
  }
  if (typeof value === 'object') {
    const normalized: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === null || entry === undefined) {
        continue;
      }
      normalized[key] = normalizeBindingOutput(entry);
    }
    return normalized as T;
  }
  return value as T;
}

interface GeneratedBindingsModule {
  [key: string]: unknown;
  SystemService?: Partial<SystemBindingService>;
}

type BindingServiceName =
  | 'system'
  | 'extension'
  | 'database'
  | 'platforms'
  | 'products'
  | 'profit'
  | 'reports';

const bindingServiceModuleNames: Record<BindingServiceName, string> = {
  system: 'SystemService',
  extension: 'ExtensionService',
  database: 'DatabaseService',
  platforms: 'PlatformsService',
  products: 'ProductsService',
  profit: 'ProfitService',
  reports: 'ReportsService',
};

let generatedBindingsPromise: Promise<GeneratedBindingsModule> | undefined;

function importGeneratedBindings(): Promise<GeneratedBindingsModule> {
  if (generatedBindingsPromise !== undefined) {
    return generatedBindingsPromise;
  }
  // Literal dynamic import so Vite bundles the generated bindings (and the
  // @wailsio/runtime dependency they use) for the desktop renderer.
  const promise = import('../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/index')
    .then((module) => module as unknown as GeneratedBindingsModule)
    .catch((error: unknown) => {
      generatedBindingsPromise = undefined;
      throw error;
    });
  generatedBindingsPromise = promise;
  return promise;
}

async function resolveBindingMethod(
  service: BindingServiceName,
  overrides: object | undefined,
  methodNames: readonly string[],
): Promise<(...args: unknown[]) => unknown> {
  if (overrides !== undefined) {
    const record = overrides as Record<string, unknown>;
    for (const name of methodNames) {
      const candidate = record[name];
      if (typeof candidate === 'function') {
        return candidate.bind(overrides) as (...args: unknown[]) => unknown;
      }
    }
  }

  const moduleName = bindingServiceModuleNames[service];
  const module = await importGeneratedBindings().catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Wails generated ${moduleName} bindings are not available: ${detail}`);
  });
  const rawModule = module as unknown as Record<string, unknown>;
  const candidateService = rawModule[moduleName];
  const serviceObject =
    candidateService !== undefined && candidateService !== null
      ? (candidateService as Record<string, unknown>)
      : rawModule;
  for (const name of methodNames) {
    const method = serviceObject[name];
    if (typeof method === 'function') {
      return (method as (...args: unknown[]) => unknown).bind(serviceObject);
    }
  }
  throw new Error(
    `Generated binding ${moduleName}.${methodNames[0] ?? ''} is not available`,
  );
}

async function callBinding<T>(
  service: BindingServiceName,
  overrides: object | undefined,
  methodNames: readonly string[],
  args: readonly unknown[] = [],
): Promise<T> {
  const method = await resolveBindingMethod(service, overrides, methodNames);
  return (await method(...args)) as T;
}

function normalizeAppInfo(raw: AppInfoBindingDTO): ApiTypes.AppGetInfoOutput {
  return {
    name: raw.name,
    version: raw.version,
    isPackaged: Boolean(raw.isPackaged),
    platform: raw.platform as ApiTypes.AppGetInfoOutput['platform'],
    userDataPath: raw.userDataPath,
  };
}

function normalizeAutoStartStatus(
  raw: AutoStartStatusBindingDTO,
): ApiTypes.AutostartGetOutput {
  return {
    enabled: Boolean(raw.enabled),
    supported: Boolean(raw.supported),
    ...(raw.path === undefined || raw.path === '' ? {} : { path: raw.path }),
  };
}

function normalizeUpdateStatus(raw: UpdateStatusBindingDTO): ApiTypes.UpdateCheckOutput {
  const currentVersion = raw.currentVersion ?? raw.version ?? '';
  const status: ApiTypes.UpdateCheckOutput = {
    state: raw.state as ApiTypes.UpdateCheckOutput['state'],
    currentVersion,
    installable: Boolean(raw.installable),
    channel: 'stable',
  };
  if (raw.disabledReason !== undefined && raw.disabledReason !== '') {
    status.disabledReason = raw.disabledReason as ApiTypes.UpdateCheckOutput['disabledReason'];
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
  const extension = overrides.extension;
  const database = overrides.database;
  const platforms = overrides.platforms;
  const products = overrides.products;
  const profit = overrides.profit;
  const reports = overrides.reports;
  const openWindow = overrides.openWindow ?? defaultOpenWindow;

  return {
    app: {
      getInfo: () =>
        wrapBindingCall(async () => {
          const GetAppInfo = await resolveBindingMethod('system', system, ['GetAppInfo']);
          return normalizeAppInfo((await GetAppInfo()) as AppInfoBindingDTO);
        }),
    },
    autostart: {
      get: () =>
        wrapBindingCall(async () => {
          const GetAutostart = await resolveBindingMethod('system', system, ['GetAutostart']);
          return normalizeAutoStartStatus((await GetAutostart()) as AutoStartStatusBindingDTO);
        }),
      set: (input: ApiTypes.AutostartSetInput) =>
        wrapBindingCall(async () => {
          const SetAutostart = await resolveBindingMethod('system', system, ['SetAutostart']);
          return normalizeAutoStartStatus(
            (await SetAutostart({ enabled: Boolean(input?.enabled) })) as AutoStartStatusBindingDTO,
          );
        }),
    },
    update: {
      check: (_input?: ApiTypes.UpdateCheckInput) =>
        wrapBindingCall(async () => {
          const CheckUpdate = await resolveBindingMethod('system', system, ['CheckUpdate']);
          return normalizeUpdateStatus((await CheckUpdate()) as UpdateStatusBindingDTO);
        }),
      getStatus: (_input?: ApiTypes.UpdateGetStatusInput) =>
        wrapBindingCall(async () => {
          const GetUpdateStatus = await resolveBindingMethod('system', system, ['GetUpdateStatus']);
          return normalizeUpdateStatus((await GetUpdateStatus()) as UpdateStatusBindingDTO);
        }),
      openReleasePage: (_input?: ApiTypes.UpdateOpenReleasePageInput) =>
        wrapBindingCall(async () => {
          const OpenReleasePage = await resolveBindingMethod('system', system, ['OpenReleasePage']);
          const result = (await OpenReleasePage()) as { ok?: boolean };
          return { ok: Boolean(result?.ok) } satisfies ApiTypes.UpdateOpenReleasePageOutput;
        }),
    },
    extension: {
      getStatus: (_input?: ApiTypes.ExtensionGetStatusInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ExtensionGetStatusOutput>(
            await callBinding('extension', extension, ['GetStatus']),
          ),
        ),
      openStorePage: (_input?: ApiTypes.ExtensionOpenStorePageInput) =>
        wrapBindingCall(async () => {
          const result = normalizeBindingOutput<ApiTypes.ExtensionOpenStorePageOutput>(
            await callBinding('extension', extension, ['OpenStorePage']),
          );
          if (result.ok) {
            openWindow(EXTENSION_STORE_URL);
          }
          return result;
        }),
      respondPairing: (input: ApiTypes.ExtensionRespondPairingInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ExtensionRespondPairingOutput>(
            await callBinding('extension', extension, ['RespondPairing'], [input]),
          ),
        ),
      revokePairing: (_input?: ApiTypes.ExtensionRevokePairingInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ExtensionRevokePairingOutput>(
            await callBinding('extension', extension, ['RevokePairing']),
          ),
        ),
    },
    database: {
      getInfo: (_input?: ApiTypes.DatabaseGetInfoInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.DatabaseGetInfoOutput>(
            await callBinding('database', database, ['GetInfo']),
          ),
        ),
      backup: (input: ApiTypes.DatabaseBackupInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.DatabaseBackupOutput>(
            await callBinding('database', database, ['Backup'], [input]),
          ),
        ),
    },
    platforms: {
      list: (_input?: ApiTypes.PlatformsListInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.PlatformsListOutput>(
            await callBinding('platforms', platforms, ['ListPlatforms', 'List']),
          ),
        ),
      setEnabled: (input: ApiTypes.PlatformsSetEnabledInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.PlatformsSetEnabledOutput>(
            await callBinding('platforms', platforms, ['SetPlatformEnabled', 'SetEnabled'], [input]),
          ),
        ),
      update: (input: ApiTypes.PlatformsUpdateInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.PlatformsUpdateOutput>(
            await callBinding('platforms', platforms, ['UpdatePlatform', 'Update'], [input]),
          ),
        ),
    },
    products: {
      list: (input: ApiTypes.ProductsListInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsListOutput>(
            await callBinding('products', products, ['ListProducts'], [input]),
          ),
        ),
      get: (input: ApiTypes.ProductsGetInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsGetOutput>(
            await callBinding('products', products, ['GetProduct'], [input]),
          ),
        ),
      update: (input: ApiTypes.ProductsUpdateInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsUpdateOutput>(
            await callBinding('products', products, ['UpdateProduct'], [input]),
          ),
        ),
      merge: (input: ApiTypes.ProductsMergeInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsMergeOutput>(
            await callBinding('products', products, ['MergeProducts', 'Merge'], [input]),
          ),
        ),
      split: (input: ApiTypes.ProductsSplitInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsSplitOutput>(
            await callBinding('products', products, ['SplitProduct', 'Split'], [input]),
          ),
        ),
      archive: (input: ApiTypes.ProductsArchiveInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsArchiveOutput>(
            await callBinding('products', products, ['ArchiveProduct'], [input]),
          ),
        ),
      delete: (input: ApiTypes.ProductsDeleteInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsDeleteOutput>(
            await callBinding('products', products, ['DeleteProduct'], [input]),
          ),
        ),
      listMatches: (input: ApiTypes.ProductsListMatchesInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsListMatchesOutput>(
            await callBinding('products', products, ['ListProductMatches', 'ListMatches'], [input]),
          ),
        ),
      resolveMatch: (input: ApiTypes.ProductsResolveMatchInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsResolveMatchOutput>(
            await callBinding('products', products, ['ResolveProductMatch', 'ResolveMatch'], [
              input,
            ]),
          ),
        ),
      updateKeywords: (input: ApiTypes.ProductsUpdateKeywordsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsUpdateKeywordsOutput>(
            await callBinding(
              'products',
              products,
              ['UpdateProductKeywords', 'UpdateKeywords'],
              [input],
            ),
          ),
        ),
      updateCompetitors: (input: ApiTypes.ProductsUpdateCompetitorsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsUpdateCompetitorsOutput>(
            await callBinding(
              'products',
              products,
              ['UpdateProductCompetitors', 'UpdateCompetitors'],
              [input],
            ),
          ),
        ),
      updateOpportunities: (input: ApiTypes.ProductsUpdateOpportunitiesInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsUpdateOpportunitiesOutput>(
            await callBinding(
              'products',
              products,
              ['UpdateProductOpportunities', 'UpdateOpportunities'],
              [input],
            ),
          ),
        ),
      getEvidence: (input: ApiTypes.ProductsGetEvidenceInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsGetEvidenceOutput>(
            await callBinding('products', products, ['GetProductEvidence', 'GetEvidence'], [
              input,
            ]),
          ),
        ),
      listKeywordFacets: (_input?: ApiTypes.ProductsListKeywordFacetsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsListKeywordFacetsOutput>(
            await callBinding('products', products, [
              'ListProductKeywordFacets',
              'ListKeywordFacets',
            ]),
          ),
        ),
    },
    profit: {
      calculate: (input: ApiTypes.ProfitCalculateInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProfitCalculateOutput>(
            await callBinding('profit', profit, ['CalculateUnitEconomics', 'CalculateProfit'], [
              input,
            ]),
          ),
        ),
      calculatePayback: (input: ApiTypes.ProfitCalculatePaybackInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProfitCalculatePaybackOutput>(
            await callBinding('profit', profit, ['CalculatePayback'], [input]),
          ),
        ),
      simulate: (input: ApiTypes.ProfitSimulateInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProfitSimulateOutput>(
            await callBinding('profit', profit, ['SimulatePricing'], [input]),
          ),
        ),
      saveScenario: (input: ApiTypes.ProfitSaveScenarioInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProfitSaveScenarioOutput>(
            await callBinding('profit', profit, ['SaveScenario'], [input]),
          ),
        ),
      listScenarios: (input: ApiTypes.ProfitListScenariosInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProfitListScenariosOutput>(
            await callBinding('profit', profit, ['ListScenarios'], [input]),
          ),
        ),
      deleteScenario: (input: ApiTypes.ProfitDeleteScenarioInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProfitDeleteScenarioOutput>(
            await callBinding('profit', profit, ['DeleteScenario'], [input]),
          ),
        ),
    },
    reports: {
      list: (input: ApiTypes.ReportsListInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ReportsListOutput>(
            await callBinding('reports', reports, ['ListReports', 'List'], [input]),
          ),
        ),
      export: (input: ApiTypes.ReportsExportInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ReportsExportOutput>(
            await callBinding('reports', reports, ['ExportReport', 'Export'], [input]),
          ),
        ),
      generateForProduct: (input: ApiTypes.ReportsGenerateForProductInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ReportsGenerateForProductOutput>(
            await callBinding('reports', reports, ['GenerateForProduct', 'GenerateProductReport'], [
              input,
            ]),
          ),
        ),
      delete: (input: ApiTypes.ReportsDeleteInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ReportsDeleteOutput>(
            await callBinding('reports', reports, ['DeleteReport', 'Delete'], [input]),
          ),
        ),
      open: (input: ApiTypes.ReportsOpenInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ReportsOpenOutput>(
            await callBinding('reports', reports, ['OpenReport', 'Open'], [input]),
          ),
        ),
    },
  };
}

/** Default lazy instance; safe to import in tests without generated bindings. */
export const bindingApi: BindingApi = createBindingApi();

export default bindingApi;

import type * as ApiTypes from '@openscout/api-schema';
import type { ApiOperations } from '@openscout/api-schema';
import { EXTENSION_STORE_URL } from '@openscout/contracts';

import type * as DashboardServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/dashboardservice';
import type * as DataSourcesServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/datasourcesservice';
import type * as DatabaseServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/databaseservice';
import type * as DiscoveryServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/discoveryservice';
import type * as EvidenceServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/evidenceservice';
import type * as ExtensionServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/extensionservice';
import type * as KeywordsServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/keywordsservice';
import type * as ListingsServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/listingsservice';
import type * as MarketServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/marketservice';
import type * as OpportunitiesServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/opportunitiesservice';
import type * as PlatformsServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/platformsservice';
import type * as ProductsServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/productsservice';
import type * as ProfitServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/profitservice';
import type * as ReportsServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/reportsservice';
import type * as ResearchServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/researchservice';
import type * as SellersServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/sellersservice';
import type * as SettingsServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/settingsservice';
import type * as SocialServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/socialservice';
import type * as SourcingServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/sourcingservice';
import type * as TrackingServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/trackingservice';
import type * as TrendsServiceModule from '../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/trendsservice';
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
  InstallUpdate(): Promise<{ ok: boolean }>;
  OpenReleasePage(): Promise<{ ok: boolean }>;
}

/**
 * Maps a generated binding module (whose functions return CancellablePromise)
 * to the same methods returning a plain Promise, which is what the adapter
 * injects in tests and consumes at runtime.
 */
type BindingModuleShape<Module> = {
  [
    K in keyof Module as Module[K] extends (...args: never[]) => unknown ? K : never
  ]: Module[K] extends (...args: infer Args) => Promise<infer Result>
    ? (...args: Args) => Promise<Result>
    : never;
};

export type DashboardBindingService = BindingModuleShape<typeof DashboardServiceModule>;
export type DataSourcesBindingService = BindingModuleShape<typeof DataSourcesServiceModule>;
export type ExtensionBindingService = BindingModuleShape<typeof ExtensionServiceModule>;
export type DiscoveryBindingService = BindingModuleShape<typeof DiscoveryServiceModule>;
export type EvidenceBindingService = BindingModuleShape<typeof EvidenceServiceModule>;
export type ListingsBindingService = BindingModuleShape<typeof ListingsServiceModule>;
export type SellersBindingService = BindingModuleShape<typeof SellersServiceModule>;
export type DatabaseBindingService = BindingModuleShape<typeof DatabaseServiceModule>;
export type KeywordsBindingService = BindingModuleShape<typeof KeywordsServiceModule>;
export type MarketBindingService = BindingModuleShape<typeof MarketServiceModule>;
export type OpportunitiesBindingService = BindingModuleShape<typeof OpportunitiesServiceModule>;
export type PlatformsBindingService = BindingModuleShape<typeof PlatformsServiceModule>;
export type ProductsBindingService = BindingModuleShape<typeof ProductsServiceModule>;
export type ProfitBindingService = BindingModuleShape<typeof ProfitServiceModule>;
export type ReportsBindingService = BindingModuleShape<typeof ReportsServiceModule>;
export type ResearchBindingService = BindingModuleShape<typeof ResearchServiceModule>;
export type SettingsBindingService = BindingModuleShape<typeof SettingsServiceModule>;
export type SocialBindingService = BindingModuleShape<typeof SocialServiceModule>;
export type SourcingBindingService = BindingModuleShape<typeof SourcingServiceModule>;
export type TrackingBindingService = BindingModuleShape<typeof TrackingServiceModule>;
export type TrendsBindingService = BindingModuleShape<typeof TrendsServiceModule>;

/**
 * Injectable binding dependencies. Each service/method is optional so tests
 * can override only the binding under test; missing methods fall back to the
 * generated Wails binding module loaded lazily on first call.
 */
export interface BindingApiDeps {
  system?: Partial<SystemBindingService>;
  dashboard?: Partial<DashboardBindingService>;
  dataSources?: Partial<DataSourcesBindingService>;
  extension?: Partial<ExtensionBindingService>;
  database?: Partial<DatabaseBindingService>;
  discovery?: Partial<DiscoveryBindingService>;
  evidence?: Partial<EvidenceBindingService>;
  keywords?: Partial<KeywordsBindingService>;
  listings?: Partial<ListingsBindingService>;
  market?: Partial<MarketBindingService>;
  opportunities?: Partial<OpportunitiesBindingService>;
  platforms?: Partial<PlatformsBindingService>;
  products?: Partial<ProductsBindingService>;
  profit?: Partial<ProfitBindingService>;
  reports?: Partial<ReportsBindingService>;
  research?: Partial<ResearchBindingService>;
  sellers?: Partial<SellersBindingService>;
  settings?: Partial<SettingsBindingService>;
  social?: Partial<SocialBindingService>;
  sourcing?: Partial<SourcingBindingService>;
  tracking?: Partial<TrackingBindingService>;
  trends?: Partial<TrendsBindingService>;
  /** Browser-opener seam; defaults to window.open. */
  openWindow?: (url: string) => void;
}

/**
 * Shape compatibility with the retained api-client operation subset.
 * update.install, removed research agent ops, un-migrated product/report
 * operations, and un-migrated resources stay on the legacy api-client until
 * corresponding generated bindings land on the Go side.
 */
export type BindingApi = Pick<
  ApiOperations,
  | 'app'
  | 'autostart'
  | 'dashboard'
  | 'dataSources'
  | 'discovery'
  | 'evidence'
  | 'extension'
  | 'database'
  | 'keywords'
  | 'listings'
  | 'market'
  | 'opportunities'
  | 'platforms'
  | 'profit'
  | 'sellers'
  | 'sourcing'
  | 'tracking'
  | 'trends'
  | 'settings'
> & {
  update: Pick<ApiOperations['update'], 'check' | 'getStatus' | 'install' | 'openReleasePage'>;
  products: Pick<
    ApiOperations['products'],
    | 'archive'
    | 'backfillKeywords'
    | 'delete'
    | 'get'
    | 'getCompetitionAnalysis'
    | 'getCustomerAnalysis'
    | 'getDemandAnalysis'
    | 'getEntryStrategy'
    | 'getEvidence'
    | 'getReviewSummary'
    | 'getReviews'
    | 'list'
    | 'listKeywordFacets'
    | 'listMatches'
    | 'merge'
    | 'promoteOpportunity'
    | 'resolveMatch'
    | 'split'
    | 'suggestCompetitors'
    | 'suggestKeywords'
    | 'update'
    | 'updateCompetitors'
    | 'updateKeywords'
    | 'updateOpportunities'
  >;
  reports: Pick<
    ApiOperations['reports'],
    'delete' | 'export' | 'generateForProduct' | 'list' | 'open'
  >;
  research: Pick<
    ApiOperations['research'],
    | 'cancel'
    | 'collectReviews'
    | 'create'
    | 'delete'
    | 'get'
    | 'list'
    | 'pause'
    | 'rerunStep'
    | 'resume'
    | 'retry'
    | 'start'
    | 'update'
  >;
  social: Omit<ApiOperations['social'], 'listCaptures'> & {
    listCaptures: (
      input?: ApiTypes.SocialListCapturesInput,
    ) => Promise<ApiTypes.SocialListCapturesOutput>;
  };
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
  | 'dashboard'
  | 'dataSources'
  | 'discovery'
  | 'evidence'
  | 'extension'
  | 'database'
  | 'keywords'
  | 'listings'
  | 'market'
  | 'opportunities'
  | 'platforms'
  | 'products'
  | 'profit'
  | 'reports'
  | 'research'
  | 'sellers'
  | 'settings'
  | 'social'
  | 'sourcing'
  | 'tracking'
  | 'trends';

const bindingServiceModuleNames: Record<BindingServiceName, string> = {
  system: 'SystemService',
  dashboard: 'DashboardService',
  dataSources: 'DataSourcesService',
  discovery: 'DiscoveryService',
  evidence: 'EvidenceService',
  extension: 'ExtensionService',
  database: 'DatabaseService',
  keywords: 'KeywordsService',
  listings: 'ListingsService',
  market: 'MarketService',
  opportunities: 'OpportunitiesService',
  platforms: 'PlatformsService',
  products: 'ProductsService',
  profit: 'ProfitService',
  reports: 'ReportsService',
  research: 'ResearchService',
  sellers: 'SellersService',
  settings: 'SettingsService',
  social: 'SocialService',
  sourcing: 'SourcingService',
  tracking: 'TrackingService',
  trends: 'TrendsService',
};

let generatedBindingsPromise: Promise<GeneratedBindingsModule> | undefined;

function importGeneratedBindings(): Promise<GeneratedBindingsModule> {
  if (generatedBindingsPromise !== undefined) {
    return generatedBindingsPromise;
  }
  // Literal dynamic import so Vite bundles the generated bindings (and the
  // @wailsio/runtime dependency they use) for the desktop renderer.
  const promise =
    import('../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/index')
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
  throw new Error(`Generated binding ${moduleName}.${methodNames[0] ?? ''} is not available`);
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

function normalizeAutoStartStatus(raw: AutoStartStatusBindingDTO): ApiTypes.AutostartGetOutput {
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
  const dashboard = overrides.dashboard;
  const dataSources = overrides.dataSources;
  const extension = overrides.extension;
  const database = overrides.database;
  const discovery = overrides.discovery;
  const evidence = overrides.evidence;
  const keywords = overrides.keywords;
  const listings = overrides.listings;
  const market = overrides.market;
  const opportunities = overrides.opportunities;
  const platforms = overrides.platforms;
  const products = overrides.products;
  const profit = overrides.profit;
  const reports = overrides.reports;
  const research = overrides.research;
  const sellers = overrides.sellers;
  const settings = overrides.settings;
  const social = overrides.social;
  const sourcing = overrides.sourcing;
  const tracking = overrides.tracking;
  const trends = overrides.trends;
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
      install: (_input?: ApiTypes.UpdateInstallInput) =>
        wrapBindingCall(async () => {
          const InstallUpdate = await resolveBindingMethod('system', system, ['InstallUpdate']);
          const result = (await InstallUpdate()) as { ok?: boolean };
          return { ok: Boolean(result?.ok) } satisfies ApiTypes.UpdateInstallOutput;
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
            await callBinding(
              'platforms',
              platforms,
              ['SetPlatformEnabled', 'SetEnabled'],
              [input],
            ),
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
            await callBinding(
              'products',
              products,
              ['ResolveProductMatch', 'ResolveMatch'],
              [input],
            ),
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
            await callBinding('products', products, ['GetProductEvidence', 'GetEvidence'], [input]),
          ),
        ),
      backfillKeywords: (input: ApiTypes.ProductsBackfillKeywordsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsBackfillKeywordsOutput>(
            await callBinding('products', products, ['BackfillKeywords'], [input]),
          ),
        ),
      getCompetitionAnalysis: (input: ApiTypes.ProductsGetCompetitionAnalysisInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsGetCompetitionAnalysisOutput>(
            await callBinding('products', products, ['GetCompetitionAnalysis'], [input]),
          ),
        ),
      getCustomerAnalysis: (input: ApiTypes.ProductsGetCustomerAnalysisInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsGetCustomerAnalysisOutput>(
            await callBinding('products', products, ['GetCustomerAnalysis'], [input]),
          ),
        ),
      getDemandAnalysis: (input: ApiTypes.ProductsGetDemandAnalysisInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsGetDemandAnalysisOutput>(
            await callBinding('products', products, ['GetDemandAnalysis'], [input]),
          ),
        ),
      getEntryStrategy: (input: ApiTypes.ProductsGetEntryStrategyInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsGetEntryStrategyOutput>(
            await callBinding('products', products, ['GetEntryStrategy'], [input]),
          ),
        ),
      getReviewSummary: (input: ApiTypes.ProductsGetReviewSummaryInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsGetReviewSummaryOutput>(
            await callBinding('products', products, ['GetReviewSummary'], [input]),
          ),
        ),
      getReviews: (input: ApiTypes.ProductsGetReviewsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsGetReviewsOutput>(
            await callBinding('products', products, ['GetReviews'], [input]),
          ),
        ),
      promoteOpportunity: (input: ApiTypes.ProductsPromoteOpportunityInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsPromoteOpportunityOutput>(
            await callBinding('products', products, ['PromoteOpportunity'], [input]),
          ),
        ),
      suggestCompetitors: (input: ApiTypes.ProductsSuggestCompetitorsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsSuggestCompetitorsOutput>(
            await callBinding('products', products, ['SuggestCompetitors'], [input]),
          ),
        ),
      suggestKeywords: (input: ApiTypes.ProductsSuggestKeywordsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProductsSuggestKeywordsOutput>(
            await callBinding('products', products, ['SuggestKeywords'], [input]),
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
    discovery: {
      discoverNiches: (input: ApiTypes.DiscoveryDiscoverNichesInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.DiscoveryDiscoverNichesOutput>(
            await callBinding('discovery', discovery, ['DiscoverNiches'], [input]),
          ),
        ),
      getLastRun: (_input?: ApiTypes.DiscoveryGetLastRunInput) =>
        wrapBindingCall(async (): Promise<ApiTypes.DiscoveryGetLastRunOutput> => {
          const raw = await callBinding<unknown>('discovery', discovery, ['GetLastRun']);
          if (raw === null || raw === undefined) {
            return null;
          }
          return normalizeBindingOutput<NonNullable<ApiTypes.DiscoveryGetLastRunOutput>>(raw);
        }),
      getNiches: (_input?: ApiTypes.DiscoveryGetNichesInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.DiscoveryGetNichesOutput>(
            await callBinding('discovery', discovery, ['GetNiches']),
          ),
        ),
    },
    evidence: {
      get: (input: ApiTypes.EvidenceGetInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.EvidenceGetOutput>(
            await callBinding('evidence', evidence, ['Get'], [input]),
          ),
        ),
    },
    listings: {
      list: (input: ApiTypes.ListingsListInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ListingsListOutput>(
            await callBinding('listings', listings, ['List'], [input]),
          ),
        ),
    },
    sellers: {
      get: (input: ApiTypes.SellersGetInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SellersGetOutput>(
            await callBinding('sellers', sellers, ['Get'], [input]),
          ),
        ),
    },
    profit: {
      calculate: (input: ApiTypes.ProfitCalculateInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ProfitCalculateOutput>(
            await callBinding(
              'profit',
              profit,
              ['CalculateUnitEconomics', 'CalculateProfit'],
              [input],
            ),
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
            await callBinding(
              'reports',
              reports,
              ['GenerateForProduct', 'GenerateProductReport'],
              [input],
            ),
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
    dashboard: {
      getSummary: (_input?: ApiTypes.DashboardGetSummaryInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.DashboardGetSummaryOutput>(
            await callBinding('dashboard', dashboard, ['GetSummary', 'GetDashboardSummary']),
          ),
        ),
    },
    dataSources: {
      list: (_input?: ApiTypes.DataSourcesListInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.DataSourcesListOutput>(
            await callBinding('dataSources', dataSources, ['ListDataSources', 'List']),
          ),
        ),
      save: (input: ApiTypes.DataSourcesSaveInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.DataSourcesSaveOutput>(
            await callBinding('dataSources', dataSources, ['SaveDataSource', 'Save'], [input]),
          ),
        ),
      delete: (input: ApiTypes.DataSourcesDeleteInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.DataSourcesDeleteOutput>(
            await callBinding('dataSources', dataSources, ['DeleteDataSource', 'Delete'], [input]),
          ),
        ),
    },
    keywords: {
      list: (input: ApiTypes.KeywordsListInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.KeywordsListOutput>(
            await callBinding('keywords', keywords, ['ListKeywords', 'List'], [input]),
          ),
        ),
      get: (input: ApiTypes.KeywordsGetInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.KeywordsGetOutput>(
            await callBinding('keywords', keywords, ['GetKeyword', 'Get'], [input]),
          ),
        ),
      getProductKeywords: (input: ApiTypes.KeywordsGetProductKeywordsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.KeywordsGetProductKeywordsOutput>(
            await callBinding('keywords', keywords, ['GetProductKeywords'], [input]),
          ),
        ),
      extractProductKeywords: (input: ApiTypes.KeywordsExtractProductKeywordsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.KeywordsExtractProductKeywordsOutput>(
            await callBinding('keywords', keywords, ['ExtractProductKeywords'], [input]),
          ),
        ),
      importMetrics: (input: ApiTypes.KeywordsImportMetricsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.KeywordsImportMetricsOutput>(
            await callBinding('keywords', keywords, ['ImportMetrics'], [input]),
          ),
        ),
    },
    market: {
      getOverview: (input: ApiTypes.MarketGetOverviewInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.MarketGetOverviewOutput>(
            await callBinding('market', market, ['GetOverview', 'GetMarketOverview'], [input]),
          ),
        ),
      getTrends: (input: ApiTypes.MarketGetTrendsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.MarketGetTrendsOutput>(
            await callBinding('market', market, ['GetTrends', 'GetMarketTrends'], [input]),
          ),
        ),
      getCompetition: (input: ApiTypes.MarketGetCompetitionInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.MarketGetCompetitionOutput>(
            await callBinding(
              'market',
              market,
              ['GetCompetition', 'GetMarketCompetition'],
              [input],
            ),
          ),
        ),
      getCustomer: (input: ApiTypes.MarketGetCustomerInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.MarketGetCustomerOutput>(
            await callBinding('market', market, ['GetCustomer', 'GetMarketCustomer'], [input]),
          ),
        ),
    },
    opportunities: {
      list: (input: ApiTypes.OpportunitiesListInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.OpportunitiesListOutput>(
            await callBinding(
              'opportunities',
              opportunities,
              ['ListOpportunities', 'List'],
              [input],
            ),
          ),
        ),
      get: (input: ApiTypes.OpportunitiesGetInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.OpportunitiesGetOutput>(
            await callBinding('opportunities', opportunities, ['GetOpportunity', 'Get'], [input]),
          ),
        ),
      recomputeScore: (input: ApiTypes.OpportunitiesRecomputeScoreInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.OpportunitiesRecomputeScoreOutput>(
            await callBinding(
              'opportunities',
              opportunities,
              ['RecomputeScore', 'RecomputeOpportunityScore'],
              [input],
            ),
          ),
        ),
    },
    social: {
      listPosts: (input: ApiTypes.SocialListPostsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SocialListPostsOutput>(
            await callBinding('social', social, ['ListPosts'], [input]),
          ),
        ),
      listComments: (input: ApiTypes.SocialListCommentsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SocialListCommentsOutput>(
            await callBinding('social', social, ['ListComments'], [input]),
          ),
        ),
      listCaptures: (input?: ApiTypes.SocialListCapturesInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SocialListCapturesOutput>(
            await callBinding('social', social, ['ListCaptures'], [input ?? {}]),
          ),
        ),
      getCapture: (input: ApiTypes.SocialGetCaptureInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SocialGetCaptureOutput>(
            await callBinding('social', social, ['GetCapture'], [input]),
          ),
        ),
      startCapture: (input: ApiTypes.SocialStartCaptureInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SocialStartCaptureOutput>(
            await callBinding('social', social, ['StartCapture'], [input]),
          ),
        ),
      startSession: (input: ApiTypes.SocialStartSessionInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SocialStartSessionOutput>(
            await callBinding('social', social, ['StartSession'], [input]),
          ),
        ),
      cancelCapture: (input: ApiTypes.SocialCancelCaptureInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SocialCancelCaptureOutput>(
            await callBinding('social', social, ['CancelCapture'], [input]),
          ),
        ),
    },
    sourcing: {
      listSuppliers: (input: ApiTypes.SourcingListSuppliersInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SourcingListSuppliersOutput>(
            await callBinding('sourcing', sourcing, ['ListSuppliers'], [input]),
          ),
        ),
      saveSupplier: (input: ApiTypes.SourcingSaveSupplierInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SourcingSaveSupplierOutput>(
            await callBinding('sourcing', sourcing, ['SaveSupplier'], [input]),
          ),
        ),
      deleteSupplier: (input: ApiTypes.SourcingDeleteSupplierInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SourcingDeleteSupplierOutput>(
            await callBinding('sourcing', sourcing, ['DeleteSupplier'], [input]),
          ),
        ),
      getQuotes: (input: ApiTypes.SourcingGetQuotesInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SourcingGetQuotesOutput>(
            await callBinding('sourcing', sourcing, ['GetQuotes'], [input]),
          ),
        ),
      saveQuote: (input: ApiTypes.SourcingSaveQuoteInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SourcingSaveQuoteOutput>(
            await callBinding('sourcing', sourcing, ['SaveQuote'], [input]),
          ),
        ),
      deleteQuote: (input: ApiTypes.SourcingDeleteQuoteInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SourcingDeleteQuoteOutput>(
            await callBinding('sourcing', sourcing, ['DeleteQuote'], [input]),
          ),
        ),
    },
    tracking: {
      list: (input: ApiTypes.TrackingListInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.TrackingListOutput>(
            await callBinding('tracking', tracking, ['ListTrackedProducts', 'List'], [input]),
          ),
        ),
      refresh: (input: ApiTypes.TrackingRefreshInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.TrackingRefreshOutput>(
            await callBinding('tracking', tracking, ['Refresh'], [input]),
          ),
        ),
      updateSettings: (input: ApiTypes.TrackingUpdateSettingsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.TrackingUpdateSettingsOutput>(
            await callBinding(
              'tracking',
              tracking,
              ['UpdateSettings', 'UpdateTrackingSettings'],
              [input],
            ),
          ),
        ),
    },
    trends: {
      import: (input: ApiTypes.TrendsImportInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.TrendsImportOutput>(
            await callBinding('trends', trends, ['Import'], [input]),
          ),
        ),
      getMarketView: (input: ApiTypes.TrendsGetMarketViewInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.TrendsGetMarketViewOutput>(
            await callBinding('trends', trends, ['GetMarketView'], [input]),
          ),
        ),
      getListingView: (input: ApiTypes.TrendsGetListingViewInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.TrendsGetListingViewOutput>(
            await callBinding('trends', trends, ['GetListingView'], [input]),
          ),
        ),
      listSources: (_input?: ApiTypes.TrendsListSourcesInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.TrendsListSourcesOutput>(
            await callBinding('trends', trends, ['ListSources']),
          ),
        ),
    },
    research: {
      create: (input: ApiTypes.ResearchCreateInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ResearchCreateOutput>(
            await callBinding('research', research, ['Create', 'CreateTask'], [input]),
          ),
        ),
      list: (input: ApiTypes.ResearchListInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ResearchListOutput>(
            await callBinding('research', research, ['List', 'ListTasks'], [input]),
          ),
        ),
      get: (input: ApiTypes.ResearchGetInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ResearchGetOutput>(
            await callBinding('research', research, ['Get', 'GetTask'], [input]),
          ),
        ),
      start: (input: ApiTypes.ResearchStartInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ResearchStartOutput>(
            await callBinding('research', research, ['Start', 'StartTask'], [input]),
          ),
        ),
      pause: (input: ApiTypes.ResearchPauseInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ResearchPauseOutput>(
            await callBinding('research', research, ['Pause'], [input]),
          ),
        ),
      resume: (input: ApiTypes.ResearchResumeInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ResearchResumeOutput>(
            await callBinding('research', research, ['Resume'], [input]),
          ),
        ),
      cancel: (input: ApiTypes.ResearchCancelInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ResearchCancelOutput>(
            await callBinding('research', research, ['Cancel'], [input]),
          ),
        ),
      retry: (input: ApiTypes.ResearchRetryInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ResearchRetryOutput>(
            await callBinding('research', research, ['Retry'], [input]),
          ),
        ),
      rerunStep: (input: ApiTypes.ResearchRerunStepInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ResearchRerunStepOutput>(
            await callBinding('research', research, ['RerunStep'], [input]),
          ),
        ),
      update: (input: ApiTypes.ResearchUpdateInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ResearchUpdateOutput>(
            await callBinding('research', research, ['Update', 'UpdateTaskName'], [input]),
          ),
        ),
      delete: (input: ApiTypes.ResearchDeleteInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ResearchDeleteOutput>(
            await callBinding('research', research, ['Delete'], [input]),
          ),
        ),
      collectReviews: (input: ApiTypes.ResearchCollectReviewsInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.ResearchCollectReviewsOutput>(
            await callBinding('research', research, ['CollectReviews'], [input]),
          ),
        ),
    },
    settings: {
      get: (_input?: ApiTypes.SettingsGetInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SettingsGetOutput>(
            await callBinding('settings', settings, ['GetSettings', 'Get']),
          ),
        ),
      update: (input: ApiTypes.SettingsUpdateInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SettingsUpdateOutput>(
            await callBinding('settings', settings, ['UpdateSettings', 'Update'], [input]),
          ),
        ),
      getToolset: (_input?: ApiTypes.SettingsGetToolsetInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SettingsGetToolsetOutput>(
            await callBinding('settings', settings, ['GetToolset']),
          ),
        ),
      updateToolset: (input: ApiTypes.SettingsUpdateToolsetInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SettingsUpdateToolsetOutput>(
            await callBinding('settings', settings, ['UpdateToolset'], [input]),
          ),
        ),
      getWindow: (_input?: ApiTypes.SettingsGetWindowInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SettingsGetWindowOutput>(
            await callBinding('settings', settings, ['GetWindow']),
          ),
        ),
      updateWindow: (input: ApiTypes.SettingsUpdateWindowInput) =>
        wrapBindingCall(async () =>
          normalizeBindingOutput<ApiTypes.SettingsUpdateWindowOutput>(
            await callBinding('settings', settings, ['UpdateWindow'], [input]),
          ),
        ),
    },
  };
}

/** Default lazy instance; safe to import in tests without generated bindings. */
export const bindingApi: BindingApi = createBindingApi();

export default bindingApi;

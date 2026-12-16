import {
  IpcMap,
  ResearchListInputSchema,
  serializeIpcError,
  type IpcChannel,
  type IpcInput,
  type IpcOutput,
  type IpcSerializedError,
  type ResearchListInput,
} from '@product-scout/contracts';
import { AppError, isAppError, type AppErrorCode } from '@product-scout/shared';
import type { Logger } from 'pino';

import { redactForLog, redactLogString } from '../logging/logger';
import { getRendererRoot } from '../renderer-root';
import { isAllowedNavigation } from '../security/navigation';
import { getAppInfo, type AppService } from './handlers/app';
import type { AgentChatIpcHandlers } from './handlers/agent-chat';
import type { AiProvidersIpcHandlers } from './handlers/ai-providers';
import type { DataSourcesIpcHandlers } from './handlers/data-sources';
import { DISCOVERY_IPC_CHANNELS, type DiscoveryIpcHandlers } from './handlers/discovery';
import type { McpServersIpcHandlers } from './handlers/mcp-servers';
import type { SkillsIpcHandlers } from './handlers/skills';
import type { EvidenceIpcHandlers } from './handlers/evidence';
import { KEYWORDS_IPC_CHANNELS, type KeywordsIpcHandlers } from './handlers/keywords';
import type { ListingsIpcHandlers } from './handlers/listings';
import type { MarketIpcHandlers } from './handlers/market';
import type { OpportunitiesIpcHandlers } from './handlers/opportunities';
import type { ProfitIpcHandlers } from './handlers/profit';
import { PRODUCT_IPC_CHANNELS, type ProductsIpcHandlers } from './handlers/products';
import { TRACKING_IPC_CHANNELS, type TrackingIpcHandlers } from './handlers/tracking';
import type { ReportsIpcHandlers } from './handlers/reports';
import type { ResearchIpcHandlers } from './handlers/research';
import type { SellersIpcHandlers } from './handlers/sellers';
import type { SocialIpcHandlers } from './handlers/social';
import type { SourcingIpcHandlers } from './handlers/sourcing';
import type { TrendsIpcHandlers } from './handlers/trends';
import { getDashboardSummary, type DashboardService } from './handlers/dashboard';
import { backupDatabase, getDatabaseInfo, type DatabaseService } from './handlers/database';
import type { ChannelService } from '../channel/service.ts';
import {
  getChannelStatus,
  openExtensionStorePage,
  respondToPairing,
  revokePairing,
} from './handlers/extension';
import {
  listPlatforms,
  setPlatformEnabled,
  updatePlatform,
  type PlatformsService,
} from './handlers/platforms';
import {
  getSettings,
  getToolset,
  getWindowSettings,
  updateSettings,
  updateToolset,
  updateWindowSettings,
  type SettingsService,
  type ToolsetSettingsService,
  type WindowSettingsService,
} from './handlers/settings';
import {
  checkForUpdates,
  getUpdateStatus,
  installUpdate,
  openUpdateReleasePage,
  type UpdateController,
} from './handlers/update';

/**
 * The renderer-facing IPC contract is the `IpcMap` in
 * `@product-scout/contracts`. Every handler validates both its input and
 * its output with the contract's Zod schemas, so a buggy service cannot send a
 * shape the renderer never agreed to.
 */
export { IPC_ERROR_PREFIX } from '@product-scout/contracts';

export type IpcErrorPayload = IpcSerializedError;

export class IpcError extends Error {
  readonly payload: IpcErrorPayload;
  readonly code: AppErrorCode;
  readonly retryable: boolean;
  readonly context: Record<string, unknown> | undefined;

  constructor(payload: IpcErrorPayload) {
    const context = sanitizeContext(payload.context);
    const serialized: IpcErrorPayload =
      context === undefined
        ? { code: payload.code, message: payload.message, retryable: payload.retryable }
        : {
            code: payload.code,
            message: payload.message,
            retryable: payload.retryable,
            context,
          };
    // Electron only transports `message`; keep the structured payload there.
    super(serializeIpcError(serialized));
    this.name = 'IpcError';
    this.payload = serialized;
    this.code = payload.code as AppErrorCode;
    this.retryable = payload.retryable;
    this.context = context;
  }
}

interface ParseSuccess<T> {
  success: true;
  data: T;
}

interface ParseFailure {
  success: false;
  error: unknown;
}

type ParseResult<T> = ParseSuccess<T> | ParseFailure;

export interface IpcSchema<T> {
  parse(value: unknown): T;
  safeParse?(value: unknown): ParseResult<T>;
}

export interface IpcHandlerDefinition<TInput, TOutput> {
  channel?: string;
  input: IpcSchema<TInput>;
  output?: IpcSchema<TOutput>;
  handler: (input: TInput, event: IpcInvokeEvent) => TOutput | Promise<TOutput>;
}

/**
 * The subset of Electron's `WebContents` the agent chat handler needs: the
 * stream registry forwards every chunk to `send`, and `isDestroyed` keeps a
 * torn-down window from receiving one. `id` lets a future transport index
 * senders without holding the whole `WebContents`.
 */
export interface IpcEventSender {
  id: number;
  send(channel: string, payload: unknown): void;
  isDestroyed?(): boolean;
}

export interface IpcInvokeEvent {
  senderFrame?: { url: string } | null;
  /** Electron's `event.sender`; only the streaming agent channels need it. */
  sender?: IpcEventSender;
}

export interface IpcMainLike {
  handle(channel: string, listener: (event: IpcInvokeEvent, input: unknown) => unknown): void;
  removeHandler?(channel: string): void;
}

export type IpcHandler = (event: IpcInvokeEvent, input: unknown) => Promise<unknown>;

/**
 * Injected read-only services. Every service is optional: a missing service is
 * reported as `NOT_IMPLEMENTED` rather than replaced with mock data.
 */
export interface IpcServices {
  app?: AppService;
  settings?: SettingsService;
  /** `settings.getToolset` / `settings.updateToolset` (core vs full budget). */
  toolsetSettings?: ToolsetSettingsService;
  /** `settings.getWindow` / `settings.updateWindow` (close-to-tray preference). */
  windowSettings?: WindowSettingsService;
  channel?: ChannelService;
  database?: DatabaseService;
  platforms?: PlatformsService;
  dashboard?: DashboardService;
  /** `evidence.get` (persisted evidence detail). */
  evidence?: EvidenceIpcHandlers;
  /** `opportunities.list` / `opportunities.get` (explorer and detail tabs). */
  opportunities?: OpportunitiesIpcHandlers;
  /** `discovery.*` manual niche discovery and persisted niche listing. */
  discovery?: DiscoveryIpcHandlers;
  /** `market.*` overview, trends, competition and customer analysis. */
  market?: MarketIpcHandlers;
  /** `trends.*` import, market view and source catalog. */
  trends?: TrendsIpcHandlers;
  /** `listings.list` (collected-listings page). */
  listings?: ListingsIpcHandlers;
  /** `products.*` workspace channels (list, detail, merge, links, suggestions). */
  products?: ProductsIpcHandlers;
  /** `keywords.*` library, detail, product keywords and metric import. */
  keywords?: KeywordsIpcHandlers;
  /** `tracking.*` watch/pursue workspace channels. */
  tracking?: TrackingIpcHandlers;
  /** `sellers.get` (shop detail drawer). */
  sellers?: SellersIpcHandlers;
  /** `social.*` (capture workspace, run history and comments). */
  social?: SocialIpcHandlers;
  /** `profit.*` calculate, simulate and saveScenario. */
  profit?: ProfitIpcHandlers;
  /** `sourcing.*` supplier list and quotes. */
  sourcing?: SourcingIpcHandlers;
  research?: ResearchIpcHandlers;
  reports?: ReportsIpcHandlers;
  /** Agent chat handlers (`agent.chat.*`, `agent.listSessions/getSession`). */
  agentChat?: AgentChatIpcHandlers;
  /** AI provider settings handlers (`ai.listProviders/saveProvider/testProvider`). */
  ai?: AiProvidersIpcHandlers;
  /** Data source settings handlers (`dataSources.list/save/delete`). */
  dataSources?: DataSourcesIpcHandlers;
  /** MCP server settings handlers (`mcp.*`). */
  mcpServers?: McpServersIpcHandlers;
  /** Global skill handlers (`skills.*`). */
  skills?: SkillsIpcHandlers;
  /** Application update lifecycle (`update.*`). */
  update?: UpdateController;
}

export interface IpcSenderPolicy {
  /** Trusted HTTP(S) origins, usually the pinned Vite dev server origin. */
  allowedOrigins?: readonly string[];
  /** Root of the built renderer; `file:` senders must resolve inside it. */
  rendererRoot?: string;
}

export interface IpcRouterOptions extends IpcSenderPolicy {
  /** Structured logger; handler failures are logged with code and correlation id. */
  logger?: Logger;
  /** Full override used by tests or non-standard shells. */
  isTrustedSender?: (event: IpcInvokeEvent) => boolean;
}

export interface IpcRouter {
  readonly channels: readonly IpcChannel[];
  invoke(channel: string, event: IpcInvokeEvent, input: unknown): Promise<unknown>;
}

function sanitizeContext(
  context: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (context === undefined) {
    return undefined;
  }
  try {
    const redacted = redactForLog(context);
    if (redacted === null || typeof redacted !== 'object' || Array.isArray(redacted)) {
      return undefined;
    }
    const serialized = JSON.stringify(redacted);
    if (serialized === undefined) {
      return undefined;
    }
    const parsed = JSON.parse(serialized) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    // Non-serializable diagnostics must never break the IPC response.
    return undefined;
  }
}

function safeParse<T>(schema: IpcSchema<T>, value: unknown): ParseResult<T> {
  try {
    if (typeof schema.safeParse === 'function') {
      return schema.safeParse(value);
    }
    return { success: true, data: schema.parse(value) };
  } catch (error) {
    return { success: false, error };
  }
}

function validationContext(error: unknown): Record<string, unknown> | undefined {
  const issues = (error as { issues?: unknown } | null | undefined)?.issues;
  if (!Array.isArray(issues)) {
    return undefined;
  }
  return {
    issues: issues.slice(0, 4).map((issue) => {
      const record = issue as { path?: unknown; message?: unknown };
      return {
        path: Array.isArray(record.path) ? record.path.map(String).join('.') : '',
        message: typeof record.message === 'string' ? record.message : 'Invalid value',
      };
    }),
  };
}

function toIpcError(error: unknown): IpcError {
  if (error instanceof IpcError) {
    return error;
  }

  if (isAppError(error)) {
    return new IpcError({
      code: error.code,
      message: redactLogString(error.message),
      retryable: error.retryable,
      ...(error.context === undefined ? {} : { context: error.context }),
    });
  }

  // Unexpected errors are deliberately opaque: their message, stack and any
  // attached data could contain database paths, tokens or model prompts.
  return new IpcError({
    code: 'INTERNAL_ERROR',
    message: 'An unexpected error occurred',
    retryable: false,
  });
}

/**
 * Wraps a channel implementation with sender-independent validation and error
 * serialization. Sender validation happens in the router because it needs the
 * IPC event.
 */
export function createIpcHandler<TInput = unknown, TOutput = unknown>(
  definition: IpcHandlerDefinition<TInput, TOutput>,
): (event: IpcInvokeEvent, input?: unknown) => Promise<TOutput> {
  const channel = definition.channel ?? 'unknown';

  return async (event, rawInput) => {
    try {
      const parsedInput = safeParse(definition.input, rawInput);
      if (!parsedInput.success) {
        const context = validationContext(parsedInput.error);
        throw new IpcError({
          code: 'INVALID_INPUT',
          message: `Invalid input for IPC channel "${channel}"`,
          retryable: false,
          ...(context === undefined ? {} : { context }),
        });
      }

      const output = await definition.handler(parsedInput.data, event);

      if (definition.output === undefined) {
        return output;
      }

      const parsedOutput = safeParse(definition.output, output);
      if (!parsedOutput.success) {
        const context = validationContext(parsedOutput.error);
        throw new IpcError({
          code: 'INTERNAL_ERROR',
          message: `IPC channel "${channel}" returned an invalid response`,
          retryable: false,
          ...(context === undefined ? {} : { context }),
        });
      }
      return parsedOutput.data;
    } catch (error) {
      throw toIpcError(error);
    }
  };
}

function fromMap<K extends IpcChannel>(
  channel: K,
  handler: (input: IpcInput<K>, event: IpcInvokeEvent) => IpcOutput<K> | Promise<IpcOutput<K>>,
): IpcHandler {
  return createIpcHandler({
    channel,
    input: IpcMap[channel].input as unknown as IpcSchema<IpcInput<K>>,
    output: IpcMap[channel].output as unknown as IpcSchema<IpcOutput<K>>,
    handler,
  });
}

function notImplemented(channel: IpcChannel): IpcHandler {
  return fromMap(channel, () => {
    throw new AppError('NOT_IMPLEMENTED', `${channel} is not implemented yet`);
  });
}

function buildHandlers(services: IpcServices): Record<IpcChannel, IpcHandler> {
  // Null-prototype map: `in`, property lookup and accidental prototype names
  // such as `toString`/`constructor` must never resolve to a handler.
  const handlers = Object.create(null) as Record<IpcChannel, IpcHandler>;
  for (const channel of Object.keys(IpcMap) as IpcChannel[]) {
    handlers[channel] = notImplemented(channel);
  }

  handlers['app.getInfo'] = fromMap('app.getInfo', () => getAppInfo(services.app));

  handlers['update.getStatus'] = fromMap('update.getStatus', () =>
    getUpdateStatus(services.update),
  );
  handlers['update.check'] = fromMap('update.check', () => checkForUpdates(services.update));
  handlers['update.install'] = fromMap('update.install', () => installUpdate(services.update));
  handlers['update.openReleasePage'] = fromMap('update.openReleasePage', () =>
    openUpdateReleasePage(services.update),
  );

  handlers['settings.get'] = fromMap('settings.get', () => getSettings(services.settings));
  handlers['settings.update'] = fromMap('settings.update', (input) =>
    updateSettings(services.settings, input),
  );
  handlers['settings.getToolset'] = fromMap('settings.getToolset', () =>
    getToolset(services.toolsetSettings),
  );
  handlers['settings.updateToolset'] = fromMap('settings.updateToolset', (input) =>
    updateToolset(services.toolsetSettings, input),
  );
  handlers['settings.getWindow'] = fromMap('settings.getWindow', () =>
    getWindowSettings(services.windowSettings),
  );
  handlers['settings.updateWindow'] = fromMap('settings.updateWindow', (input) =>
    updateWindowSettings(services.windowSettings, input),
  );

  handlers['extension.getStatus'] = fromMap('extension.getStatus', () =>
    getChannelStatus(services.channel),
  );
  handlers['extension.revokePairing'] = fromMap('extension.revokePairing', () =>
    revokePairing(services.channel),
  );
  handlers['extension.respondPairing'] = fromMap('extension.respondPairing', (input) =>
    respondToPairing(services.channel, input),
  );
  handlers['extension.openStorePage'] = fromMap('extension.openStorePage', () =>
    openExtensionStorePage(services.channel),
  );

  handlers['database.getInfo'] = fromMap('database.getInfo', () =>
    getDatabaseInfo(services.database),
  );
  handlers['database.backup'] = fromMap('database.backup', (input) =>
    backupDatabase(services.database, input),
  );

  handlers['platforms.list'] = fromMap('platforms.list', () => listPlatforms(services.platforms));
  handlers['platforms.setEnabled'] = fromMap('platforms.setEnabled', (input) =>
    setPlatformEnabled(services.platforms, input),
  );
  handlers['platforms.update'] = fromMap('platforms.update', (input) =>
    updatePlatform(services.platforms, input),
  );

  if (services.dataSources !== undefined) {
    const dataSources = services.dataSources;
    handlers['dataSources.list'] = fromMap('dataSources.list', () => dataSources.listDataSources());
    handlers['dataSources.save'] = fromMap('dataSources.save', (input) =>
      dataSources.saveDataSource(input),
    );
    handlers['dataSources.delete'] = fromMap('dataSources.delete', (input) =>
      dataSources.deleteDataSource(input),
    );
  }

  handlers['dashboard.getSummary'] = fromMap('dashboard.getSummary', () =>
    getDashboardSummary(services.dashboard),
  );

  if (services.listings !== undefined) {
    const listings = services.listings;
    handlers['listings.list'] = fromMap('listings.list', (input) =>
      listings['listings.list'](input),
    );
  }

  if (services.sellers !== undefined) {
    const sellers = services.sellers;
    handlers['sellers.get'] = fromMap('sellers.get', (input) => sellers['sellers.get'](input));
  }

  if (services.products !== undefined) {
    const products = services.products;
    for (const channel of PRODUCT_IPC_CHANNELS) {
      // A union of channel-specific handlers does not narrow through indexed
      // access, so dispatch through the channel's own contract types; the
      // router still validates every input and output via `fromMap`.
      const dispatch = products[channel] as unknown as (
        input: IpcInput<typeof channel>,
      ) => IpcOutput<typeof channel>;
      handlers[channel] = fromMap(channel, (input) => dispatch(input));
    }
  }

  if (services.keywords !== undefined) {
    const keywords = services.keywords;
    for (const channel of KEYWORDS_IPC_CHANNELS) {
      const dispatch = keywords[channel] as unknown as (
        input: IpcInput<typeof channel>,
      ) => IpcOutput<typeof channel>;
      handlers[channel] = fromMap(channel, (input) => dispatch(input));
    }
  }

  if (services.tracking !== undefined) {
    const tracking = services.tracking;
    for (const channel of TRACKING_IPC_CHANNELS) {
      const dispatch = tracking[channel] as unknown as (
        input: IpcInput<typeof channel>,
      ) => IpcOutput<typeof channel>;
      handlers[channel] = fromMap(channel, (input) => dispatch(input));
    }
  }

  if (services.social !== undefined) {
    const social = services.social;
    handlers['social.startCapture'] = fromMap('social.startCapture', (input) =>
      social['social.startCapture'](input),
    );
    handlers['social.startSession'] = fromMap('social.startSession', (input) =>
      social['social.startSession'](input),
    );
    handlers['social.cancelCapture'] = fromMap('social.cancelCapture', (input) =>
      social['social.cancelCapture'](input),
    );
    handlers['social.getCapture'] = fromMap('social.getCapture', (input) =>
      social['social.getCapture'](input),
    );
    handlers['social.listCaptures'] = fromMap('social.listCaptures', (input) =>
      social['social.listCaptures'](input),
    );
    handlers['social.listPosts'] = fromMap('social.listPosts', (input) =>
      social['social.listPosts'](input),
    );
    handlers['social.listComments'] = fromMap('social.listComments', (input) =>
      social['social.listComments'](input),
    );
  }

  if (services.evidence !== undefined) {
    const evidence = services.evidence;
    handlers['evidence.get'] = fromMap('evidence.get', (input) => evidence['evidence.get'](input));
  }

  if (services.opportunities !== undefined) {
    const opportunities = services.opportunities;
    handlers['opportunities.list'] = fromMap('opportunities.list', (input) =>
      opportunities['opportunities.list'](input),
    );
    handlers['opportunities.get'] = fromMap('opportunities.get', (input) =>
      opportunities['opportunities.get'](input),
    );
    handlers['opportunities.recomputeScore'] = fromMap('opportunities.recomputeScore', (input) =>
      opportunities['opportunities.recomputeScore'](input),
    );
  }

  if (services.discovery !== undefined) {
    const discovery = services.discovery;
    for (const channel of DISCOVERY_IPC_CHANNELS) {
      const dispatch = discovery[channel] as unknown as (
        input: IpcInput<typeof channel>,
      ) => IpcOutput<typeof channel>;
      handlers[channel] = fromMap(channel, (input) => dispatch(input));
    }
  }

  if (services.market !== undefined) {
    const market = services.market;
    handlers['market.getOverview'] = fromMap('market.getOverview', (input) =>
      market['market.getOverview'](input),
    );
    handlers['market.getTrends'] = fromMap('market.getTrends', (input) =>
      market['market.getTrends'](input),
    );
    handlers['market.getCompetition'] = fromMap('market.getCompetition', (input) =>
      market['market.getCompetition'](input),
    );
    handlers['market.getCustomer'] = fromMap('market.getCustomer', (input) =>
      market['market.getCustomer'](input),
    );
  }

  if (services.trends !== undefined) {
    const trends = services.trends;
    handlers['trends.import'] = fromMap('trends.import', (input) => trends['trends.import'](input));
    handlers['trends.getMarketView'] = fromMap('trends.getMarketView', (input) =>
      trends['trends.getMarketView'](input),
    );
    handlers['trends.getListingView'] = fromMap('trends.getListingView', (input) =>
      trends['trends.getListingView'](input),
    );
    handlers['trends.listSources'] = fromMap('trends.listSources', (input) =>
      trends['trends.listSources'](input),
    );
  }

  if (services.profit !== undefined) {
    const profit = services.profit;
    handlers['profit.calculate'] = fromMap('profit.calculate', (input) =>
      profit['profit.calculate'](input),
    );
    handlers['profit.calculatePayback'] = fromMap('profit.calculatePayback', (input) =>
      profit['profit.calculatePayback'](input),
    );
    handlers['profit.simulate'] = fromMap('profit.simulate', (input) =>
      profit['profit.simulate'](input),
    );
    handlers['profit.saveScenario'] = fromMap('profit.saveScenario', (input) =>
      profit['profit.saveScenario'](input),
    );
    handlers['profit.listScenarios'] = fromMap('profit.listScenarios', (input) =>
      profit['profit.listScenarios'](input),
    );
    handlers['profit.deleteScenario'] = fromMap('profit.deleteScenario', (input) =>
      profit['profit.deleteScenario'](input),
    );
  }

  if (services.sourcing !== undefined) {
    const sourcing = services.sourcing;
    handlers['sourcing.listSuppliers'] = fromMap('sourcing.listSuppliers', (input) =>
      sourcing['sourcing.listSuppliers'](input),
    );
    handlers['sourcing.getQuotes'] = fromMap('sourcing.getQuotes', (input) =>
      sourcing['sourcing.getQuotes'](input),
    );
    handlers['sourcing.saveSupplier'] = fromMap('sourcing.saveSupplier', (input) =>
      sourcing['sourcing.saveSupplier'](input),
    );
    handlers['sourcing.deleteSupplier'] = fromMap('sourcing.deleteSupplier', (input) =>
      sourcing['sourcing.deleteSupplier'](input),
    );
    handlers['sourcing.saveQuote'] = fromMap('sourcing.saveQuote', (input) =>
      sourcing['sourcing.saveQuote'](input),
    );
    handlers['sourcing.deleteQuote'] = fromMap('sourcing.deleteQuote', (input) =>
      sourcing['sourcing.deleteQuote'](input),
    );
  }

  // Research services are contract-typed but still wrapped by `fromMap` so
  // the router owns input/output validation and AppError → IPC error
  // normalization (a raw handler would leak INTERNAL_ERROR for AppErrors).
  if (services.research !== undefined) {
    const research = services.research;
    handlers['research.create'] = fromMap('research.create', (input) =>
      research['research.create'](input),
    );
    handlers['research.collectReviews'] = fromMap('research.collectReviews', (input) =>
      research['research.collectReviews'](input),
    );
    handlers['research.list'] = createIpcHandler({
      channel: 'research.list',
      // The renderer may invoke `research.list` without a payload (list all).
      input: {
        parse(value: unknown): ResearchListInput {
          return ResearchListInputSchema.parse(value ?? {});
        },
      },
      output: IpcMap['research.list'].output as IpcSchema<IpcOutput<'research.list'>>,
      handler: (input) => research['research.list'](input),
    });
    handlers['research.get'] = fromMap('research.get', (input) => research['research.get'](input));
    handlers['research.getSummary'] = fromMap('research.getSummary', (input) =>
      research['research.getSummary'](input),
    );
    handlers['research.updateObjective'] = fromMap('research.updateObjective', (input) =>
      research['research.updateObjective'](input),
    );
    handlers['research.start'] = fromMap('research.start', (input) =>
      research['research.start'](input),
    );
    handlers['research.pause'] = fromMap('research.pause', (input) =>
      research['research.pause'](input),
    );
    handlers['research.resume'] = fromMap('research.resume', (input) =>
      research['research.resume'](input),
    );
    handlers['research.cancel'] = fromMap('research.cancel', (input) =>
      research['research.cancel'](input),
    );
    handlers['research.retry'] = fromMap('research.retry', (input) =>
      research['research.retry'](input),
    );
    handlers['research.rerunStep'] = fromMap('research.rerunStep', (input) =>
      research['research.rerunStep'](input),
    );
    handlers['research.update'] = fromMap('research.update', (input) =>
      research['research.update'](input),
    );
    handlers['research.delete'] = fromMap('research.delete', (input) =>
      research['research.delete'](input),
    );
  }

  if (services.reports !== undefined) {
    const reports = services.reports;
    handlers['reports.list'] = fromMap('reports.list', (input) => reports['reports.list'](input));
    handlers['reports.export'] = fromMap('reports.export', (input) =>
      reports['reports.export'](input),
    );
    handlers['reports.delete'] = fromMap('reports.delete', (input) =>
      reports['reports.delete'](input),
    );
    handlers['reports.open'] = fromMap('reports.open', (input) => reports['reports.open'](input));
    handlers['reports.generateForProduct'] = fromMap('reports.generateForProduct', (input) =>
      reports['reports.generateForProduct'](input),
    );
  }

  // Agent chat mirrors the native AI SDK stream back over `agent.stream`, so
  // `agent.chat.start` is the one channel that needs the IPC sender. A missing
  // sender fails closed before the run starts; the handler repeats the guard.
  if (services.agentChat !== undefined) {
    const agent = services.agentChat;
    handlers['agent.chat.start'] = fromMap('agent.chat.start', (input, event) => {
      if (event.sender === undefined) {
        throw new AppError('INTERNAL_ERROR', 'IPC sender is unavailable');
      }
      return agent.start(input, event.sender);
    });
    handlers['agent.chat.cancel'] = fromMap('agent.chat.cancel', (input) => agent.cancel(input));
    handlers['agent.chat.reconnect'] = fromMap('agent.chat.reconnect', (input) =>
      agent.reconnect(input),
    );
    handlers['agent.listSessions'] = fromMap('agent.listSessions', () => agent.listSessions());
    handlers['agent.getSession'] = fromMap('agent.getSession', (input) => agent.getSession(input));
    handlers['agent.updateSession'] = fromMap('agent.updateSession', (input) =>
      agent.updateSession(input),
    );
    handlers['agent.deleteSession'] = fromMap('agent.deleteSession', (input) =>
      agent.deleteSession(input),
    );
  }

  if (services.mcpServers !== undefined) {
    const mcp = services.mcpServers;
    handlers['mcp.listServers'] = fromMap('mcp.listServers', () => mcp.listServers());
    handlers['mcp.saveServer'] = fromMap('mcp.saveServer', (input) => mcp.saveServer(input));
    handlers['mcp.deleteServer'] = fromMap('mcp.deleteServer', (input) => mcp.deleteServer(input));
    handlers['mcp.importServers'] = fromMap('mcp.importServers', (input) =>
      mcp.importServers(input),
    );
    handlers['mcp.exportServers'] = fromMap('mcp.exportServers', () => mcp.exportServers());
    handlers['mcp.testServer'] = fromMap('mcp.testServer', (input) => mcp.testServer(input));
    handlers['mcp.listTools'] = fromMap('mcp.listTools', () => mcp.listTools());
    handlers['mcp.setToolExposed'] = fromMap('mcp.setToolExposed', async (input) => {
      await mcp.setToolExposed(input);
      return undefined;
    });
  }

  if (services.skills !== undefined) {
    const skills = services.skills;
    handlers['skills.list'] = fromMap('skills.list', () => skills.list());
    handlers['skills.refresh'] = fromMap('skills.refresh', () => skills.refresh());
    handlers['skills.get'] = fromMap('skills.get', (input) => skills.get(input));
    handlers['skills.setEnabled'] = fromMap('skills.setEnabled', async (input) => {
      await skills.setEnabled(input);
      return undefined;
    });
    handlers['skills.getSettings'] = fromMap('skills.getSettings', () => skills.getSettings());
    handlers['skills.setScanGlobal'] = fromMap('skills.setScanGlobal', async (input) => {
      await skills.setScanGlobal(input);
      return undefined;
    });
    handlers['skills.setRoots'] = fromMap('skills.setRoots', async (input) => {
      await skills.setRoots(input);
      return undefined;
    });
  }

  if (services.ai !== undefined) {
    const ai = services.ai;
    handlers['ai.listProviders'] = fromMap('ai.listProviders', () => ai.listProviders());
    handlers['ai.saveProvider'] = fromMap('ai.saveProvider', (input) => ai.saveProvider(input));
    handlers['ai.deleteProvider'] = fromMap('ai.deleteProvider', (input) =>
      ai.deleteProvider(input),
    );
    handlers['ai.testProvider'] = fromMap('ai.testProvider', (input) => ai.testProvider(input));
  }

  return handlers;
}

function defaultRendererRoot(): string | undefined {
  try {
    return getRendererRoot();
  } catch {
    // Keep the IPC boundary fail-closed if the bundled path cannot be resolved.
    return undefined;
  }
}

function isAllowedHttpOrigin(url: URL, allowedOrigins: readonly string[]): boolean {
  return allowedOrigins.some((origin) => {
    try {
      return url.origin === new URL(origin).origin;
    } catch {
      return false;
    }
  });
}

/**
 * True only for the bundled renderer (`file:` inside `rendererRoot`) or one of
 * the explicitly configured dev-server origins. There is no implicit loopback
 * trust: an unconfigured origin fails closed.
 */
export function isTrustedIpcSender(event: IpcInvokeEvent, policy: IpcSenderPolicy = {}): boolean {
  const frameUrl = event.senderFrame?.url;
  if (frameUrl === undefined || frameUrl === '') {
    return false;
  }

  let url: URL;
  try {
    url = new URL(frameUrl);
  } catch {
    return false;
  }

  if (url.protocol === 'file:') {
    const rendererRoot = policy.rendererRoot;
    return rendererRoot !== undefined && isAllowedNavigation(frameUrl, undefined, rendererRoot);
  }

  if (url.protocol === 'http:' || url.protocol === 'https:') {
    return isAllowedHttpOrigin(url, policy.allowedOrigins ?? []);
  }

  return false;
}

const CORRELATION_KEYS = ['correlationId', 'taskId', 'id'] as const;

/**
 * Extracts a safe correlation identifier from raw IPC input.
 *
 * Only identifier-shaped fields are considered, and only the string value is
 * used: the rest of the payload (which may contain credentials or page data)
 * is never logged.
 */
function correlationIdOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) {
    return undefined;
  }
  const record = input as Record<string, unknown>;
  for (const key of CORRELATION_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

function errorCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && code.length > 0 ? code : 'INTERNAL_ERROR';
}

function isRetryable(error: unknown): boolean {
  return (error as { retryable?: unknown } | null | undefined)?.retryable === true;
}

/**
 * Logs a failed IPC call without the input payload, error stack or error
 * message. The renderer keeps receiving the existing structured error payload.
 */
function logIpcFailure(
  logger: Logger | undefined,
  channel: string,
  input: unknown,
  error: unknown,
): void {
  if (logger === undefined) {
    return;
  }
  const correlationId = correlationIdOf(input);
  const errorCode = errorCodeOf(error);
  const record = {
    module: 'ipc',
    channel,
    errorCode,
    retryable: isRetryable(error),
    ...(correlationId === undefined ? {} : { correlationId }),
  };
  // Validation and not-yet-implemented channels are expected user outcomes,
  // not process faults; keep error level for unexpected handler failures.
  if (errorCode === 'INVALID_INPUT' || errorCode === 'NOT_IMPLEMENTED') {
    logger.warn(record, 'ipc handler rejected');
    return;
  }
  logger.error(record, 'ipc handler failed');
}

export function createIpcRouter(services: IpcServices, options: IpcRouterOptions = {}): IpcRouter {
  const handlers = buildHandlers(services);
  const channels = Object.keys(IpcMap) as IpcChannel[];
  const rendererRoot = options.rendererRoot ?? defaultRendererRoot();
  const senderPolicy: IpcSenderPolicy = {
    allowedOrigins: options.allowedOrigins ?? [],
    ...(rendererRoot === undefined ? {} : { rendererRoot }),
  };
  const trusted =
    options.isTrustedSender ?? ((event: IpcInvokeEvent) => isTrustedIpcSender(event, senderPolicy));

  return {
    channels,
    async invoke(channel, event, input) {
      try {
        if (!Object.hasOwn(handlers, channel)) {
          throw new IpcError({
            code: 'INVALID_INPUT',
            message: `Unknown IPC channel "${channel}"`,
            retryable: false,
          });
        }

        if (!trusted(event)) {
          throw new IpcError({
            code: 'INVALID_INPUT',
            message: 'Untrusted IPC sender',
            retryable: false,
          });
        }

        return await handlers[channel as IpcChannel](event, input);
      } catch (error) {
        logIpcFailure(options.logger, channel, input, error);
        throw error;
      }
    },
  };
}

const registeredChannels = new WeakMap<IpcMainLike, Set<string>>();

/**
 * Registers one `ipcMain.handle` per contract channel. Channels without a
 * wired service still resolve to a structured `NOT_IMPLEMENTED` error, so the
 * renderer never hits Electron's opaque "no handler registered" failure.
 *
 * Re-registration (for example a second bootstrap in tests or a reload path)
 * removes the previous handlers first; without `removeHandler` the existing
 * registration is kept rather than failing halfway through.
 */
export function registerIpcHandlers(
  ipcMain: IpcMainLike,
  services: IpcServices,
  options: IpcRouterOptions = {},
): void {
  const previous = registeredChannels.get(ipcMain);
  if (previous !== undefined) {
    if (ipcMain.removeHandler === undefined) {
      return;
    }
    for (const channel of previous) {
      ipcMain.removeHandler(channel);
    }
    previous.clear();
  }

  const router = createIpcRouter(services, options);
  const channels = new Set<string>();
  for (const channel of router.channels) {
    ipcMain.handle(channel, (event, input) => router.invoke(channel, event, input));
    channels.add(channel);
  }
  registeredChannels.set(ipcMain, channels);
}

import { app, BrowserWindow, dialog, ipcMain, safeStorage, session, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import path, { join } from 'node:path';
import type { Logger } from 'pino';
import { generateText } from 'ai';

import {
  buildSkillCatalogPrompt,
  createLanguageModel,
  createLoadSkillTool,
  createResearchAgent,
  createToolApprovalPolicy,
  guardToolSet,
  RESEARCH_AGENT_SYSTEM_PROMPT,
} from '@product-scout/agent-runtime';
import {
  DESKTOP_PROTOCOL,
  EXTENSION_STORE_URL,
  isDesktopLaunchUrl,
  type IpcEventChannel,
} from '@product-scout/contracts';
import { AgentRepository } from '@product-scout/database';
import {
  McpConnectionManager,
  RateLimiter,
  buildExternalTools,
  closeSharedGuardedFetch,
  createAiSdkMcpClient,
  secretKeyFor,
} from '@product-scout/mcp-client';
import { createInProcessClient, scopeRuns, type McpServices } from '@product-scout/mcp-server';

import { AgentService } from './agent/agent-service';
import { AgentStreamRegistry } from './agent/stream-registry';
import { createAppPaths } from './app-paths';
import { cleanupLegacyNativeMessaging } from './channel/legacy-cleanup.ts';
import { createDesktopChannelService, type ChannelService } from './channel/service';
import { ChannelStateStore } from './channel/state-store.ts';
import { createStatusForwarder } from './channel/status-forwarder';
import { createAgentChatIpcHandlers } from './ipc/handlers/agent-chat';
import { createAiProvidersIpcHandlers } from './ipc/handlers/ai-providers';
import { createDataSourcesIpcHandlers } from './ipc/handlers/data-sources';
import { createDiscoveryIpcHandlers } from './ipc/handlers/discovery';
import { createMcpServersIpcHandlers } from './ipc/handlers/mcp-servers';
import { createSkillsIpcHandlers } from './ipc/handlers/skills';
import { createEvidenceIpcHandlers } from './ipc/handlers/evidence';
import { createKeywordsIpcHandlers } from './ipc/handlers/keywords';
import { createListingsIpcHandlers } from './ipc/handlers/listings';
import { createMarketIpcHandlers, resolveMarket } from './ipc/handlers/market';
import { createOpportunitiesIpcHandlers } from './ipc/handlers/opportunities';
import { createProductsIpcHandlers } from './ipc/handlers/products';
import { createTrackingIpcHandlers } from './ipc/handlers/tracking';
import { createProfitIpcHandlers } from './ipc/handlers/profit';
import { createReportsIpcHandlers } from './ipc/handlers/reports';
import { createResearchIpcHandlers } from './ipc/handlers/research';
import { createSellersIpcHandlers } from './ipc/handlers/sellers';
import { createSocialIpcHandlers } from './ipc/handlers/social';
import { createSourcingIpcHandlers } from './ipc/handlers/sourcing';
import { createTrendsIpcHandlers } from './ipc/handlers/trends';
import { registerIpcHandlers } from './ipc/router';
import { registerLifecycle } from './lifecycle';
import { createLogger } from './logging/logger';
import { buildContentSecurityPolicy, installCsp } from './security/csp';
import { resolveDevServerUrl } from './security/dev-mode';
import { installNavigationGuard } from './security/navigation';
import { installPermissionHandlers } from './security/permissions';
import { acquireSingleInstanceLock } from './single-instance';
import { createDesktopContainer, type DesktopContainer } from './services/container';
import { listBrowserTrendSources } from '@product-scout/core';
import type { ReviewAspectLlmClient } from '@product-scout/core/container';
import { ReportService, createReportWriter } from './services/report-service';
import { TrackingScheduler } from './services/tracking-scheduler';
import { withResearchRunEvents } from './services/research-run-events';
import { UpdateService } from './updater/update-service';
import { AiProviderService } from './services/ai-provider-service';
import { AiProviderSettingsStore, toProviderSettingsPort } from './services/ai-provider-settings';
import { McpSettingsStore } from './services/mcp-settings-store';
import { SkillCatalog } from './services/skill-catalog';
import { SkillSettingsStore } from './services/skill-settings-store';
import { ToolsetSettingsStore } from './services/toolset-settings-store';
import { createDatabaseService, resolveMigrationsFolder } from './services/database-service';
import { WindowSettingsStore } from './services/window-settings-store';
import { type AppTray, createAppTray, resolveTrayIconDirectory, showTrayHint } from './tray';
import { attachCloseToTray } from './windows/close-to-tray';
import { SecretStore } from './services/secret-store';
import { createMainWindow, getRendererRoot, loadMainWindow } from './windows/main-window';

const APP_NAME = 'Product Intelligence';

/** Upper bound on the resource teardown that runs before the installer takes over. */
const INSTALL_TEARDOWN_TIMEOUT_MS = 10_000;

/**
 * Rejects if `promise` has not settled within `timeoutMs`. The promise itself is
 * never cancelled; `Promise.race` keeps its eventual rejection observed.
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Object.assign(new Error(message), { code: 'ERR_UPDATE_TEARDOWN_TIMEOUT' }));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Loopback channel port. E2E specs run in parallel and each needs its own
 * port; the Playwright config sets `PI_CHANNEL_PORT=0` so the OS assigns a
 * free one. Unset (or invalid) keeps the documented production default.
 */
function readChannelPort(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    return undefined;
  }
  return port;
}

const channelPortOverride = readChannelPort(process.env.PI_CHANNEL_PORT);

app.setName(APP_NAME);
// Enforced before the app is ready so every renderer is sandboxed, including
// windows created before our own lifecycle hooks run.
app.enableSandbox();

// Deep link used by the extension to launch or reveal the desktop app. Packaged
// builds declare the scheme in electron-builder.yml; the runtime registration
// is what makes macOS route subsequent `product-intelligence://` opens here.
if (process.defaultApp && process.argv[1] !== undefined) {
  app.setAsDefaultProtocolClient(DESKTOP_PROTOCOL, process.execPath, [
    path.resolve(process.argv[1]),
  ]);
} else {
  app.setAsDefaultProtocolClient(DESKTOP_PROTOCOL);
}

app.on('open-url', (event, url) => {
  if (!isDesktopLaunchUrl(url)) {
    return;
  }
  event.preventDefault();
  focusExistingWindow?.();
});

const devServerUrl = resolveDevServerUrl(app.isPackaged, process.env.ELECTRON_RENDERER_URL);
const userDataOverride = app.isPackaged ? undefined : process.env.PI_USER_DATA_DIR;
if (userDataOverride) {
  app.setPath('userData', userDataOverride);
}

let desktopContainer: DesktopContainer | undefined;
let unsubscribeEvents: (() => void) | undefined;
let appLogger: Logger | undefined;
let shuttingDown = false;
/** True once a real quit is under way; the close handler then stops hiding. */
let isQuitting = false;
/** Current preference, mirrored from `window-settings.json`. */
let closeToTray = true;
/** Kept referenced for the process lifetime: a collected `Tray` disappears. */
let appTray: AppTray | undefined;
let updateService: UpdateService | undefined;
let trackingScheduler: TrackingScheduler | undefined;
/** Set once MCP resources exist so the quit hook can release them. */
let shutdownMcp: () => void = () => undefined;

// Assigned inside `bootstrap` once the main window exists. A second launch
// focuses this window instead of running a second copy against the same port.
let focusExistingWindow: (() => void) | undefined;

// Only one instance may own the loopback channel port. A second launch quits
// immediately (rather than binding a dead channel) and instead surfaces the
// already-running window.
const hasSingleInstanceLock = acquireSingleInstanceLock({
  app,
  focusExistingWindow: () => focusExistingWindow?.(),
});

app.on('before-quit', (event) => {
  // Set before the early return: a quit during startup must close windows too.
  isQuitting = true;
  if (shuttingDown || desktopContainer === undefined) {
    appLogger?.flush();
    return;
  }

  event.preventDefault();
  shuttingDown = true;
  updateService?.dispose();
  trackingScheduler?.stop();
  trackingScheduler = undefined;
  unsubscribeEvents?.();
  shutdownMcp();
  void desktopContainer.stop().finally(() => {
    appLogger?.flush();
    app.quit();
  });
});

async function bootstrap(): Promise<void> {
  const appPaths = createAppPaths();
  // Read before the window exists so the close handler and the tray agree on
  // one value from the first event onward.
  const windowSettingsStore = new WindowSettingsStore({
    filePath: join(appPaths.userData, 'window-settings.json'),
  });
  closeToTray = (await windowSettingsStore.get()).closeToTray;
  // One logger per process; every module and IPC handler shares this instance
  // (and therefore one pino-roll transport).
  const logger = createLogger({ logsDir: appPaths.logs });
  appLogger = logger;
  logger.info({ userData: appPaths.userData }, 'product intelligence starting');

  // One-time removal of the native messaging configuration written by the
  // pre-WebSocket transport. Idempotent: the version marker is only recorded
  // after a fully successful pass, and any failure (including an unreadable
  // state file) is logged without blocking startup so the next launch retries.
  try {
    const startupStateStore = new ChannelStateStore(
      path.join(appPaths.userData, 'channel', 'state.json'),
    );
    if ((await startupStateStore.read()).legacyCleanupVersion < 1) {
      const result = await cleanupLegacyNativeMessaging({ userDataDir: appPaths.userData });
      if (result.ok) {
        await startupStateStore.update({ legacyCleanupVersion: 1 });
      } else {
        logger.warn({ failures: result.failures }, 'legacy native messaging cleanup incomplete');
      }
    }
  } catch (error) {
    logger.warn({ err: error }, 'legacy native messaging cleanup failed');
  }

  const defaultSession = session.defaultSession;
  installCsp(defaultSession, buildContentSecurityPolicy({ devServerUrl }));
  installPermissionHandlers(defaultSession);
  installNavigationGuard(app, devServerUrl, getRendererRoot());

  // The bundled main file freezes import.meta.url, so both development and
  // packaged builds receive an explicit migrations folder.
  const migrationsFolder = resolveMigrationsFolder({
    isPackaged: app.isPackaged,
    ...(app.isPackaged ? { resourcesPath: process.resourcesPath } : {}),
    appPath: app.getAppPath(),
  });

  // Forwards a validated IPC event to every renderer window. Defined before the
  // container so the container's `onStatusChanged` callback can use it.
  const sendToRenderers = (channelName: IpcEventChannel, payload: unknown): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(channelName, payload);
      }
    }
  };

  // The channel service is built from the container below, so it is declared
  // up front and read lazily: connection transitions fire only once the server
  // starts, by which point the channel service exists.
  let channel: ChannelService | undefined;

  const forwardChannelStatus = createStatusForwarder({
    channel: () => channel,
    send: sendToRenderers,
  });

  // Finalized research documents are persisted as Markdown under the reports
  // root; the same adapter backs the reports screen, so the writer and the
  // user-facing exports share one path convention.
  const reportService = new ReportService({ reportsDir: appPaths.reports });

  // The AI provider service is created after the container. The port is
  // resolved lazily so background review analysis can start immediately and
  // pick up a provider configured later in the same session.
  let aiProviderServiceRef: AiProviderService | undefined;
  const reviewAspectLlm: ReviewAspectLlmClient = {
    async complete(prompt) {
      const service = aiProviderServiceRef;
      if (service === undefined) return undefined;
      let config;
      try {
        config = await service.resolveDefault();
      } catch {
        return undefined;
      }
      const result = await generateText({
        model: createLanguageModel(config),
        prompt,
        maxOutputTokens: 1_500,
      });
      return { text: result.text, modelId: `${config.providerId}:${config.model}` };
    },
  };

  let container: DesktopContainer;
  try {
    container = createDesktopContainer({
      appPaths,
      logger,
      migrationsFolder,
      appVersion: app.getVersion(),
      onStatusChanged: forwardChannelStatus,
      onFocusRequested: () => focusExistingWindow?.(),
      reportWriter: createReportWriter(reportService),
      reviewAspectLlm,
      ...(channelPortOverride === undefined ? {} : { channelPort: channelPortOverride }),
    });
  } catch (error) {
    // A migration/schema failure must stop startup instead of continuing with
    // a partially usable database.
    const message = error instanceof Error ? error.message : String(error);
    logger.error({ err: error }, 'database initialization failed');
    dialog.showErrorBox(
      'Product Intelligence could not open its database',
      `The local database or its migrations failed to load.\n\n${message}`,
    );
    app.exit(1);
    return;
  }
  desktopContainer = container;

  // Core events are forwarded to every renderer. Named so the subscription can
  // be re-established if the pre-install teardown fails and the app keeps running.
  const subscribeContainerEvents = (): void => {
    unsubscribeEvents?.();
    unsubscribeEvents = container.events.onAny((channel, payload) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(channel, payload);
        }
      }
    });
  };

  const updateController = new UpdateService({
    updater: autoUpdater,
    currentVersion: app.getVersion(),
    platform: process.platform as 'darwin' | 'win32' | 'linux',
    isPackaged: app.isPackaged,
    env: process.env,
    onStatus: (status) => sendToRenderers('update.statusChanged', status),
    // Stop owned resources before the installer runs. `shuttingDown` also tells
    // `before-quit` not to preventDefault, so the installer can take over. It is
    // set only after teardown succeeds: on failure the app must keep working,
    // so events are re-subscribed and the error propagates to `install()`.
    beforeInstall: async () => {
      try {
        await withTimeout(
          (async () => {
            trackingScheduler?.stop();
            trackingScheduler = undefined;
            unsubscribeEvents?.();
            unsubscribeEvents = undefined;
            shutdownMcp();
            await container.stop();
          })(),
          INSTALL_TEARDOWN_TIMEOUT_MS,
          'Timed out stopping resources before installing the update',
        );
      } catch (error) {
        // Restore event forwarding so the app stays usable and the update
        // service can still broadcast the failure to the renderer.
        subscribeContainerEvents();
        throw error;
      }
      updateService?.dispose();
      shuttingDown = true;
      appLogger?.flush();
    },
    openExternal: (url) => shell.openExternal(url),
  });
  updateService = updateController;

  // Route electron-updater's logger into the existing pino instance. Values are
  // wrapped, never interpolated, so URLs and paths stay structured.
  autoUpdater.logger = {
    info: (...args: unknown[]) => logger.info({ updater: args }, 'updater'),
    warn: (...args: unknown[]) => logger.warn({ updater: args }, 'updater'),
    error: (...args: unknown[]) => logger.error({ updater: args }, 'updater'),
    debug: (...args: unknown[]) => logger.debug({ updater: args }, 'updater'),
  } as unknown as typeof autoUpdater.logger;

  // Forward core events to every renderer. IPC event channels are part of the
  // contracts package, so the renderer validates the same shapes.
  subscribeContainerEvents();

  // AI provider metadata and encrypted API keys live beside the database under
  // the app's user-data directory. Provider settings are non-secret JSON; keys
  // go through Electron `safeStorage` and are never logged or returned by IPC.
  const secretStore = new SecretStore({
    filePath: join(appPaths.userData, 'secrets.json'),
    safeStorage,
  });
  const providerSettings = new AiProviderSettingsStore({
    filePath: join(appPaths.userData, 'ai-providers.json'),
  });
  const aiProviderService = new AiProviderService({
    settings: toProviderSettingsPort(providerSettings, secretStore),
    secretStore,
    userAgent: `open-product-scout/${app.getVersion()}`,
  });
  aiProviderServiceRef = aiProviderService;
  // A provider may have been saved after review analysis first ran; retry the
  // optional LLM pass without touching already-persisted rule results.
  container.core.reviewAnalysis.retryPendingLlm();
  const aiHandlers = createAiProvidersIpcHandlers({
    settings: providerSettings,
    secretStore,
    providerService: aiProviderService,
    onProviderSaved: () => {
      container.core.reviewAnalysis.retryPendingLlm();
    },
  });
  const dataSourceHandlers = createDataSourcesIpcHandlers({
    dataSources: container.core.repositories.platforms,
  });

  // The research agent talks to the same tool registry that the stdio MCP
  // server exposes. Building it from the core container keeps every tool on an
  // application service; the client is in-process, so no extra socket or child
  // process is needed in the normal application mode.
  // One decorated run service: the MCP tools and the IPC handlers see the same
  // blackboard and each mutation reaches the renderer as `research.run.updated`.
  const researchRuns = withResearchRunEvents(container.core.researchRunService, container.events);
  const mcpServices: McpServices = {
    listings: container.core.repositories.listings,
    observations: container.core.repositories.observations,
    reviews: {
      listByListing: (listingId) => container.core.repositories.reviews.listByListing(listingId),
    },
    opportunities: container.core.repositories.opportunities,
    profits: container.core.repositories.profits,
    evidence: container.core.repositories.evidence,
    research: container.core.researchService,
    runs: researchRuns,
    reports: container.core.repositories.researchReports,
    sellers: container.core.repositories.sellers,
    // One adapter over two services: the product tools list/get/merge/promote
    // through `ProductService` and read the analysis tabs through
    // `ProductAnalysisService`. Arrow functions keep each service's `this`
    // bound; `resolveMarket` is the same resolver the product IPC handlers use,
    // so the MCP tools and the desktop UI agree on market ids and currencies.
    products: {
      list: (options) => container.core.products.list(options),
      get: (id) => container.core.products.get(id),
      merge: (targetId, sourceIds) => container.core.products.merge(targetId, sourceIds),
      promoteOpportunity: (opportunityId) =>
        container.core.products.promoteOpportunity(opportunityId),
      resolveMarket: (marketId) => resolveMarket(marketId),
      getDemandAnalysis: (input) => container.core.productAnalysis.getDemandAnalysis(input),
      getCompetitionAnalysis: (input) =>
        container.core.productAnalysis.getCompetitionAnalysis(input),
      getCustomerAnalysis: (input) => container.core.productAnalysis.getCustomerAnalysis(input),
      findProductIdByOpportunity: (opportunityId) =>
        container.core.repositories.productLinks.listProductIdsByOpportunity(opportunityId)[0],
    },
    entry: {
      getEntryStrategy: (input) => container.core.entryStrategy.getEntryStrategy(input),
    },
    trends: {
      getKeywordTrends: (input) => container.core.keywordTrendService.getKeywordTrends(input),
      getSeasonality: (input) => container.core.keywordTrendService.getSeasonality(input),
      listSources: () => container.core.keywordTrendService.listSources(),
      getDiscoveryInput: (input) => container.core.keywordTrendService.getDiscoveryInput(input),
    },
    social: {
      posts: container.core.repositories.socialPosts,
      comments: container.core.repositories.socialComments,
      metrics: container.core.repositories.socialMetrics,
      signals: container.core.repositories.socialSignals,
      trends: container.core.repositories.socialTrends,
    },
    intelligence: container.core.intelligence,
    profitEngine: container.core.profitEngine,
    reportEngine: container.core.reportEngine,
  };
  // The approval policy only needs the registry's static definitions. The
  // research tool set itself is materialized per agent session below, because
  // `start_research` must stamp the run with that session's id.
  const mcpClient = await createInProcessClient(mcpServices);
  const toolApproval = createToolApprovalPolicy(
    new Map(
      mcpClient.definitions.map((definition) => [definition.name, { mutates: definition.mutates }]),
    ),
  );

  // External MCP servers and global skills. Server metadata is non-secret JSON;
  // credentials live in the existing encrypted SecretStore under
  // `mcp.<serverId>.<header>`. Skills are scanned read-only from the user's
  // global directories and only toggled here.
  const mcpSettings = new McpSettingsStore({
    filePath: join(appPaths.userData, 'mcp-servers.json'),
  });
  const skillSettings = new SkillSettingsStore({
    filePath: join(appPaths.userData, 'skill-settings.json'),
  });
  const toolsetSettings = new ToolsetSettingsStore({
    filePath: join(appPaths.userData, 'toolset.json'),
  });
  const skillCatalog = new SkillCatalog({ settings: skillSettings });
  const mcpManager = new McpConnectionManager({ createClient: createAiSdkMcpClient });
  /** `serverId\u0000requestsPerMinute` -> limiter, shared across runs. */
  const externalRateLimiters = new Map<string, RateLimiter>();
  shutdownMcp = () => {
    void mcpManager.closeAll().catch(() => undefined);
    void closeSharedGuardedFetch().catch(() => undefined);
  };

  const readSecretsFor = async (server: {
    id: string;
    secretHeaders: readonly string[];
  }): Promise<Record<string, string>> => {
    const resolved: Record<string, string> = {};
    for (const header of server.secretHeaders) {
      const value = await secretStore.get(secretKeyFor(server.id, header));
      if (value !== undefined) resolved[header] = value;
    }
    return resolved;
  };

  const readAllMcpSecrets = async (): Promise<Record<string, Record<string, string>>> => {
    const servers = await mcpSettings.list();
    const resolved: Record<string, Record<string, string>> = {};
    for (const server of servers) {
      resolved[server.id] = await readSecretsFor(server);
    }
    return resolved;
  };

  // Background preload so the first chat turn does not pay handshake latency.
  // Best-effort: a failure here is retried lazily inside `createAgent`.
  void (async () => {
    await mcpManager.connectAll(await mcpSettings.list(), await readAllMcpSecrets());
    await skillCatalog.scan();
  })().catch((error: unknown) => {
    logger.warn({ err: error }, 'mcp/skills preload failed');
  });

  // The direct research chat. `resolveChatProvider` validates the selection
  // (an explicit provider must be enabled) and decrypts its key in this
  // process; the model id travels back for usage metadata. Both the tool set and the approval policy come from the same MCP
  // definitions, so mutating tools cannot run without user approval.
  const agentService = new AgentService({
    resolveModel: async (sessionId, selection) => {
      const config = await aiProviderService.resolveChatProvider(selection?.providerId, sessionId);
      return {
        model: createLanguageModel(config),
        modelId: config.model,
        ...(selection?.reasoning === undefined ? {} : { reasoning: selection.reasoning }),
      };
    },
    createAgent: async (model, context) => {
      const servers = (await mcpSettings.list()).filter((server) => server.enabled);

      // Cheap when everything is healthy; connects a newly added or
      // invalidated server, bounded by its own connectTimeoutMs.
      await mcpManager.connectAll(servers, await readAllMcpSecrets());

      // One bucket per (server, rate) that outlives a single run: the limiter
      // only bounds a run if its tokens are shared, and `requestsPerMinute` is
      // a wall-clock rate, not a per-run quota. A changed rate gets a new
      // bucket on the next run without a restart.
      const external = await buildExternalTools({
        servers,
        manager: mcpManager,
        rateLimiterFor: (server) => {
          const key = `${server.id}\u0000${server.requestsPerMinute}`;
          let limiter = externalRateLimiters.get(key);
          if (limiter === undefined) {
            limiter = new RateLimiter({ requestsPerMinute: server.requestsPerMinute });
            externalRateLimiters.set(key, limiter);
          }
          return limiter;
        },
      });

      // The startup preload races the first chat turn. Scanning is cheap and
      // idempotent, so guarantee a populated catalog before building the prompt.
      if (skillCatalog.list().length === 0) {
        await skillCatalog.scan();
      }
      const skills = skillCatalog.candidates(context.skillOverrides);
      const skillPrompt = buildSkillCatalogPrompt(skills);

      const unavailable = servers
        .filter((server) => mcpManager.getStatus(server.id) === 'error')
        .map((server) => `- ${server.name}: unavailable`)
        .join('\n');

      const instructions = [
        RESEARCH_AGENT_SYSTEM_PROMPT,
        skillPrompt,
        unavailable.length === 0
          ? ''
          : `## Unavailable data sources\n\n${unavailable}\n\nSay so instead of guessing.`,
      ]
        .filter((part) => part.length > 0)
        .join('\n\n');

      // Record external-tool provenance for the persisted tool-call rows.
      for (const [name, origin] of external.mapping) {
        context.toolOrigins.set(name, {
          serverId: origin.serverId,
          originalName: origin.originalName,
        });
      }

      // Bind the run service to this chat session: the tools never receive a
      // session id, yet the run they create must be the one `research.getSummary`
      // (keyed by session) and the run rail can find.
      const scopedServices: McpServices = {
        ...mcpServices,
        runs: scopeRuns(mcpServices.runs, context.sessionId),
      };
      // Read the budget per run: toggling the setting takes effect on the next
      // chat turn without restarting the app or rebuilding the approval policy.
      const { toolset } = await toolsetSettings.get();
      const sessionClient = await createInProcessClient(scopedServices, { toolset });
      const researchTools = guardToolSet(await sessionClient.tools());

      return createResearchAgent({
        model,
        // `researchTools` are already fenced by `guardToolSet`; fence only the
        // added tools, or their output would be JSON-escaped twice. Skill bodies
        // are user-installed (§6.5), so `load_skill` is not untrusted output.
        tools: {
          ...researchTools,
          ...guardToolSet(external.tools),
          load_skill: createLoadSkillTool({ skills }),
        },
        instructions,
        toolApproval: { ...toolApproval, ...external.approval },
        ...(context.reasoning === undefined ? {} : { reasoning: context.reasoning }),
      });
    },
    repository: new AgentRepository(container.core.database.db),
    streams: new AgentStreamRegistry(),
    // Decrypted fresh per run so keys saved after startup are covered. One
    // unreadable secret is skipped (see `listConfiguredSecrets`) rather than
    // disabling redaction for every other provider.
    resolveSecrets: () => aiProviderService.listConfiguredSecrets(),
  });

  // The browser channel service exposes pairing status and revocation to the
  // renderer over the extension.* IPC channels. Its `status` reads the live
  // container each call, so the port and pending state stay current. Revocation
  // goes through the container so the authenticated socket is closed too.
  channel = createDesktopChannelService({
    pairing: container.pairing,
    status: () => container.channelStatus,
    revoke: () => container.revokePairing(),
    openStorePage: async () => {
      await shell.openExternal(EXTENSION_STORE_URL);
      return true;
    },
  });

  // Channels without a service yet resolve to a structured NOT_IMPLEMENTED
  // error, so the renderer never hits Electron's opaque missing-handler fault.
  registerIpcHandlers(
    ipcMain,
    {
      app: {
        getInfo: () => ({
          name: APP_NAME,
          version: app.getVersion(),
          isPackaged: app.isPackaged,
          platform: process.platform as 'darwin' | 'win32' | 'linux',
          userDataPath: appPaths.userData,
        }),
      },
      channel,
      dashboard: container.core.dashboard,
      toolsetSettings,
      windowSettings: {
        get: async () => ({ closeToTray: (await windowSettingsStore.get()).closeToTray }),
        update: async (input) => {
          const next = await windowSettingsStore.update(input);
          applyCloseToTray(next.closeToTray);
          return { closeToTray: next.closeToTray };
        },
      },
      update: updateController,
      research: createResearchIpcHandlers({
        research: container.core.researchService,
        runs: researchRuns,
        reportsDir: appPaths.reports,
      }),
      evidence: createEvidenceIpcHandlers({
        evidence: container.core.repositories.evidence,
      }),
      opportunities: createOpportunitiesIpcHandlers({
        opportunities: container.core.repositories.opportunities,
        links: container.core.repositories.productLinks,
        scoring: container.core.opportunityScoring,
        assessments: container.core.repositories.opportunityAssessments,
      }),
      discovery: createDiscoveryIpcHandlers({ discovery: container.core.discovery }),
      market: createMarketIpcHandlers({
        listings: container.core.repositories.listings,
        reviews: container.core.repositories.reviews,
        keywords: container.core.repositories.keywords,
      }),
      trends: createTrendsIpcHandlers({
        trends: {
          importDocument: (input) => container.core.keywordTrendService.importDocument(input),
          getMarketView: (input) => container.core.keywordTrendService.getMarketView(input),
          getListingView: (input) => container.core.listingTrendService.getListingView(input),
          listSources: () => [
            ...container.core.keywordTrendService.listSources(),
            ...listBrowserTrendSources({
              platforms: container.core.repositories.platforms
                .list()
                .filter((row) => row.enabled)
                .map((row) => row.id),
              connected: container.channelStatus.connected,
            }),
          ],
        },
      }),
      listings: createListingsIpcHandlers({
        listings: container.core.repositories.listings,
        // The persisted seller row carries the display name and shop link.
        sellers: container.core.repositories.sellers,
      }),
      products: createProductsIpcHandlers({
        products: container.core.products,
        scoring: container.core.opportunityScoring,
        analysis: {
          getDemandAnalysis: (input) => container.core.productAnalysis.getDemandAnalysis(input),
          getCompetitionAnalysis: (input) =>
            container.core.productAnalysis.getCompetitionAnalysis(input),
          getCustomerAnalysis: (input) => container.core.productAnalysis.getCustomerAnalysis(input),
          getReviewSummary: (productId, options) =>
            container.core.productAnalysis.getReviewSummary(productId, options),
          listReviews: (productId, options) =>
            container.core.productAnalysis.listReviews(productId, options),
          getEntryStrategy: (input) => container.core.entryStrategy.getEntryStrategy(input),
        },
        backfillKeywords: (input) => container.core.keywordBackfill.backfill(input),
      }),
      keywords: createKeywordsIpcHandlers({
        keywords: container.core.keywordService,
      }),
      tracking: createTrackingIpcHandlers({ tracking: container.core.tracking }),
      sellers: createSellersIpcHandlers({
        sellers: container.core.repositories.sellers,
      }),
      social: createSocialIpcHandlers({
        posts: container.core.repositories.socialPosts,
        comments: container.core.repositories.socialComments,
        runs: container.core.repositories.socialIngestRuns,
        capture: container.socialCapture,
        listings: container.core.repositories.listings,
        postListings: container.core.repositories.socialPostListings,
      }),
      profit: createProfitIpcHandlers({
        profitEngine: container.core.profitEngine,
        profits: container.core.repositories.profits,
        scoring: container.core.opportunityScoring,
      }),
      sourcing: createSourcingIpcHandlers({
        profits: container.core.repositories.profits,
      }),
      reports: createReportsIpcHandlers({
        research: container.core.repositories.researchReports,
        opportunities: container.core.repositories.opportunities,
        evidence: container.core.repositories.evidence,
        productReports: container.core.productReports,
        appPaths: { reports: appPaths.reports },
        openPath: (filePath) => shell.openPath(filePath),
      }),
      database: createDatabaseService({
        handle: container.core.database,
        databasePath: container.databasePath,
        backupsDir: join(appPaths.database, 'backups'),
      }),
      platforms: {
        list: () => container.core.repositories.platforms.list(),
        setEnabled: (id, enabled) => {
          container.core.repositories.platforms.setEnabled(id, enabled);
          const platform = container.core.repositories.platforms.findById(id);
          if (platform === undefined) {
            throw new Error(`platform not found: ${id}`);
          }
          return platform;
        },
        update: (id, displayName) =>
          container.core.repositories.platforms.updateDisplayName(id, displayName),
      },
      agentChat: createAgentChatIpcHandlers(agentService),
      ai: aiHandlers,
      dataSources: dataSourceHandlers,
      mcpServers: createMcpServersIpcHandlers({
        store: mcpSettings,
        secretStore,
        connection: mcpManager,
        resolveSecrets: (server) => readSecretsFor(server),
      }),
      skills: createSkillsIpcHandlers({ settings: skillSettings, catalog: skillCatalog }),
    },
    {
      allowedOrigins: devServerUrl === undefined ? [] : [new URL(devServerUrl).origin],
      logger,
    },
  );

  // The main window must exist before a pairing request can be surfaced, so it
  // is created (and recreated/focused on demand) before the channel starts.
  let mainWindow = createTrackedMainWindow();
  await loadMainWindow(mainWindow, devServerUrl);

  function createTrackedMainWindow(): Electron.BrowserWindow {
    const window = createMainWindow();
    attachCloseToTray(window, {
      // Without a tray there is no way back to the window, so a failed tray
      // creation falls through to the normal close path.
      isCloseToTrayEnabled: () => closeToTray && appTray !== undefined,
      isQuitting: () => isQuitting,
      onHidden: () => {
        void showHintOnce();
      },
    });
    return window;
  }

  function revealMainWindow(): void {
    if (mainWindow.isDestroyed()) {
      mainWindow = createTrackedMainWindow();
      void loadMainWindow(mainWindow, devServerUrl);
    }
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
  }

  function ensureTray(): void {
    if (!closeToTray || appTray !== undefined) {
      return;
    }
    try {
      appTray = createAppTray({
        reveal: revealMainWindow,
        hide: () => {
          if (!mainWindow.isDestroyed()) {
            mainWindow.hide();
          }
        },
        quit: () => {
          isQuitting = true;
          app.quit();
        },
        iconDirectory: resolveTrayIconDirectory(app.isPackaged),
        locale: app.getLocale(),
      });
    } catch (error) {
      // A Linux desktop without a tray host must not break startup.
      logger.error({ err: error }, 'failed to create the system tray icon');
    }
  }

  function destroyTray(): void {
    appTray?.dispose();
    appTray = undefined;
  }

  function applyCloseToTray(enabled: boolean): void {
    closeToTray = enabled;
    if (enabled) {
      ensureTray();
      return;
    }
    destroyTray();
    // Never leave the app hidden with neither a window nor a tray icon.
    if (!mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      revealMainWindow();
    }
  }

  async function showHintOnce(): Promise<void> {
    try {
      const settings = await windowSettingsStore.get();
      if (settings.trayHintShown) {
        return;
      }
      if (!showTrayHint(revealMainWindow, app.getLocale())) {
        // Notifications are unsupported here: keep the one chance for a
        // platform/build that can show it.
        return;
      }
      await windowSettingsStore.update({ trayHintShown: true });
    } catch (error) {
      logger.warn({ err: error }, 'failed to show the tray hint');
    }
  }

  registerLifecycle({ revealMainWindow });

  ensureTray();

  // Expose the window-reveal helper to the `second-instance` handler registered
  // before the app was ready.
  focusExistingWindow = revealMainWindow;

  // Pairing events are forwarded directly (not via container.events) because
  // they also reveal/focus the window and re-read the channel status.
  container.pairing.on('pairingRequest', (request) => {
    revealMainWindow();
    sendToRenderers('extension.pairingRequest', request);
  });

  // Pairing transitions (approve/deny/revoke) re-read the combined status. The
  // container's `onStatusChanged` (wired above) covers connection transitions,
  // so the renderer's "Connected" badge also updates after the socket goes
  // active/disconnected, not only when pairing state changes.
  container.pairing.on('statusChanged', () => {
    forwardChannelStatus();
  });

  try {
    await container.start();
  } catch (error) {
    // A busy/stale socket must not make the whole application unusable; the
    // settings screen can retry the connection later. The contract has no
    // error field for the extension status, so log it and report the channel
    // as disconnected rather than crashing.
    logger.error({ err: error }, 'browser channel server failed to start');
    forwardChannelStatus();
  }

  trackingScheduler = new TrackingScheduler({
    tracking: container.core.tracking,
    isBrowserConnected: () => container.channelStatus.connected,
  });
  trackingScheduler.start();

  updateController.start();
}

if (hasSingleInstanceLock) {
  app
    .whenReady()
    .then(bootstrap)
    .catch((error: unknown) => {
      console.error('Failed to start Product Intelligence', error);
      app.quit();
    });
}

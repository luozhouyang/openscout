import { basename, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import type { Server as HttpServer } from 'node:http';

import {
  buildSkillCatalogPrompt,
  createLanguageModel,
  createLoadSkillTool,
  createResearchAgent,
  createToolApprovalPolicy,
  guardToolSet,
  RESEARCH_AGENT_SYSTEM_PROMPT,
} from '@openscout/agent-runtime';
import { AgentRepository } from '@openscout/database';
import { listBrowserTrendSources } from '@openscout/core';
import type { ReviewAspectLlmClient } from '@openscout/core/container';
import {
  McpConnectionManager,
  RateLimiter,
  buildExternalTools,
  closeSharedGuardedFetch,
  createAiSdkMcpClient,
  secretKeyFor,
} from '@openscout/mcp-client';
import { createInProcessClient, scopeRuns, type McpServices } from '@openscout/mcp-server';
import { AppError } from '@openscout/shared';
import { generateText } from 'ai';
import type { Logger } from 'pino';

import { autostartFilePath, isAutostartEnabled, setAutostartEnabled } from './autostart.ts';
import { AgentService } from './agent/agent-service.ts';
import { AgentStreamRegistry } from './agent/stream-registry.ts';
import { type AppPaths } from './app-paths.ts';
import { type ChannelService, createDesktopChannelService } from './channel/service.ts';
import { createStatusForwarder } from './channel/status-forwarder.ts';
import { APP_NAME, DAEMON_VERSION, findRepoRoot } from './config.ts';
import { EventHub } from './events.ts';
import type { DaemonContext } from './routes/context.ts';
import { resolveSafeReportFile } from '@openscout/core';
import { resolveMigrationsFolder } from '@openscout/core';
import { resolveMarket } from '@openscout/core';
import { createLogger } from './logging/logger.ts';
import { AiProviderService } from './services/ai-provider-service.ts';
import {
  AiProviderSettingsStore,
  toProviderSettingsPort,
} from './services/ai-provider-settings.ts';
import { createDesktopContainer, type DesktopContainer } from './services/container.ts';
import { McpSettingsStore } from './services/mcp-settings-store.ts';
import { ReportService, createReportWriter } from '@openscout/core';
import { type SafeStorageLike, SecretStore } from './services/secret-store.ts';
import { SkillCatalog } from './services/skill-catalog.ts';
import { SkillSettingsStore } from './services/skill-settings-store.ts';
import { ToolsetSettingsStore } from './services/toolset-settings-store.ts';
import { TrackingScheduler } from './services/tracking-scheduler.ts';
import { DaemonUpdateService } from './services/update-service.ts';
import { WindowSettingsStore } from './services/window-settings-store.ts';
import { withResearchRunEvents } from './services/research-run-events.ts';

export interface DaemonRuntimeOptions {
  appPaths: AppPaths;
  httpServer: HttpServer;
  hub: EventHub;
  logger?: Logger | undefined;
  safeStorage: SafeStorageLike;
  appVersion?: string | undefined;
  channelPort?: number | undefined;
}

export interface DaemonRuntime {
  appPaths: AppPaths;
  container: DesktopContainer;
  context: DaemonContext;
  logger: Logger;
  reportService: ReportService;
  trackingScheduler: TrackingScheduler | undefined;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export async function createDaemonRuntime(options: DaemonRuntimeOptions): Promise<DaemonRuntime> {
  const { appPaths, hub, safeStorage } = options;
  const appVersion = options.appVersion ?? DAEMON_VERSION;
  const logger = options.logger ?? createLogger({ logsDir: appPaths.logs });
  const repoRoot = findRepoRoot() ?? process.cwd();
  const migrationsFolder = resolveMigrationsFolder({ isPackaged: false, cwd: repoRoot });

  let channel: ChannelService | undefined;
  const forwardChannelStatus = createStatusForwarder({
    channel: () => channel,
    send: (channelName: string, payload: unknown) => {
      hub.publish(channelName, payload);
    },
  });

  const reportService = new ReportService({ reportsDir: appPaths.reports });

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

  const container = createDesktopContainer({
    appPaths,
    logger,
    migrationsFolder,
    appVersion,
    httpServer: options.httpServer,
    ...(options.channelPort === undefined ? {} : { channelPort: options.channelPort }),
    onStatusChanged: forwardChannelStatus,
    reportWriter: createReportWriter(reportService),
    reviewAspectLlm,
  });

  const unsubscribeContainer = container.events.onAny((channelName, payload) => {
    hub.publish(channelName, payload);
  });
  const onPairingRequest = (request: unknown): void => {
    hub.publish('extension.pairingRequest', request);
  };
  const onPairingStatus = (): void => {
    forwardChannelStatus();
  };
  container.pairing.on('pairingRequest', onPairingRequest);
  container.pairing.on('statusChanged', onPairingStatus);
  const unsubscribePairingRequest = (): void => {
    container.pairing.off('pairingRequest', onPairingRequest);
  };
  const unsubscribePairingStatus = (): void => {
    container.pairing.off('statusChanged', onPairingStatus);
  };

  const updateController = new DaemonUpdateService(appVersion);

  const windowSettingsStore = new WindowSettingsStore({
    filePath: join(appPaths.userData, 'window-settings.json'),
  });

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
    userAgent: `openscout/${appVersion}`,
  });
  aiProviderServiceRef = aiProviderService;
  container.core.reviewAnalysis.retryPendingLlm();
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
    products: {
      list: (listOptions) => container.core.products.list(listOptions),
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
  const mcpClient = await createInProcessClient(mcpServices);
  const toolApproval = createToolApprovalPolicy(
    new Map(
      mcpClient.definitions.map((definition) => [definition.name, { mutates: definition.mutates }]),
    ),
  );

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
  const externalRateLimiters = new Map<string, RateLimiter>();
  const shutdownMcp = () => {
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

  void (async () => {
    await mcpManager.connectAll(await mcpSettings.list(), await readAllMcpSecrets());
    await skillCatalog.scan();
  })().catch((error: unknown) => {
    logger.warn({ err: error }, 'mcp/skills preload failed');
  });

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
      await mcpManager.connectAll(servers, await readAllMcpSecrets());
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
      for (const [name, origin] of external.mapping) {
        context.toolOrigins.set(name, {
          serverId: origin.serverId,
          originalName: origin.originalName,
        });
      }
      const scopedServices: McpServices = {
        ...mcpServices,
        runs: scopeRuns(mcpServices.runs, context.sessionId),
      };
      const { toolset } = await toolsetSettings.get();
      const sessionClient = await createInProcessClient(scopedServices, { toolset });
      const researchTools = guardToolSet(await sessionClient.tools());
      return createResearchAgent({
        model,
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
    resolveSecrets: () => aiProviderService.listConfiguredSecrets(),
  });

  channel = createDesktopChannelService({
    pairing: container.pairing,
    status: () => container.channelStatus,
    revoke: () => container.revokePairing(),
    openStorePage: async () => true,
  });

  const autostartOptions = {
    dataDir: appPaths.userData,
    port: options.channelPort,
  };
  const autostartService = {
    async get() {
      const supported = process.platform === 'darwin' || process.platform === 'linux';
      if (!supported) {
        return { enabled: false, supported: false };
      }
      const enabled = await isAutostartEnabled(autostartOptions);
      let path: string | undefined;
      try {
        path = autostartFilePath(autostartOptions);
      } catch {
        path = undefined;
      }
      return {
        enabled,
        supported: true,
        ...(path === undefined ? {} : { path }),
      };
    },
    async set(enabled: boolean) {
      const supported = process.platform === 'darwin' || process.platform === 'linux';
      if (!supported) {
        throw new AppError('NOT_IMPLEMENTED', 'Autostart is not supported on this platform');
      }
      await setAutostartEnabled(autostartOptions, enabled);
      return autostartService.get();
    },
  };

  const context: DaemonContext = {
    appVersion,
    appPaths,
    logger,
    hub,
    container,
    channel,
    toolsetSettings,
    windowSettingsStore,
    updateController,
    autostart: autostartService,
    researchRuns,
    aiProviderSettings: providerSettings,
    secretStore,
    aiProviderService,
    mcpSettings,
    mcpManager,
    skillSettings,
    skillCatalog,
    agentService,
    reportFiles: {
      async read(reportId: string) {
        const report = container.core.repositories.researchReports.findReport(reportId);
        if (report === undefined) return undefined;
        try {
          const safePath = await resolveSafeReportFile(appPaths.reports, report.filePath);
          const data = await readFile(safePath);
          return {
            data: new Uint8Array(data),
            format: report.format,
            filename: basename(safePath).replace(/["\r\n]/g, '_'),
          };
        } catch {
          return undefined;
        }
      },
    },
  };

  let trackingScheduler: TrackingScheduler | undefined;
  let stopped = false;
  const unsubscribeEvents = () => {
    unsubscribeContainer();
    unsubscribePairingRequest();
    unsubscribePairingStatus();
  };

  return {
    appPaths,
    container,
    context,
    logger,
    reportService,
    get trackingScheduler() {
      return trackingScheduler;
    },
    async start() {
      try {
        await container.start();
      } catch (error) {
        logger.error({ err: error }, 'browser channel server failed to start');
        forwardChannelStatus();
      }
      trackingScheduler = new TrackingScheduler({
        tracking: container.core.tracking,
        isBrowserConnected: () => container.channelStatus.connected,
      });
      trackingScheduler.start();
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      trackingScheduler?.stop();
      trackingScheduler = undefined;
      shutdownMcp();
      unsubscribeEvents();
      await container.stop();
      logger.flush?.();
    },
  };
}

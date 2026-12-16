import type { ResearchService } from '@product-scout/core';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AppSettingsSchema,
  IpcMap,
  PlatformSchema,
  type AgentSession,
  type DataSource,
  type AppInfo,
  type Evidence,
  type IpcChannel,
  type ProfitCalculationInput,
  type ProfitCalculationResult,
  type UpdateStatus,
} from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';
import { describe, expect, it, vi } from 'vitest';

import { createEmptyDashboardSummary, EMPTY_DASHBOARD_SUMMARY } from './handlers/dashboard';
import { createEvidenceIpcHandlers } from './handlers/evidence';
import { createKeywordsIpcHandlers } from './handlers/keywords';
import { createDataSourcesIpcHandlers, type DataSourceStoreInput } from './handlers/data-sources';
import { createMarketIpcHandlers } from './handlers/market';
import { createOpportunitiesIpcHandlers } from './handlers/opportunities';
import { createProductsIpcHandlers } from './handlers/products';
import { createProfitIpcHandlers } from './handlers/profit';
import { createReportsIpcHandlers } from './handlers/reports';
import { createResearchIpcHandlers } from './handlers/research';
import { createSourcingIpcHandlers } from './handlers/sourcing';
import {
  IPC_ERROR_PREFIX,
  createIpcHandler,
  createIpcRouter,
  isTrustedIpcSender,
  registerIpcHandlers,
  type IpcInvokeEvent,
  type IpcRouterOptions,
  type IpcServices,
} from './router';

const RENDERER_ROOT = '/app/out/renderer';
const FILE_EVENT: IpcInvokeEvent = {
  senderFrame: { url: `file://${RENDERER_ROOT}/index.html` },
};
const DEV_ORIGIN = 'http://localhost:5173';
const DEV_EVENT: IpcInvokeEvent = {
  senderFrame: { url: `${DEV_ORIGIN}/dashboard` },
};

const REMOTE_EVENT: IpcInvokeEvent = {
  senderFrame: { url: 'https://evil.example/dashboard' },
};

const APP_INFO: AppInfo = {
  name: 'Product Intelligence',
  version: '0.1.0',
  isPackaged: false,
  platform: 'darwin',
  userDataPath: '/tmp/product-intelligence',
};

const AGENT_SESSION: AgentSession = {
  id: 's1',
  goal: 'Find wall art niches',
  status: 'active',
  createdAt: '2026-12-07T00:00:00.000Z',
  metadata: {},
};

const EVIDENCE: Evidence = {
  id: 'ev-1',
  sourceType: 'marketplace',
  collectedAt: '2026-12-01T00:00:00.000Z',
  metadata: {},
};

const PROFIT_INPUT: ProfitCalculationInput = {
  sellingPrice: 20,
  quantity: 1,
  costs: {
    purchaseCost: 4,
    productionCost: 0,
    packagingCost: 0,
    inboundShipping: 0,
    outboundShipping: 0,
    platformFees: 0,
    paymentFees: 0,
    advertisingCost: 0,
    refundAllowance: 0,
    taxCost: 0,
    otherCosts: 0,
    currency: 'USD',
  },
  feeRule: {
    platform: 'etsy',
    market: 'US',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
  },
};

const PROFIT_RESULT: ProfitCalculationResult = {
  revenue: 20,
  totalVariableCost: 8,
  grossProfit: 16,
  netProfit: 12,
  grossMargin: 0.8,
  netMargin: 0.6,
  breakEvenPrice: 8,
};

const PAYBACK_INPUT = {
  netProfitPerUnit: 5,
  purchaseCostPerUnit: 8,
  fixedCosts: 1000,
  minimumOrderQuantity: 100,
  expectedMonthlyUnits: 40,
  currency: 'USD' as const,
};

const PAYBACK_RESULT = {
  breakEvenUnits: 200,
  inventoryInvestment: 800,
  totalUpfrontCost: 1800,
  paybackMonths: 9,
  warnings: [],
  assumptions: [],
  method: 'unit_economics_payback_v1' as const,
};

function trustedRouter(services: IpcServices = {}, options: IpcRouterOptions = {}) {
  return createIpcRouter(services, { rendererRoot: RENDERER_ROOT, ...options });
}

/** Inert product service; tests override only the calls they assert. */
function productsServiceStub() {
  return {
    list: vi.fn(() => ({ items: [], total: 0 })),
    listKeywordFacets: vi.fn(() => []),
    get: vi.fn(),
    update: vi.fn(),
    merge: vi.fn(),
    split: vi.fn(),
    archive: vi.fn(),
    delete: vi.fn(() => false),
    listMatches: vi.fn(() => ({ groups: [], total: 0 })),
    resolveMatch: vi.fn(() => ({ merged: false })),
    promoteOpportunity: vi.fn(),
    updateKeywords: vi.fn(() => []),
    updateCompetitors: vi.fn(() => []),
    updateOpportunities: vi.fn(() => []),
    suggestKeywords: vi.fn(() => []),
    suggestCompetitors: vi.fn(() => []),
    getEvidence: vi.fn(() => []),
  };
}

function transportPayload(error: unknown): Record<string, unknown> {
  const message = error instanceof Error ? error.message : String(error);
  const index = message.indexOf(IPC_ERROR_PREFIX);
  expect(index).toBeGreaterThanOrEqual(0);
  return JSON.parse(message.slice(index + IPC_ERROR_PREFIX.length)) as Record<string, unknown>;
}

function fakeIpcMain() {
  const handlers = new Map<string, (event: IpcInvokeEvent, input: unknown) => unknown>();
  return {
    handlers,
    handle(channel: string, listener: (event: IpcInvokeEvent, input: unknown) => unknown): void {
      if (handlers.has(channel)) {
        throw new Error(`Duplicate handler for ${channel}`);
      }
      handlers.set(channel, listener);
    },
    removeHandler(channel: string): void {
      handlers.delete(channel);
    },
    invoke(channel: string, event: IpcInvokeEvent, input: unknown): Promise<unknown> {
      const handler = handlers.get(channel);
      if (!handler) {
        throw new Error(`No handler registered for ${channel}`);
      }
      return Promise.resolve(handler(event, input));
    },
  };
}

describe('createIpcHandler', () => {
  it('rejects invalid input before calling the service', async () => {
    const service = vi.fn();
    const handler = createIpcHandler({
      input: {
        parse: () => {
          throw new Error('bad input');
        },
      } as never,
      handler: service,
    });

    await expect(handler({} as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(service).not.toHaveBeenCalled();
  });

  it('wraps service errors as AppError without leaking stack', async () => {
    const handler = createIpcHandler({
      input: { parse: (value: unknown) => value } as never,
      handler: async () => {
        throw new Error('database exploded');
      },
    });

    const error = await handler({} as never).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(transportPayload(error)).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
      retryable: false,
    });
    expect(error).not.toHaveProperty('stack', expect.stringContaining('database exploded'));
  });

  it('preserves an AppError code, retryability and context', async () => {
    const handler = createIpcHandler({
      input: { parse: (value: unknown) => value } as never,
      handler: async () => {
        throw new AppError('DATABASE_ERROR', 'database is locked', {
          retryable: true,
          context: { table: 'platforms' },
        });
      },
    });

    const error = await handler({} as never).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'DATABASE_ERROR', retryable: true });
    expect(transportPayload(error)).toEqual({
      code: 'DATABASE_ERROR',
      message: 'database is locked',
      retryable: true,
      context: { table: 'platforms' },
    });
  });

  it('rejects an invalid handler output instead of trusting it', async () => {
    const handler = createIpcHandler({
      input: { parse: (value: unknown) => value } as never,
      output: AppSettingsSchema,
      handler: async () => ({ theme: 'neon' }) as never,
    });

    await expect(handler({} as never)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('normalizes a Zod input failure to INVALID_INPUT', async () => {
    const handler = createIpcHandler({
      input: AppSettingsSchema,
      handler: async (input) => input,
    });

    await expect(handler({} as never, { theme: 'neon' } as never)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});

describe('createIpcRouter', () => {
  it('rejects an unknown channel without dispatching', async () => {
    const router = trustedRouter();
    await expect(
      router.invoke('not.a.channel' as IpcChannel, FILE_EVENT, undefined),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it.each(['toString', '__proto__', 'constructor'])(
    'rejects the prototype-chain channel %s',
    async (channel) => {
      const getInfo = vi.fn(() => APP_INFO);
      const router = trustedRouter({ app: { getInfo } });

      await expect(router.invoke(channel, FILE_EVENT, undefined)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      expect(getInfo).not.toHaveBeenCalled();
    },
  );

  it('rejects an untrusted sender before calling a handler', async () => {
    const getInfo = vi.fn(() => APP_INFO);
    const router = trustedRouter({ app: { getInfo } });

    await expect(router.invoke('app.getInfo', REMOTE_EVENT, undefined)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(getInfo).not.toHaveBeenCalled();
  });

  it('rejects a file sender outside the renderer root', async () => {
    const router = trustedRouter({ app: { getInfo: () => APP_INFO } });
    await expect(
      router.invoke('app.getInfo', { senderFrame: { url: 'file:///etc/passwd' } }, undefined),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('validates input and output on the happy path', async () => {
    const router = trustedRouter({ app: { getInfo: () => APP_INFO } });
    await expect(router.invoke('app.getInfo', FILE_EVENT, undefined)).resolves.toEqual(APP_INFO);
  });

  it('opens the extension store page through the channel service', async () => {
    const openStorePage = vi.fn(async () => ({ ok: true }));
    const router = trustedRouter({
      channel: {
        getStatus: vi.fn(async () => ({ installed: false, connected: false })),
        revokePairing: vi.fn(async () => ({ revoked: false })),
        respondToPairing: vi.fn(async () => ({ ok: true })),
        openStorePage,
      },
    });

    await expect(router.invoke('extension.openStorePage', FILE_EVENT, undefined)).resolves.toEqual({
      ok: true,
    });
    expect(openStorePage).toHaveBeenCalledTimes(1);
  });

  it('delegates update channels to the update controller', async () => {
    const status: UpdateStatus = {
      state: 'downloaded',
      currentVersion: '0.1.0',
      availableVersion: '0.2.0',
      installable: true,
      channel: 'stable',
    };
    const update = {
      getStatus: vi.fn(() => status),
      check: vi.fn(async () => status),
      install: vi.fn(async () => ({ ok: true })),
      openReleasePage: vi.fn(async () => ({ ok: true })),
    };
    const router = trustedRouter({ update });

    await expect(router.invoke('update.getStatus', FILE_EVENT, undefined)).resolves.toEqual(status);
    await expect(router.invoke('update.check', FILE_EVENT, undefined)).resolves.toEqual(status);
    await expect(router.invoke('update.install', FILE_EVENT, undefined)).resolves.toEqual({
      ok: true,
    });
    await expect(router.invoke('update.openReleasePage', FILE_EVENT, undefined)).resolves.toEqual({
      ok: true,
    });
  });

  it('returns NOT_IMPLEMENTED for contract channels without a service', async () => {
    const router = trustedRouter();
    await expect(
      router.invoke('research.create', FILE_EVENT, {
        goal: 'Find wall art niches',
        platforms: ['etsy'],
      }),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
  });

  it('lets research.list be invoked without an input payload', async () => {
    const list = vi.fn(() => []);
    const research = {
      create: vi.fn(),
      list,
      get: vi.fn(),
      start: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      cancel: vi.fn(),
    } as unknown as ResearchService;
    const router = trustedRouter({ research: createResearchIpcHandlers({ research }) });

    await expect(router.invoke('research.list', FILE_EVENT, undefined)).resolves.toEqual([]);
    expect(list).toHaveBeenCalledWith({});
  });

  it('returns an honest empty dashboard summary when aggregation is unavailable', async () => {
    const router = trustedRouter();
    const summary = await router.invoke('dashboard.getSummary', FILE_EVENT, undefined);

    expect(summary).toMatchObject({
      available: false,
      recentTasks: [],
      topOpportunities: [],
    });
    expect((summary as { warnings: string[] }).warnings.length).toBeGreaterThan(0);
  });

  it('delegates settings and platform calls to injected services', async () => {
    const settings = {
      theme: 'system' as const,
      locale: 'en-US',
      defaultCurrency: 'USD',
      dataRetentionDays: 30,
    };
    const platform = {
      id: 'etsy',
      name: 'etsy',
      displayName: 'Etsy',
      enabled: true,
    };
    const updateSettings = vi.fn(() => ({ ...settings, theme: 'dark' as const }));
    const setEnabled = vi.fn(() => ({ ...platform, enabled: false }));
    const router = trustedRouter({
      settings: {
        get: () => settings,
        update: updateSettings,
      },
      platforms: {
        list: () => [platform],
        setEnabled,
        update: () => ({ ...platform, displayName: 'Etsy US' }),
      },
    });

    await expect(router.invoke('settings.update', FILE_EVENT, { theme: 'dark' })).resolves.toEqual(
      expect.objectContaining({ theme: 'dark' }),
    );
    expect(updateSettings).toHaveBeenCalledWith({ theme: 'dark' });

    await expect(
      router.invoke('platforms.setEnabled', FILE_EVENT, { id: 'etsy', enabled: false }),
    ).resolves.toEqual({ ...platform, enabled: false });
    expect(PlatformSchema.parse(platform)).toEqual(platform);
    expect(setEnabled).toHaveBeenCalledWith('etsy', false);
  });

  it('reads and updates window settings through the contract channels', async () => {
    const updateWindow = vi.fn((input: { closeToTray?: boolean }) => ({
      closeToTray: input.closeToTray ?? true,
    }));
    const router = trustedRouter({
      windowSettings: {
        get: () => ({ closeToTray: true }),
        update: updateWindow,
      },
    });

    await expect(router.invoke('settings.getWindow', FILE_EVENT, undefined)).resolves.toEqual({
      closeToTray: true,
    });

    await expect(
      router.invoke('settings.updateWindow', FILE_EVENT, { closeToTray: false }),
    ).resolves.toEqual({ closeToTray: false });
    expect(updateWindow).toHaveBeenCalledWith({ closeToTray: false });
  });

  it('reports settings.getWindow as NOT_IMPLEMENTED without a window settings service', async () => {
    const router = trustedRouter({});

    await expect(router.invoke('settings.getWindow', FILE_EVENT, undefined)).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    });
  });

  it('reports settings.updateWindow as NOT_IMPLEMENTED without a window settings service', async () => {
    const router = trustedRouter({});

    await expect(
      router.invoke('settings.updateWindow', FILE_EVENT, { closeToTray: false }),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
  });

  it('forwards agent chat calls and the IPC sender to start', async () => {
    const start = vi.fn(async () => ({ runId: 'r1' }));
    const cancel = vi.fn(async () => ({ cancelled: true }));
    const reconnect = vi.fn(() => ({ runId: 'r1', chunks: [] }));
    const getSession = vi.fn(() => ({ session: AGENT_SESSION, messages: [] }));
    const listSessions = vi.fn(() => [AGENT_SESSION]);
    const updateSession = vi.fn((input: { sessionId: string; goal: string }) => ({
      ...AGENT_SESSION,
      id: input.sessionId,
      goal: input.goal,
    }));
    const deleteSession = vi.fn(() => ({ deleted: true }));
    const router = trustedRouter({
      agentChat: {
        start,
        cancel,
        reconnect,
        getSession,
        listSessions,
        updateSession,
        deleteSession,
      },
    });
    const sender = { id: 7, send: vi.fn() };
    const event: IpcInvokeEvent = { ...FILE_EVENT, sender };

    const startInput = {
      sessionId: 's1',
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
      trigger: 'submit-message' as const,
    };
    await expect(router.invoke('agent.chat.start', event, startInput)).resolves.toEqual({
      runId: 'r1',
    });
    expect(start).toHaveBeenCalledWith(startInput, sender);

    await expect(
      router.invoke('agent.chat.cancel', event, { sessionId: 's1', runId: 'r1' }),
    ).resolves.toEqual({ cancelled: true });
    expect(cancel).toHaveBeenCalledWith({ sessionId: 's1', runId: 'r1' });

    await expect(
      router.invoke('agent.chat.reconnect', event, { sessionId: 's1' }),
    ).resolves.toEqual({ runId: 'r1', chunks: [] });
    expect(reconnect).toHaveBeenCalledWith({ sessionId: 's1' });

    await expect(router.invoke('agent.listSessions', event, undefined)).resolves.toEqual([
      AGENT_SESSION,
    ]);
    expect(listSessions).toHaveBeenCalledTimes(1);

    await expect(router.invoke('agent.getSession', event, { sessionId: 's1' })).resolves.toEqual({
      session: AGENT_SESSION,
      messages: [],
    });
    expect(getSession).toHaveBeenCalledWith({ sessionId: 's1' });

    await expect(
      router.invoke('agent.updateSession', event, { sessionId: 's1', goal: 'Renamed goal' }),
    ).resolves.toMatchObject({ id: 's1', goal: 'Renamed goal' });
    expect(updateSession).toHaveBeenCalledWith({ sessionId: 's1', goal: 'Renamed goal' });

    await expect(router.invoke('agent.deleteSession', event, { sessionId: 's1' })).resolves.toEqual(
      { deleted: true },
    );
    expect(deleteSession).toHaveBeenCalledWith({ sessionId: 's1' });
  });

  it('requires an IPC sender before starting an agent run', async () => {
    const start = vi.fn(async () => ({ runId: 'r1' }));
    const router = trustedRouter({
      agentChat: {
        start,
        cancel: vi.fn(),
        reconnect: vi.fn(),
        getSession: vi.fn(),
        listSessions: vi.fn(() => []),
        updateSession: vi.fn(),
        deleteSession: vi.fn(),
      },
    });

    const error = await router
      .invoke('agent.chat.start', FILE_EVENT, {
        sessionId: 's1',
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
        trigger: 'submit-message',
      })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(transportPayload(error)).toMatchObject({
      message: 'IPC sender is unavailable',
    });
    expect(start).not.toHaveBeenCalled();
  });

  it('wires the ai provider channels', async () => {
    const listProviders = vi.fn(async () => []);
    const saveProvider = vi.fn(async (input: { name: string; kind: 'openai'; model: string }) => ({
      id: 'p1',
      name: input.name,
      kind: input.kind,
      model: input.model,
      enabled: true,
      hasApiKey: false,
    }));
    const testProvider = vi.fn(async () => ({ ok: true, latencyMs: 3 }));
    const deleteProvider = vi.fn(async () => ({ deleted: true }));
    const router = trustedRouter({
      ai: { listProviders, saveProvider, deleteProvider, testProvider },
    });

    await expect(router.invoke('ai.listProviders', FILE_EVENT, undefined)).resolves.toEqual([]);
    expect(listProviders).toHaveBeenCalledTimes(1);

    const saveInput = { name: 'OpenAI', kind: 'openai' as const, model: 'gpt-4o-mini' };
    await expect(router.invoke('ai.saveProvider', FILE_EVENT, saveInput)).resolves.toEqual({
      id: 'p1',
      name: 'OpenAI',
      kind: 'openai',
      model: 'gpt-4o-mini',
      enabled: true,
      hasApiKey: false,
    });
    expect(saveProvider).toHaveBeenCalledWith(saveInput);

    await expect(
      router.invoke('ai.testProvider', FILE_EVENT, { providerId: 'p1' }),
    ).resolves.toEqual({ ok: true, latencyMs: 3 });
    expect(testProvider).toHaveBeenCalledWith({ providerId: 'p1' });

    await expect(
      router.invoke('ai.deleteProvider', FILE_EVENT, { providerId: 'p1' }),
    ).resolves.toEqual({ deleted: true });
    expect(deleteProvider).toHaveBeenCalledWith({ providerId: 'p1' });
  });

  it('wires the data source channels', async () => {
    const source: DataSource = {
      id: 'source-1',
      name: 'Etsy collector',
      sourceType: 'marketplace',
      enabled: true,
      config: { endpoint: 'https://api.example.com' },
    };
    const store = {
      listDataSources: vi.fn(() => [source]),
      upsertDataSource: vi.fn((input: DataSourceStoreInput): DataSource => ({
        id: input.id,
        name: input.name,
        sourceType: input.sourceType,
        enabled: input.enabled ?? source.enabled,
        config: input.config ?? source.config,
      })),
      deleteDataSource: vi.fn(() => true),
    };
    const router = trustedRouter({
      dataSources: createDataSourcesIpcHandlers({ dataSources: store }),
    });

    await expect(router.invoke('dataSources.list', FILE_EVENT, undefined)).resolves.toEqual([
      source,
    ]);
    await expect(
      router.invoke('dataSources.save', FILE_EVENT, {
        name: 'New source',
        sourceType: 'schedule',
      }),
    ).resolves.toMatchObject({ name: 'New source', sourceType: 'schedule' });
    await expect(
      router.invoke('dataSources.delete', FILE_EVENT, { id: 'source-1' }),
    ).resolves.toEqual({ deleted: true });
  });

  it('wires the evidence, opportunity, market, profit and sourcing channels', async () => {
    const router = trustedRouter({
      evidence: createEvidenceIpcHandlers({
        evidence: { findById: (id) => (id === EVIDENCE.id ? EVIDENCE : undefined) },
      }),
      opportunities: createOpportunitiesIpcHandlers({
        opportunities: {
          findById: () => undefined,
          list: () => [],
          getLatestScores: () => [],
          listEvidence: () => [],
        },
      }),
      market: createMarketIpcHandlers({ listings: { list: () => [] } }),
      profit: createProfitIpcHandlers({
        profitEngine: {
          calculateProfit: () => PROFIT_RESULT,
          calculatePayback: () => PAYBACK_RESULT,
          simulateProfit: () => ({ scenarios: [] }),
        },
        profits: {
          saveScenario: (input) => ({ ...input, createdAt: '2026-12-08T00:00:00.000Z' }),
          findScenario: () => undefined,
          listScenarios: () => [],
          deleteScenario: () => true,
        },
        createId: () => 'scenario-1',
      }),
      sourcing: createSourcingIpcHandlers({
        profits: {
          listSuppliers: () => [],
          listQuotes: () => [],
          listQuotesByProduct: () => [],
          listAllQuotes: () => [],
          findSupplier: () => undefined,
          upsertSupplier: (input) => input,
          deleteSupplier: () => true,
          upsertQuote: (input) => input,
          deleteQuote: () => true,
        },
      }),
    });

    await expect(
      router.invoke('evidence.get', FILE_EVENT, { evidenceId: 'ev-1' }),
    ).resolves.toEqual(EVIDENCE);
    await expect(router.invoke('opportunities.list', FILE_EVENT, {})).resolves.toEqual([]);
    await expect(
      router.invoke('market.getOverview', FILE_EVENT, { marketId: 'US' }),
    ).resolves.toMatchObject({ available: false, listingCount: 0, keywordCount: 0 });
    await expect(router.invoke('profit.calculate', FILE_EVENT, PROFIT_INPUT)).resolves.toEqual(
      PROFIT_RESULT,
    );
    await expect(
      router.invoke('profit.calculatePayback', FILE_EVENT, PAYBACK_INPUT),
    ).resolves.toEqual(PAYBACK_RESULT);
    await expect(router.invoke('sourcing.listSuppliers', FILE_EVENT, {})).resolves.toEqual([]);

    const saved = await router.invoke('profit.saveScenario', FILE_EVENT, {
      name: 'Base case',
      input: PROFIT_INPUT,
    });
    expect(saved).toMatchObject({ id: 'scenario-1', result: PROFIT_RESULT });
  });

  it('wires the workspace crud channels', async () => {
    const task = {
      id: 'task-1',
      name: 'wall art',
      status: 'pending' as const,
      input: { goal: 'wall art', platforms: ['etsy'] },
      platforms: ['etsy'],
      progress: 0,
      createdAt: '2026-12-07T00:00:00.000Z',
    };
    const researchService = {
      create: vi.fn(),
      list: vi.fn(() => [task]),
      get: vi.fn(() => task),
      update: vi.fn((_id: string, name: string) => ({ ...task, name })),
      delete: vi.fn(() => true),
      start: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      cancel: vi.fn(),
      rerunStep: vi.fn(),
    } as unknown as ResearchService;
    const platform = { id: 'etsy', name: 'etsy', displayName: 'Etsy', enabled: true };
    const reportRecord = {
      id: 'report-1',
      taskId: 'task-1',
      opportunityIds: [],
      format: 'markdown' as const,
      filePath: '/tmp/product-intelligence-reports/r.md',
      generatedAt: '2026-12-07T00:00:00.000Z',
      evidenceIds: [],
    };
    const deleteReport = vi.fn(() => true);
    const openPath = vi.fn(async () => '');
    const router = trustedRouter({
      research: createResearchIpcHandlers({ research: researchService }),
      platforms: {
        list: () => [platform],
        setEnabled: () => platform,
        update: (_id, displayName) => ({ ...platform, displayName }),
      },
      profit: createProfitIpcHandlers({
        profitEngine: {
          calculateProfit: () => PROFIT_RESULT,
          calculatePayback: () => PAYBACK_RESULT,
          simulateProfit: () => ({ scenarios: [] }),
        },
        profits: {
          saveScenario: (input) => ({ ...input, createdAt: '2026-12-08T00:00:00.000Z' }),
          findScenario: () => undefined,
          listScenarios: () => [],
          deleteScenario: () => true,
        },
      }),
      sourcing: createSourcingIpcHandlers({
        profits: {
          listSuppliers: () => [],
          listQuotes: () => [],
          listQuotesByProduct: () => [],
          listAllQuotes: () => [],
          findSupplier: () => undefined,
          upsertSupplier: (input) => input,
          deleteSupplier: () => true,
          upsertQuote: (input) => input,
          deleteQuote: () => true,
        },
        createId: () => 'supplier-1',
      }),
      reports: createReportsIpcHandlers({
        research: {
          findReport: () => reportRecord,
          listReportRecords: () => [],
          deleteReport,
        },
        appPaths: { reports: '/tmp/product-intelligence-reports' },
        openPath,
      }),
    });

    await expect(
      router.invoke('research.update', FILE_EVENT, { id: 'task-1', name: 'Renamed' }),
    ).resolves.toMatchObject({ id: 'task-1', name: 'Renamed' });
    await expect(router.invoke('research.delete', FILE_EVENT, { id: 'task-1' })).resolves.toEqual({
      deleted: true,
    });
    await expect(
      router.invoke('platforms.update', FILE_EVENT, { id: 'etsy', displayName: 'Etsy US' }),
    ).resolves.toEqual({ ...platform, displayName: 'Etsy US' });
    await expect(router.invoke('profit.listScenarios', FILE_EVENT, {})).resolves.toEqual([]);
    await expect(
      router.invoke('profit.deleteScenario', FILE_EVENT, { id: 'scenario-1' }),
    ).resolves.toEqual({ deleted: true });
    await expect(
      router.invoke('sourcing.saveSupplier', FILE_EVENT, {
        name: 'Printful',
        verificationStatus: 'unverified',
      }),
    ).resolves.toMatchObject({ id: 'supplier-1', name: 'Printful' });
    await expect(
      router.invoke('sourcing.deleteSupplier', FILE_EVENT, { id: 'supplier-1' }),
    ).resolves.toEqual({ deleted: true });
    await expect(
      router.invoke('reports.delete', FILE_EVENT, { reportId: 'report-1' }),
    ).resolves.toEqual({ deleted: true });
    expect(deleteReport).toHaveBeenCalledWith('report-1');
    await expect(
      router.invoke('reports.open', FILE_EVENT, { reportId: 'report-1' }),
    ).resolves.toEqual({ opened: true });
    expect(openPath).toHaveBeenCalledWith('/tmp/product-intelligence-reports/r.md');
  });

  it('wires the product workspace channels', async () => {
    const products = productsServiceStub();
    const router = trustedRouter({ products: createProductsIpcHandlers({ products }) });

    await expect(
      router.invoke('products.list', FILE_EVENT, { status: 'provisional', limit: 20 }),
    ).resolves.toEqual({ items: [], total: 0 });
    expect(products.list).toHaveBeenCalledWith({ status: 'provisional', limit: 20 });

    await expect(router.invoke('products.listMatches', FILE_EVENT, {})).resolves.toEqual({
      groups: [],
      total: 0,
    });
    expect(products.listMatches).toHaveBeenCalledWith({});

    // The IpcMap schema rejects a merge without a target before the service
    // is consulted.
    await expect(
      router.invoke('products.resolveMatch', FILE_EVENT, { matchId: 'm1', action: 'merge' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(products.resolveMatch).not.toHaveBeenCalled();

    // A missing product surfaces as the service's PRODUCT_NOT_FOUND failure.
    await expect(
      router.invoke('products.get', FILE_EVENT, { id: 'missing' }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'not_found', productId: 'missing' },
    });
  });

  it('wires the keyword channels through the router', async () => {
    const detail = {
      keyword: { id: 'k1', term: 'linen tote', normalizedTerm: 'linen tote', marketId: 'US' },
      snapshots: [],
      products: [],
      observations: [],
      trendPoints: [],
      estimates: [],
    };
    const productKeywords = { productId: 'p1', keywords: [], observed: [] };
    const keywords = {
      list: vi.fn(() => ({ items: [], total: 0 })),
      get: vi.fn((id: string) => (id === 'k1' ? detail : undefined)),
      getProductKeywords: vi.fn(() => productKeywords),
      extractProductKeywords: vi.fn(() => productKeywords),
      importMetrics: vi.fn(() => ({
        inserted: 1,
        updated: 0,
        unchanged: 0,
        skipped: 0,
        warnings: [],
      })),
    };
    const router = trustedRouter({ keywords: createKeywordsIpcHandlers({ keywords }) });

    await expect(
      router.invoke('keywords.list', FILE_EVENT, { query: 'linen', limit: 10 }),
    ).resolves.toEqual({ items: [], total: 0 });
    expect(keywords.list).toHaveBeenCalledWith({ query: 'linen', limit: 10 });

    await expect(router.invoke('keywords.get', FILE_EVENT, { id: 'k1' })).resolves.toEqual(detail);
    await expect(
      router.invoke('keywords.get', FILE_EVENT, { id: 'missing' }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'not_found', keywordId: 'missing' },
    });

    await expect(
      router.invoke('keywords.getProductKeywords', FILE_EVENT, { productId: 'p1' }),
    ).resolves.toEqual(productKeywords);
    expect(keywords.getProductKeywords).toHaveBeenCalledWith('p1');
  });

  it('keeps analysis channels NOT_IMPLEMENTED without services', async () => {
    const router = trustedRouter();
    const channels: Array<[IpcChannel, unknown]> = [
      ['evidence.get', { evidenceId: 'ev-1' }],
      ['products.list', {}],
      ['products.get', { id: 'p1' }],
      ['products.getEvidence', { productId: 'p1' }],
      [
        'products.getDemandAnalysis',
        {
          productId: 'p1',
          marketId: 'US',
          period: { start: '2026-09-01T00:00:00.000Z', end: '2026-12-01T00:00:00.000Z' },
        },
      ],
      ['products.getCompetitionAnalysis', { productId: 'p1', marketId: 'US' }],
      ['products.getCustomerAnalysis', { productId: 'p1', marketId: 'US' }],
      ['tracking.list', {}],
      ['tracking.updateSettings', { productId: 'p1', cadence: 'daily' }],
      ['tracking.refresh', { productId: 'p1' }],
      ['opportunities.list', {}],
      ['opportunities.get', { id: 'opp-1' }],
      ['discovery.getNiches', undefined],
      ['discovery.discoverNiches', {}],
      ['discovery.getLastRun', undefined],
      ['market.getOverview', { marketId: 'US' }],
      ['market.getTrends', { marketId: 'US' }],
      ['market.getCompetition', { marketId: 'US' }],
      ['market.getCustomer', { marketId: 'US' }],
      ['profit.calculate', PROFIT_INPUT],
      ['profit.calculatePayback', PAYBACK_INPUT],
      ['profit.simulate', { base: PROFIT_INPUT }],
      ['profit.saveScenario', { name: 'Base case', input: PROFIT_INPUT }],
      ['profit.listScenarios', {}],
      ['profit.deleteScenario', { id: 'scenario-1' }],
      ['sourcing.listSuppliers', {}],
      ['sourcing.getQuotes', {}],
      ['sourcing.saveSupplier', { name: 'Printful', verificationStatus: 'unverified' }],
      ['sourcing.deleteSupplier', { id: 's1' }],
      [
        'sourcing.saveQuote',
        {
          supplierId: 's1',
          unitPrice: 3.5,
          currency: 'USD',
          minimumOrderQuantity: 100,
        },
      ],
      ['sourcing.deleteQuote', { id: 'q1' }],
      ['platforms.update', { id: 'etsy', displayName: 'Etsy US' }],
      ['research.update', { id: 'task-1', name: 'Renamed' }],
      ['research.delete', { id: 'task-1' }],
      ['reports.delete', { reportId: 'report-1' }],
      ['reports.open', { reportId: 'report-1' }],
      ['ai.deleteProvider', { providerId: 'p1' }],
    ];

    for (const [channel, input] of channels) {
      await expect(router.invoke(channel, FILE_EVENT, input)).rejects.toMatchObject({
        code: 'NOT_IMPLEMENTED',
      });
    }
  });

  it('keeps agent and ai channels NOT_IMPLEMENTED without services', async () => {
    const router = trustedRouter();
    const channels: Array<[IpcChannel, unknown]> = [
      [
        'agent.chat.start',
        {
          sessionId: 's1',
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
          trigger: 'submit-message',
        },
      ],
      ['agent.chat.cancel', { sessionId: 's1', runId: 'r1' }],
      ['agent.chat.reconnect', { sessionId: 's1' }],
      ['agent.listSessions', undefined],
      ['agent.getSession', { sessionId: 's1' }],
      ['agent.updateSession', { sessionId: 's1', goal: 'Renamed goal' }],
      ['agent.deleteSession', { sessionId: 's1' }],
      ['ai.listProviders', undefined],
      ['ai.saveProvider', { name: 'OpenAI', kind: 'openai', model: 'gpt-4o-mini' }],
      ['ai.testProvider', { providerId: 'p1' }],
    ];

    for (const [channel, input] of channels) {
      await expect(router.invoke(channel, FILE_EVENT, input)).rejects.toMatchObject({
        code: 'NOT_IMPLEMENTED',
      });
    }
  });
});

describe('isTrustedIpcSender', () => {
  it('scopes file URLs to the configured renderer root', () => {
    expect(isTrustedIpcSender(FILE_EVENT, { rendererRoot: RENDERER_ROOT })).toBe(true);
    expect(
      isTrustedIpcSender(
        { senderFrame: { url: 'file:///etc/passwd' } },
        {
          rendererRoot: RENDERER_ROOT,
        },
      ),
    ).toBe(false);
    expect(
      isTrustedIpcSender(
        { senderFrame: { url: `file://${RENDERER_ROOT}/../secrets.html` } },
        { rendererRoot: RENDERER_ROOT },
      ),
    ).toBe(false);
    expect(isTrustedIpcSender(FILE_EVENT)).toBe(false);
  });

  it('requires the configured dev origin and exact port', () => {
    const policy = { allowedOrigins: [DEV_ORIGIN] };
    expect(isTrustedIpcSender(DEV_EVENT, policy)).toBe(true);
    expect(isTrustedIpcSender({ senderFrame: { url: 'http://localhost:9999/' } }, policy)).toBe(
      false,
    );
    expect(isTrustedIpcSender(DEV_EVENT)).toBe(false);
    expect(isTrustedIpcSender({ senderFrame: { url: 'http://127.0.0.1:5173/' } }, policy)).toBe(
      false,
    );
  });
});

describe('dashboard empty summary', () => {
  it('is deeply frozen and returns a mutable copy', () => {
    expect(Object.isFrozen(EMPTY_DASHBOARD_SUMMARY)).toBe(true);
    expect(Object.isFrozen(EMPTY_DASHBOARD_SUMMARY.counts)).toBe(true);
    expect(Object.isFrozen(EMPTY_DASHBOARD_SUMMARY.warnings)).toBe(true);

    const first = createEmptyDashboardSummary();
    first.counts.platforms = 99;
    first.recentTasks.push({} as never);
    first.warnings.push('mutated');

    const second = createEmptyDashboardSummary();
    expect(second.counts.platforms).toBe(0);
    expect(second.recentTasks).toEqual([]);
    expect(second.warnings).toEqual(['Dashboard aggregation is not available yet.']);
  });
});

describe('registerIpcHandlers', () => {
  it('registers exactly the known IpcMap channels', () => {
    const ipcMain = fakeIpcMain();
    registerIpcHandlers(ipcMain, {}, { rendererRoot: RENDERER_ROOT });

    expect([...ipcMain.handlers.keys()].sort()).toEqual(
      (Object.keys(IpcMap) as IpcChannel[]).sort(),
    );
    expect(ipcMain.handlers.has('not.a.channel')).toBe(false);
  });

  it('invokes handlers through the registered ipcMain callbacks', async () => {
    const ipcMain = fakeIpcMain();
    registerIpcHandlers(
      ipcMain,
      { app: { getInfo: () => APP_INFO } },
      { rendererRoot: RENDERER_ROOT },
    );

    await expect(ipcMain.invoke('app.getInfo', FILE_EVENT, undefined)).resolves.toEqual(APP_INFO);
    await expect(
      ipcMain.invoke('research.create', FILE_EVENT, {
        goal: 'Find wall art niches',
        platforms: ['etsy'],
      }),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
  });

  it('registers products.list with contract validation through ipcMain', async () => {
    const products = productsServiceStub();
    const ipcMain = fakeIpcMain();
    registerIpcHandlers(
      ipcMain,
      { products: createProductsIpcHandlers({ products }) },
      { rendererRoot: RENDERER_ROOT },
    );

    await expect(ipcMain.invoke('products.list', FILE_EVENT, { limit: 5 })).resolves.toEqual({
      items: [],
      total: 0,
    });
    expect(products.list).toHaveBeenCalledWith({ limit: 5 });

    await expect(ipcMain.invoke('products.list', FILE_EVENT, { limit: 0 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(products.list).toHaveBeenCalledTimes(1);
  });

  it('registers and invokes research.rerunStep through ipcMain', async () => {
    const rerunStep = vi.fn(() => ({
      id: 'step-1',
      taskId: 'task-1',
      name: 'collect_marketplace:etsy',
      status: 'pending' as const,
      retryCount: 1,
    }));
    const research = {
      create: vi.fn(),
      list: vi.fn(() => []),
      get: vi.fn(),
      start: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      cancel: vi.fn(),
      rerunStep,
    } as unknown as ResearchService;

    const ipcMain = fakeIpcMain();
    registerIpcHandlers(
      ipcMain,
      { research: createResearchIpcHandlers({ research }) },
      { rendererRoot: RENDERER_ROOT },
    );

    await expect(
      ipcMain.invoke('research.rerunStep', FILE_EVENT, {
        taskId: 'task-1',
        stepId: 'step-1',
      }),
    ).resolves.toMatchObject({ id: 'step-1', status: 'pending' });
    expect(rerunStep).toHaveBeenCalledWith('task-1', 'step-1');
  });

  it('registers reports.export with validation and structured errors', async () => {
    const reports = createReportsIpcHandlers({
      research: {
        findReport: () => undefined,
        listReportRecords: () => [],
        deleteReport: () => false,
      },
      appPaths: { reports: '/tmp/product-intelligence-reports' },
    });

    const ipcMain = fakeIpcMain();
    registerIpcHandlers(ipcMain, { reports }, { rendererRoot: RENDERER_ROOT });

    await expect(
      ipcMain.invoke('reports.export', FILE_EVENT, { nonsense: true }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await expect(
      ipcMain.invoke('reports.export', FILE_EVENT, { reportId: 'report-1', format: 'markdown' }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'not_found', reportId: 'report-1' },
    });
  });

  it('registers reports.list and delegates filters through the router', async () => {
    const listReportRecords = vi.fn(() => []);
    const reports = createReportsIpcHandlers({
      research: { findReport: () => undefined, listReportRecords, deleteReport: () => false },
      appPaths: { reports: '/tmp/product-intelligence-reports' },
    });

    const ipcMain = fakeIpcMain();
    registerIpcHandlers(ipcMain, { reports }, { rendererRoot: RENDERER_ROOT });

    await expect(ipcMain.invoke('reports.list', FILE_EVENT, { limit: 5 })).resolves.toEqual([]);
    expect(listReportRecords).toHaveBeenCalledWith({ limit: 5, offset: 0 });

    await expect(ipcMain.invoke('reports.list', FILE_EVENT, { limit: 0 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('registers reports.generateForProduct and delegates through the router', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'reports-router-'));
    try {
      const saveReport = vi.fn(
        (input: {
          id: string;
          taskId: string;
          opportunityIds: string[];
          productIds?: string[];
          format: 'markdown' | 'pdf' | 'csv' | 'xlsx';
          filePath: string;
          generatedAt: string;
          evidenceIds: string[];
        }) => ({
          id: input.id,
          taskId: input.taskId,
          opportunityIds: input.opportunityIds,
          productIds: input.productIds ?? [],
          format: input.format,
          filePath: input.filePath,
          generatedAt: input.generatedAt,
          evidenceIds: input.evidenceIds,
        }),
      );
      const buildDocument = vi.fn(async () => ({
        title: 'Linen tote 六问研究报告',
        document: {
          title: 'Linen tote 六问研究报告',
          generatedAt: '2026-12-15T00:00:00.000Z',
          customers: 'customer-pain',
          entryPlan: 'entry-plan',
          evidence: [{ id: 'ev-1', title: 'price' }],
        },
        evidenceIds: ['ev-1'],
      }));
      const reports = createReportsIpcHandlers({
        research: {
          findReport: () => undefined,
          listReportRecords: () => [],
          deleteReport: () => false,
          saveReport,
        },
        productReports: { buildDocument },
        appPaths: { reports: directory },
        now: () => new Date('2026-12-07T00:00:00.000Z'),
        createId: () => 'product-report-1',
      });
      const router = trustedRouter({ reports });

      await expect(
        router.invoke('reports.generateForProduct', FILE_EVENT, {
          productId: 'p1',
          marketId: 'US',
          format: 'markdown',
        }),
      ).resolves.toMatchObject({
        id: 'product-report-1',
        taskId: 'product:p1',
        productIds: ['p1'],
        format: 'markdown',
      });
      expect(buildDocument).toHaveBeenCalledWith({
        productId: 'p1',
        market: expect.objectContaining({ id: 'US', currency: 'USD' }),
      });
      expect(saveReport).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: 'product:p1',
          productIds: ['p1'],
          document: expect.objectContaining({ customers: 'customer-pain' }),
        }),
      );

      await expect(
        router.invoke('reports.generateForProduct', FILE_EVENT, {
          productId: '',
          marketId: 'US',
          format: 'markdown',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('is idempotent and replaces the previous handlers', async () => {
    const ipcMain = fakeIpcMain();
    const first = { app: { getInfo: () => APP_INFO } };
    const second = {
      app: {
        getInfo: () => ({ ...APP_INFO, version: '0.2.0' }),
      },
    };

    registerIpcHandlers(ipcMain, first, { rendererRoot: RENDERER_ROOT });
    expect(() =>
      registerIpcHandlers(ipcMain, second, { rendererRoot: RENDERER_ROOT }),
    ).not.toThrow();

    expect(ipcMain.handlers.size).toBe(Object.keys(IpcMap).length);
    await expect(ipcMain.invoke('app.getInfo', FILE_EVENT, undefined)).resolves.toMatchObject({
      version: '0.2.0',
    });
  });
});

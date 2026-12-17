import { describe, expect, it, vi } from 'vitest';
import type * as ApiTypes from '@openscout/api-schema';
import { serializeIpcError } from '@openscout/contracts';

import { createBindingApi } from '../../src/lib/binding-api';
import { IpcClientError } from '../../src/lib/ipc';

describe('createBindingApi newly migrated services', () => {
  it('maps dashboard.getSummary and supports the generated alias', async () => {
    const summary = {
      available: true,
      counts: {},
      recentTasks: [],
      topOpportunities: [],
      warnings: [],
    };
    const GetSummary = vi.fn().mockResolvedValue(summary);
    const api = createBindingApi({ dashboard: { GetSummary } });

    await expect(api.dashboard.getSummary()).resolves.toEqual(summary);
    expect(GetSummary).toHaveBeenCalledWith();

    const alias = vi.fn().mockResolvedValue(summary);
    const aliased = createBindingApi({ dashboard: { GetDashboardSummary: alias } });
    await expect(aliased.dashboard.getSummary()).resolves.toEqual(summary);
    expect(alias).toHaveBeenCalledWith();
  });

  it('maps dataSources operations and generated aliases', async () => {
    const source = {
      id: 'ds1',
      name: 'Amazon',
      sourceType: 'marketplace',
      enabled: true,
      config: { region: 'US' },
    };
    const dataSources = {
      ListDataSources: vi.fn().mockResolvedValue([source]),
      SaveDataSource: vi.fn().mockResolvedValue(source),
      DeleteDataSource: vi.fn().mockResolvedValue({ deleted: true }),
    };
    const api = createBindingApi({ dataSources });

    await expect(api.dataSources.list()).resolves.toEqual([source]);
    await expect(
      api.dataSources.save({
        name: 'Amazon',
        sourceType: 'marketplace',
        enabled: true,
        config: { region: 'US' },
      }),
    ).resolves.toEqual(source);
    await expect(api.dataSources.delete({ id: 'ds1' })).resolves.toEqual({ deleted: true });

    expect(dataSources.ListDataSources).toHaveBeenCalledWith();
    expect(dataSources.SaveDataSource).toHaveBeenCalledWith({
      name: 'Amazon',
      sourceType: 'marketplace',
      enabled: true,
      config: { region: 'US' },
    });
    expect(dataSources.DeleteDataSource).toHaveBeenCalledWith({ id: 'ds1' });

    const List = vi.fn().mockResolvedValue([]);
    const Save = vi.fn().mockResolvedValue(source);
    const Delete = vi.fn().mockResolvedValue({ deleted: true });
    const aliased = createBindingApi({ dataSources: { List, Save, Delete } });
    await aliased.dataSources.list();
    await aliased.dataSources.save({ name: 'A', sourceType: 'manual' });
    await aliased.dataSources.delete({ id: 'ds1' });
    expect(List).toHaveBeenCalledWith();
    expect(Save).toHaveBeenCalledWith({ name: 'A', sourceType: 'manual' });
    expect(Delete).toHaveBeenCalledWith({ id: 'ds1' });
  });

  it('maps keywords operations', async () => {
    const keywords = {
      ListKeywords: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      GetKeyword: vi.fn().mockResolvedValue({
        keyword: { id: 'k1', term: 'lamp', normalizedTerm: 'lamp' },
        snapshots: [],
        products: [],
        observations: [],
        trendPoints: [],
        estimates: [],
      }),
      GetProductKeywords: vi
        .fn()
        .mockResolvedValue({ productId: 'p1', keywords: [], observed: [] }),
      ExtractProductKeywords: vi
        .fn()
        .mockResolvedValue({ productId: 'p1', keywords: [], observed: [] }),
      ImportMetrics: vi.fn().mockResolvedValue({
        inserted: 1,
        updated: 0,
        unchanged: 0,
        skipped: 0,
        warnings: [],
      }),
    };
    const api = createBindingApi({ keywords });

    await api.keywords.list({ query: 'lamp', limit: 20 });
    await api.keywords.get({ id: 'k1' });
    await api.keywords.getProductKeywords({ productId: 'p1' });
    await api.keywords.extractProductKeywords({ productId: 'p1' });
    await api.keywords.importMetrics({
      format: 'json',
      content: '[]',
      source: { id: 'src', method: 'manual' },
    });

    expect(keywords.ListKeywords).toHaveBeenCalledWith({ query: 'lamp', limit: 20 });
    expect(keywords.GetKeyword).toHaveBeenCalledWith({ id: 'k1' });
    expect(keywords.GetProductKeywords).toHaveBeenCalledWith({ productId: 'p1' });
    expect(keywords.ExtractProductKeywords).toHaveBeenCalledWith({ productId: 'p1' });
    expect(keywords.ImportMetrics).toHaveBeenCalledWith({
      format: 'json',
      content: '[]',
      source: { id: 'src', method: 'manual' },
    });

    const List = vi.fn().mockResolvedValue({ items: [], total: 0 });
    const Get = vi.fn().mockResolvedValue({ keyword: { id: 'k1' } });
    const aliased = createBindingApi({ keywords: { List, Get } });
    await aliased.keywords.list({});
    await aliased.keywords.get({ id: 'k1' });
    expect(List).toHaveBeenCalledWith({});
    expect(Get).toHaveBeenCalledWith({ id: 'k1' });
  });

  it('maps market operations', async () => {
    const market = {
      GetOverview: vi.fn().mockResolvedValue({ available: true }),
      GetTrends: vi.fn().mockResolvedValue([]),
      GetCompetition: vi.fn().mockResolvedValue({ competitorCount: 0 }),
      GetCustomer: vi.fn().mockResolvedValue({ segments: [] }),
    };
    const api = createBindingApi({ market });

    await api.market.getOverview({ marketId: 'us' });
    await api.market.getTrends({ marketId: 'us', keywordIds: ['k1'] });
    await api.market.getCompetition({ marketId: 'us' });
    await api.market.getCustomer({ marketId: 'us', nicheId: 'n1' });

    expect(market.GetOverview).toHaveBeenCalledWith({ marketId: 'us' });
    expect(market.GetTrends).toHaveBeenCalledWith({ marketId: 'us', keywordIds: ['k1'] });
    expect(market.GetCompetition).toHaveBeenCalledWith({ marketId: 'us' });
    expect(market.GetCustomer).toHaveBeenCalledWith({ marketId: 'us', nicheId: 'n1' });
  });

  it('maps opportunities operations', async () => {
    const details = {
      opportunity: { id: 'o1', name: 'Lamp' },
      evidence: [],
      linkedProductIds: [],
    };
    const opportunities = {
      ListOpportunities: vi.fn().mockResolvedValue([]),
      GetOpportunity: vi.fn().mockResolvedValue(details),
      RecomputeScore: vi.fn().mockResolvedValue(details),
    };
    const api = createBindingApi({ opportunities });

    await api.opportunities.list({ status: 'active', limit: 10 });
    await api.opportunities.get({ id: 'o1' });
    await api.opportunities.recomputeScore({ id: 'o1' });

    expect(opportunities.ListOpportunities).toHaveBeenCalledWith({ status: 'active', limit: 10 });
    expect(opportunities.GetOpportunity).toHaveBeenCalledWith({ id: 'o1' });
    expect(opportunities.RecomputeScore).toHaveBeenCalledWith({ id: 'o1' });
  });

  it('maps social operations and defaults listCaptures input', async () => {
    const run = { id: 'run1', platform: 'reddit', mode: 'task', status: 'pending' };
    const social = {
      ListPosts: vi.fn().mockResolvedValue({ items: [], total: 0, warnings: [] }),
      ListComments: vi.fn().mockResolvedValue({ comments: [], truncated: false }),
      ListCaptures: vi.fn().mockResolvedValue({ runs: [], truncated: false }),
      GetCapture: vi.fn().mockResolvedValue({ run, posts: [], comments: [], truncated: false }),
      StartCapture: vi.fn().mockResolvedValue(run),
      StartSession: vi.fn().mockResolvedValue({ requestId: 'req1' }),
      CancelCapture: vi.fn().mockResolvedValue({ ...run, status: 'cancelled' }),
    };
    const api = createBindingApi({ social });

    await api.social.listPosts({ query: 'lamp' });
    await api.social.listComments({ postId: 'post1' });
    await api.social.listCaptures();
    await api.social.getCapture({ runId: 'run1' });
    await api.social.startCapture({
      platform: 'reddit',
      target: { kind: 'search', query: 'lamp' },
      depth: 'posts',
      subject: { type: 'product', id: 'p1' },
    });
    await api.social.startSession({
      platform: 'reddit',
      query: 'lamp',
      subject: { type: 'product', id: 'p1' },
    });
    await api.social.cancelCapture({ runId: 'run1' });

    expect(social.ListPosts).toHaveBeenCalledWith({ query: 'lamp' });
    expect(social.ListComments).toHaveBeenCalledWith({ postId: 'post1' });
    expect(social.ListCaptures).toHaveBeenCalledWith({});
    expect(social.GetCapture).toHaveBeenCalledWith({ runId: 'run1' });
    expect(social.StartCapture).toHaveBeenCalledWith({
      platform: 'reddit',
      target: { kind: 'search', query: 'lamp' },
      depth: 'posts',
      subject: { type: 'product', id: 'p1' },
    });
    expect(social.StartSession).toHaveBeenCalledWith({
      platform: 'reddit',
      query: 'lamp',
      subject: { type: 'product', id: 'p1' },
    });
    expect(social.CancelCapture).toHaveBeenCalledWith({ runId: 'run1' });
  });

  it('maps sourcing operations', async () => {
    const supplier = { id: 's1', name: 'Factory', verificationStatus: 'verified', metadata: {} };
    const quote = {
      id: 'q1',
      supplierId: 's1',
      unitPrice: 2,
      currency: 'USD',
      minimumOrderQuantity: 100,
    };
    const sourcing = {
      ListSuppliers: vi.fn().mockResolvedValue([supplier]),
      SaveSupplier: vi.fn().mockResolvedValue(supplier),
      DeleteSupplier: vi.fn().mockResolvedValue({ deleted: true }),
      GetQuotes: vi.fn().mockResolvedValue([quote]),
      SaveQuote: vi.fn().mockResolvedValue(quote),
      DeleteQuote: vi.fn().mockResolvedValue({ deleted: true }),
    };
    const api = createBindingApi({ sourcing });

    await api.sourcing.listSuppliers({ query: 'factory' });
    await api.sourcing.saveSupplier({
      name: 'Factory',
      verificationStatus: 'verified',
      metadata: {},
    });
    await api.sourcing.deleteSupplier({ id: 's1' });
    await api.sourcing.getQuotes({ supplierId: 's1' });
    await api.sourcing.saveQuote({
      supplierId: 's1',
      unitPrice: 2,
      currency: 'USD',
      minimumOrderQuantity: 100,
    });
    await api.sourcing.deleteQuote({ id: 'q1' });

    expect(sourcing.ListSuppliers).toHaveBeenCalledWith({ query: 'factory' });
    expect(sourcing.SaveSupplier).toHaveBeenCalledWith({
      name: 'Factory',
      verificationStatus: 'verified',
      metadata: {},
    });
    expect(sourcing.DeleteSupplier).toHaveBeenCalledWith({ id: 's1' });
    expect(sourcing.GetQuotes).toHaveBeenCalledWith({ supplierId: 's1' });
    expect(sourcing.SaveQuote).toHaveBeenCalledWith({
      supplierId: 's1',
      unitPrice: 2,
      currency: 'USD',
      minimumOrderQuantity: 100,
    });
    expect(sourcing.DeleteQuote).toHaveBeenCalledWith({ id: 'q1' });
  });

  it('maps tracking operations', async () => {
    const tracked = { productId: 'p1', name: 'Lamp', decision: 'watch' };
    const tracking = {
      ListTrackedProducts: vi.fn().mockResolvedValue({
        items: [tracked],
        total: 1,
        counts: { watch: 1, pursue: 0 },
        warnings: [],
      }),
      Refresh: vi.fn().mockResolvedValue({ status: 'started' }),
      UpdateSettings: vi.fn().mockResolvedValue(tracked),
    };
    const api = createBindingApi({ tracking });

    await api.tracking.list({ stage: 'watch', limit: 10 });
    await api.tracking.refresh({ productId: 'p1' });
    await api.tracking.updateSettings({ productId: 'p1', cadence: 'daily' });

    expect(tracking.ListTrackedProducts).toHaveBeenCalledWith({ stage: 'watch', limit: 10 });
    expect(tracking.Refresh).toHaveBeenCalledWith({ productId: 'p1' });
    expect(tracking.UpdateSettings).toHaveBeenCalledWith({ productId: 'p1', cadence: 'daily' });

    const List = vi
      .fn()
      .mockResolvedValue({ items: [], total: 0, counts: { watch: 0, pursue: 0 }, warnings: [] });
    const UpdateTrackingSettings = vi.fn().mockResolvedValue(tracked);
    const aliased = createBindingApi({ tracking: { List, UpdateTrackingSettings } });
    await aliased.tracking.list({});
    await aliased.tracking.updateSettings({ productId: 'p1', cadence: 'weekly' });
    expect(List).toHaveBeenCalledWith({});
    expect(UpdateTrackingSettings).toHaveBeenCalledWith({ productId: 'p1', cadence: 'weekly' });
  });

  it('maps trends operations', async () => {
    const trends = {
      Import: vi.fn().mockResolvedValue({ status: 'ok', sourceId: 'src' }),
      GetMarketView: vi.fn().mockResolvedValue({ status: 'ok', marketId: 'us', series: [] }),
      GetListingView: vi.fn().mockResolvedValue({ status: 'ok', listings: [], warnings: [] }),
      ListSources: vi.fn().mockResolvedValue([]),
    };
    const api = createBindingApi({ trends });

    await api.trends.import({
      format: 'json',
      content: '{}',
      source: { id: 'src', type: 'user_provided' },
    });
    await api.trends.getMarketView({ marketId: 'us' });
    await api.trends.getListingView({ productId: 'p1' });
    await api.trends.listSources();

    expect(trends.Import).toHaveBeenCalledWith({
      format: 'json',
      content: '{}',
      source: { id: 'src', type: 'user_provided' },
    });
    expect(trends.GetMarketView).toHaveBeenCalledWith({ marketId: 'us' });
    expect(trends.GetListingView).toHaveBeenCalledWith({ productId: 'p1' });
    expect(trends.ListSources).toHaveBeenCalledWith();
  });

  it('maps research operations but leaves removed agent operations unbound', async () => {
    const task = { id: 't1', name: 'Research', status: 'pending' };
    const step = { id: 'st1', taskId: 't1', name: 'collect' };
    const research = {
      Create: vi.fn().mockResolvedValue(task),
      List: vi.fn().mockResolvedValue([task]),
      Get: vi.fn().mockResolvedValue({ ...task, steps: [], events: [] }),
      Start: vi.fn().mockResolvedValue(task),
      Pause: vi.fn().mockResolvedValue(task),
      Resume: vi.fn().mockResolvedValue(task),
      Cancel: vi.fn().mockResolvedValue(task),
      Retry: vi.fn().mockResolvedValue(task),
      RerunStep: vi.fn().mockResolvedValue(step),
      Update: vi.fn().mockResolvedValue(task),
      Delete: vi.fn().mockResolvedValue({ deleted: true }),
      CollectReviews: vi.fn().mockResolvedValue(task),
    };
    const api = createBindingApi({ research });

    await api.research.create({ goal: 'lamps', platforms: ['amazon'] });
    await api.research.list({ status: 'pending' });
    await api.research.get({ id: 't1' });
    await api.research.start({ id: 't1' });
    await api.research.pause({ id: 't1' });
    await api.research.resume({ id: 't1' });
    await api.research.cancel({ id: 't1' });
    await api.research.retry({ id: 't1', mode: 'rerun' });
    await api.research.rerunStep({ taskId: 't1', stepId: 'st1' });
    await api.research.update({ id: 't1', name: 'Renamed' });
    await api.research.delete({ id: 't1' });
    await api.research.collectReviews({ productId: 'p1', listingId: 'l1' });

    expect(research.Create).toHaveBeenCalledWith({ goal: 'lamps', platforms: ['amazon'] });
    expect(research.List).toHaveBeenCalledWith({ status: 'pending' });
    expect(research.Get).toHaveBeenCalledWith({ id: 't1' });
    expect(research.Start).toHaveBeenCalledWith({ id: 't1' });
    expect(research.Pause).toHaveBeenCalledWith({ id: 't1' });
    expect(research.Resume).toHaveBeenCalledWith({ id: 't1' });
    expect(research.Cancel).toHaveBeenCalledWith({ id: 't1' });
    expect(research.Retry).toHaveBeenCalledWith({ id: 't1', mode: 'rerun' });
    expect(research.RerunStep).toHaveBeenCalledWith({ taskId: 't1', stepId: 'st1' });
    expect(research.Update).toHaveBeenCalledWith({ id: 't1', name: 'Renamed' });
    expect(research.Delete).toHaveBeenCalledWith({ id: 't1' });
    expect(research.CollectReviews).toHaveBeenCalledWith({ productId: 'p1', listingId: 'l1' });
    expect('plan' in api.research).toBe(false);
    expect('getSummary' in api.research).toBe(false);
    expect('updateObjective' in api.research).toBe(false);
  });

  it('maps settings operations', async () => {
    const settingsValue = {
      theme: 'dark',
      locale: 'en',
      defaultCurrency: 'USD',
      dataRetentionDays: 30,
    };
    const settings = {
      GetSettings: vi.fn().mockResolvedValue(settingsValue),
      UpdateSettings: vi.fn().mockResolvedValue(settingsValue),
      GetToolset: vi.fn().mockResolvedValue({ toolset: 'core' }),
      UpdateToolset: vi.fn().mockResolvedValue({ toolset: 'full' }),
      GetWindow: vi.fn().mockResolvedValue({ closeToTray: true }),
      UpdateWindow: vi.fn().mockResolvedValue({ closeToTray: false }),
    };
    const api = createBindingApi({ settings });

    await expect(api.settings.get()).resolves.toEqual(settingsValue);
    await api.settings.update({ theme: 'dark' });
    await expect(api.settings.getToolset()).resolves.toEqual({ toolset: 'core' });
    await api.settings.updateToolset({ toolset: 'full' });
    await expect(api.settings.getWindow()).resolves.toEqual({ closeToTray: true });
    await api.settings.updateWindow({ closeToTray: false });

    expect(settings.GetSettings).toHaveBeenCalledWith();
    expect(settings.UpdateSettings).toHaveBeenCalledWith({ theme: 'dark' });
    expect(settings.GetToolset).toHaveBeenCalledWith();
    expect(settings.UpdateToolset).toHaveBeenCalledWith({ toolset: 'full' });
    expect(settings.GetWindow).toHaveBeenCalledWith();
    expect(settings.UpdateWindow).toHaveBeenCalledWith({ closeToTray: false });

    const Get = vi.fn().mockResolvedValue(settingsValue);
    const Update = vi.fn().mockResolvedValue(settingsValue);
    const aliased = createBindingApi({ settings: { Get, Update } });
    await aliased.settings.get();
    await aliased.settings.update({ locale: 'zh' });
    expect(Get).toHaveBeenCalledWith();
    expect(Update).toHaveBeenCalledWith({ locale: 'zh' });
  });

  it('normalizes nested generated output models and omits null optional fields', async () => {
    class KeywordDetailBinding {
      keyword = { id: 'k1', term: 'lamp', normalizedTerm: 'lamp', marketId: null };
      snapshots = [];
      products = [];
      observations = [];
      trendPoints = [];
      estimates = [];
    }
    const api = createBindingApi({
      keywords: {
        GetKeyword: vi.fn().mockResolvedValue(new KeywordDetailBinding()),
      },
    });

    const detail = await api.keywords.get({ id: 'k1' });
    expect(detail).toEqual({
      keyword: { id: 'k1', term: 'lamp', normalizedTerm: 'lamp' },
      snapshots: [],
      products: [],
      observations: [],
      trendPoints: [],
      estimates: [],
    });
    expect(Object.getPrototypeOf(detail)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(detail.keyword, 'marketId')).toBe(false);
  });

  it('wraps rejected new service bindings as IpcClientError with structured Go fields', async () => {
    const payload = {
      code: 'NOT_FOUND',
      message: 'keyword missing',
      retryable: false,
      context: { id: 'k1' },
    };
    const api = createBindingApi({
      keywords: {
        GetKeyword: vi.fn().mockRejectedValue(new Error(serializeIpcError(payload))),
      },
      settings: {
        GetSettings: vi.fn().mockRejectedValue(new Error('boom')),
      },
    });

    const structured = await api.keywords.get({ id: 'k1' }).catch((caught: unknown) => caught);
    expect(structured).toBeInstanceOf(IpcClientError);
    expect(structured).toMatchObject(payload);

    const opaque = await api.settings.get().catch((caught: unknown) => caught);
    expect(opaque).toBeInstanceOf(IpcClientError);
    expect(opaque).toMatchObject({ code: 'INTERNAL_ERROR', message: 'boom', retryable: false });
  });
});

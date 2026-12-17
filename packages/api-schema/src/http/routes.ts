import type * as ApiTypes from './operations.ts';

export interface RestRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  query?: Record<string, unknown>;
  body?: unknown;
}

const enc = encodeURIComponent;

function omit(input: object, ...keys: string[]): Record<string, unknown> {
  const record: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  for (const key of keys) delete record[key];
  return record;
}

function defined(values: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

function csv(ids: readonly string[] | undefined): string | undefined {
  return ids === undefined ? undefined : ids.join(',');
}

export const restResolvers = {
  'update.getStatus': () => ({ method: 'GET', path: '/api/update/status' }),
  'update.check': () => ({ method: 'POST', path: '/api/update/check' }),
  'update.install': () => ({ method: 'POST', path: '/api/update/install' }),
  'update.openReleasePage': () => ({ method: 'POST', path: '/api/update/open-release-page' }),
  'extension.openStorePage': () => ({ method: 'POST', path: '/api/extension/store-page' }),
  'app.getInfo': () => ({ method: 'GET', path: '/api/app/info' }),
  'settings.get': () => ({ method: 'GET', path: '/api/settings' }),
  'settings.update': (input: ApiTypes.SettingsUpdateInput) => ({
    method: 'PATCH',
    path: '/api/settings',
    body: input,
  }),
  'settings.getToolset': () => ({ method: 'GET', path: '/api/settings/toolset' }),
  'settings.updateToolset': (input: ApiTypes.SettingsUpdateToolsetInput) => ({
    method: 'PUT',
    path: '/api/settings/toolset',
    body: input,
  }),
  'settings.getWindow': () => ({ method: 'GET', path: '/api/settings/window' }),
  'settings.updateWindow': (input: ApiTypes.SettingsUpdateWindowInput) => ({
    method: 'PATCH',
    path: '/api/settings/window',
    body: input,
  }),
  'autostart.get': () => ({ method: 'GET', path: '/api/autostart' }),
  'autostart.set': (input: ApiTypes.AutostartSetInput) => ({
    method: 'PUT',
    path: '/api/autostart',
    body: input,
  }),
  'extension.getStatus': () => ({ method: 'GET', path: '/api/extension/status' }),
  'extension.revokePairing': () => ({ method: 'DELETE', path: '/api/extension/pairing' }),
  'extension.respondPairing': (input: ApiTypes.ExtensionRespondPairingInput) => ({
    method: 'POST',
    path: '/api/extension/pairing/respond',
    body: input,
  }),
  'database.getInfo': () => ({ method: 'GET', path: '/api/database' }),
  'database.backup': (input: ApiTypes.DatabaseBackupInput) => ({
    method: 'POST',
    path: '/api/database/backups',
    body: input,
  }),
  'platforms.list': () => ({ method: 'GET', path: '/api/platforms' }),
  'platforms.setEnabled': (input: ApiTypes.PlatformsSetEnabledInput) => ({
    method: 'PATCH',
    path: `/api/platforms/${enc(input.id)}`,
    body: { enabled: input.enabled },
  }),
  'platforms.update': (input: ApiTypes.PlatformsUpdateInput) => ({
    method: 'PATCH',
    path: `/api/platforms/${enc(input.id)}`,
    body: { displayName: input.displayName },
  }),
  'dataSources.list': () => ({ method: 'GET', path: '/api/data-sources' }),
  'dataSources.save': (input: ApiTypes.DataSourcesSaveInput) =>
    input.id === undefined
      ? { method: 'POST', path: '/api/data-sources', body: omit(input, 'id') }
      : { method: 'PUT', path: `/api/data-sources/${enc(input.id)}`, body: omit(input, 'id') },
  'dataSources.delete': (input: ApiTypes.DataSourcesDeleteInput) => ({
    method: 'DELETE',
    path: `/api/data-sources/${enc(input.id)}`,
  }),
  'dashboard.getSummary': () => ({ method: 'GET', path: '/api/dashboard' }),
  'listings.list': (input: ApiTypes.ListingsListInput) => ({
    method: 'GET',
    path: '/api/listings',
    query: input,
  }),
  'products.list': (input: ApiTypes.ProductsListInput) => ({
    method: 'GET',
    path: '/api/products',
    query: input,
  }),
  'products.get': (input: ApiTypes.ProductsGetInput) => ({
    method: 'GET',
    path: `/api/products/${enc(input.id)}`,
  }),
  'products.update': (input: ApiTypes.ProductsUpdateInput) => ({
    method: 'PATCH',
    path: `/api/products/${enc(input.id)}`,
    body: omit(input, 'id'),
  }),
  'products.merge': (input: ApiTypes.ProductsMergeInput) => ({
    method: 'POST',
    path: `/api/products/${enc(input.targetId)}/merge`,
    body: { sourceIds: input.sourceIds },
  }),
  'products.split': (input: ApiTypes.ProductsSplitInput) => ({
    method: 'POST',
    path: `/api/products/${enc(input.productId)}/split`,
    body: { listingId: input.listingId },
  }),
  'products.archive': (input: ApiTypes.ProductsArchiveInput) => ({
    method: 'POST',
    path: `/api/products/${enc(input.id)}/archive`,
  }),
  'products.delete': (input: ApiTypes.ProductsDeleteInput) => ({
    method: 'DELETE',
    path: `/api/products/${enc(input.id)}`,
  }),
  'products.listMatches': (input: ApiTypes.ProductsListMatchesInput) => ({
    method: 'GET',
    path: '/api/products/matches',
    query: input,
  }),
  'products.resolveMatch': (input: ApiTypes.ProductsResolveMatchInput) => ({
    method: 'POST',
    path: `/api/products/matches/${enc(input.matchId)}/resolve`,
    body: omit(input, 'matchId'),
  }),
  'products.promoteOpportunity': (input: ApiTypes.ProductsPromoteOpportunityInput) => ({
    method: 'POST',
    path: `/api/opportunities/${enc(input.opportunityId)}/promote`,
  }),
  'products.updateKeywords': (input: ApiTypes.ProductsUpdateKeywordsInput) => ({
    method: 'PUT',
    path: `/api/products/${enc(input.productId)}/keywords`,
    body: omit(input, 'productId'),
  }),
  'products.updateCompetitors': (input: ApiTypes.ProductsUpdateCompetitorsInput) => ({
    method: 'PUT',
    path: `/api/products/${enc(input.productId)}/competitors`,
    body: omit(input, 'productId'),
  }),
  'products.updateOpportunities': (input: ApiTypes.ProductsUpdateOpportunitiesInput) => ({
    method: 'PUT',
    path: `/api/products/${enc(input.productId)}/opportunities`,
    body: omit(input, 'productId'),
  }),
  'products.suggestKeywords': (input: ApiTypes.ProductsSuggestKeywordsInput) => ({
    method: 'GET',
    path: `/api/products/${enc(input.productId)}/keyword-suggestions`,
  }),
  'products.suggestCompetitors': (input: ApiTypes.ProductsSuggestCompetitorsInput) => ({
    method: 'GET',
    path: `/api/products/${enc(input.productId)}/competitor-suggestions`,
    query: { marketId: input.marketId },
  }),
  'products.getEvidence': (input: ApiTypes.ProductsGetEvidenceInput) => ({
    method: 'GET',
    path: `/api/products/${enc(input.productId)}/evidence`,
    query: defined({ limit: input.limit }),
  }),
  'products.getDemandAnalysis': (input: ApiTypes.ProductsGetDemandAnalysisInput) => ({
    method: 'GET',
    path: `/api/products/${enc(input.productId)}/analysis/demand`,
    query: {
      marketId: input.marketId,
      periodStart: input.period.start,
      periodEnd: input.period.end,
    },
  }),
  'products.getCompetitionAnalysis': (input: ApiTypes.ProductsGetCompetitionAnalysisInput) => ({
    method: 'GET',
    path: `/api/products/${enc(input.productId)}/analysis/competition`,
    query: { marketId: input.marketId },
  }),
  'products.getCustomerAnalysis': (input: ApiTypes.ProductsGetCustomerAnalysisInput) => ({
    method: 'GET',
    path: `/api/products/${enc(input.productId)}/analysis/customer`,
    query: { marketId: input.marketId },
  }),
  'products.getEntryStrategy': (input: ApiTypes.ProductsGetEntryStrategyInput) => ({
    method: 'GET',
    path: `/api/products/${enc(input.productId)}/entry-strategy`,
    query: { marketId: input.marketId },
  }),
  'products.getReviewSummary': (input: ApiTypes.ProductsGetReviewSummaryInput) => ({
    method: 'GET',
    path: `/api/products/${enc(input.productId)}/review-summary`,
    query: defined({ listingId: input.listingId }),
  }),
  'products.getReviews': (input: ApiTypes.ProductsGetReviewsInput) => ({
    method: 'GET',
    path: `/api/products/${enc(input.productId)}/reviews`,
    query: defined({ limit: input.limit, offset: input.offset }),
  }),
  'products.listKeywordFacets': () => ({ method: 'GET', path: '/api/products/keyword-facets' }),
  'products.backfillKeywords': (input: ApiTypes.ProductsBackfillKeywordsInput) => ({
    method: 'POST',
    path: '/api/products/keywords/backfill',
    body: input ?? {},
  }),
  'keywords.list': (input: ApiTypes.KeywordsListInput) => ({
    method: 'GET',
    path: '/api/keywords',
    query: input,
  }),
  'keywords.get': (input: ApiTypes.KeywordsGetInput) => ({
    method: 'GET',
    path: `/api/keywords/${enc(input.id)}`,
  }),
  'keywords.getProductKeywords': (input: ApiTypes.KeywordsGetProductKeywordsInput) => ({
    method: 'GET',
    path: `/api/products/${enc(input.productId)}/keywords`,
  }),
  'keywords.extractProductKeywords': (input: ApiTypes.KeywordsExtractProductKeywordsInput) => ({
    method: 'POST',
    path: `/api/products/${enc(input.productId)}/keywords/extract`,
  }),
  'keywords.importMetrics': (input: ApiTypes.KeywordsImportMetricsInput) => ({
    method: 'POST',
    path: '/api/keywords/import-metrics',
    body: input,
  }),
  'social.listPosts': (input: ApiTypes.SocialListPostsInput) => ({
    method: 'GET',
    path: '/api/social/posts',
    query: input,
  }),
  'social.startCapture': (input: ApiTypes.SocialStartCaptureInput) => ({
    method: 'POST',
    path: '/api/social/captures',
    body: input,
  }),
  'social.startSession': (input: ApiTypes.SocialStartSessionInput) => ({
    method: 'POST',
    path: '/api/social/capture-sessions',
    body: input,
  }),
  'social.cancelCapture': (input: ApiTypes.SocialCancelCaptureInput) => ({
    method: 'POST',
    path: `/api/social/captures/${enc(input.runId)}/cancel`,
  }),
  'social.getCapture': (input: ApiTypes.SocialGetCaptureInput) => ({
    method: 'GET',
    path: `/api/social/captures/${enc(input.runId)}`,
    query: defined({ postLimit: input.postLimit, commentLimit: input.commentLimit }),
  }),
  'social.listCaptures': (input: ApiTypes.SocialListCapturesInput) => ({
    method: 'GET',
    path: '/api/social/captures',
    query: defined({ limit: input.limit, status: input.status }),
  }),
  'social.listComments': (input: ApiTypes.SocialListCommentsInput) => ({
    method: 'GET',
    path: `/api/social/posts/${enc(input.postId)}/comments`,
    query: defined({ limit: input.limit }),
  }),
  'evidence.get': (input: ApiTypes.EvidenceGetInput) => ({
    method: 'GET',
    path: `/api/evidence/${enc(input.evidenceId)}`,
  }),
  'research.create': (input: ApiTypes.ResearchCreateInput) => ({
    method: 'POST',
    path: '/api/research',
    body: input,
  }),
  'research.collectReviews': (input: ApiTypes.ResearchCollectReviewsInput) => ({
    method: 'POST',
    path: '/api/research/collect-reviews',
    body: input,
  }),
  'research.list': (input: ApiTypes.ResearchListInput) => ({
    method: 'GET',
    path: '/api/research',
    query: input,
  }),
  'research.get': (input: ApiTypes.ResearchGetInput) => ({
    method: 'GET',
    path: `/api/research/${enc(input.id)}`,
  }),
  'research.getSummary': (input: ApiTypes.ResearchGetSummaryInput) => ({
    method: 'GET',
    path: `/api/research/sessions/${enc(input.sessionId)}/summary`,
  }),
  'research.start': (input: ApiTypes.ResearchStartInput) => ({
    method: 'POST',
    path: `/api/research/${enc(input.id)}/start`,
  }),
  'research.pause': (input: ApiTypes.ResearchPauseInput) => ({
    method: 'POST',
    path: `/api/research/${enc(input.id)}/pause`,
  }),
  'research.resume': (input: ApiTypes.ResearchResumeInput) => ({
    method: 'POST',
    path: `/api/research/${enc(input.id)}/resume`,
  }),
  'research.cancel': (input: ApiTypes.ResearchCancelInput) => ({
    method: 'POST',
    path: `/api/research/${enc(input.id)}/cancel`,
  }),
  'research.retry': (input: ApiTypes.ResearchRetryInput) => ({
    method: 'POST',
    path: `/api/research/${enc(input.id)}/retry`,
    body: omit(input, 'id'),
  }),
  'research.rerunStep': (input: ApiTypes.ResearchRerunStepInput) => ({
    method: 'POST',
    path: `/api/research/${enc(input.taskId)}/steps/${enc(input.stepId)}/rerun`,
  }),
  'research.plan': (input: ApiTypes.ResearchPlanInput) => ({
    method: 'POST',
    path: '/api/research/plan',
    body: input,
  }),
  'research.update': (input: ApiTypes.ResearchUpdateInput) => ({
    method: 'PATCH',
    path: `/api/research/${enc(input.id)}`,
    body: omit(input, 'id'),
  }),
  'research.updateObjective': (input: ApiTypes.ResearchUpdateObjectiveInput) => ({
    method: 'PATCH',
    path: `/api/research/sessions/${enc(input.sessionId)}/objective`,
    body: { objective: input.objective },
  }),
  'research.delete': (input: ApiTypes.ResearchDeleteInput) => ({
    method: 'DELETE',
    path: `/api/research/${enc(input.id)}`,
  }),
  'opportunities.list': (input: ApiTypes.OpportunitiesListInput) => ({
    method: 'GET',
    path: '/api/opportunities',
    query: input,
  }),
  'opportunities.get': (input: ApiTypes.OpportunitiesGetInput) => ({
    method: 'GET',
    path: `/api/opportunities/${enc(input.id)}`,
  }),
  'opportunities.recomputeScore': (input: ApiTypes.OpportunitiesRecomputeScoreInput) => ({
    method: 'POST',
    path: `/api/opportunities/${enc(input.id)}/recompute-score`,
  }),
  'discovery.getNiches': () => ({ method: 'GET', path: '/api/discovery/niches' }),
  'discovery.discoverNiches': (input: ApiTypes.DiscoveryDiscoverNichesInput) => ({
    method: 'POST',
    path: '/api/discovery/niches',
    body: input,
  }),
  'discovery.getLastRun': () => ({ method: 'GET', path: '/api/discovery/runs/last' }),
  'market.getOverview': (input: ApiTypes.MarketGetOverviewInput) => ({
    method: 'GET',
    path: `/api/markets/${enc(input.marketId)}/overview`,
  }),
  'market.getTrends': (input: ApiTypes.MarketGetTrendsInput) => ({
    method: 'GET',
    path: `/api/markets/${enc(input.marketId)}/trends`,
    query: defined({ keywordIds: csv(input.keywordIds), limit: input.limit }),
  }),
  'trends.import': (input: ApiTypes.TrendsImportInput) => ({
    method: 'POST',
    path: '/api/trends/import',
    body: input,
  }),
  'trends.getMarketView': (input: ApiTypes.TrendsGetMarketViewInput) => ({
    method: 'GET',
    path: '/api/trends/market',
    query: defined({
      marketId: input.marketId,
      keywordIds: csv(input.keywordIds),
      from: input.from,
      to: input.to,
      limit: input.limit,
    }),
  }),
  'trends.getListingView': (input: ApiTypes.TrendsGetListingViewInput) => ({
    method: 'GET',
    path: '/api/trends/listing',
    query: defined({
      listingId: input.listingId,
      productId: input.productId,
      from: input.from,
      to: input.to,
    }),
  }),
  'trends.listSources': () => ({ method: 'GET', path: '/api/trends/sources' }),
  'market.getCompetition': (input: ApiTypes.MarketGetCompetitionInput) => ({
    method: 'GET',
    path: `/api/markets/${enc(input.marketId)}/competition`,
    query: defined({ nicheId: input.nicheId }),
  }),
  'market.getCustomer': (input: ApiTypes.MarketGetCustomerInput) => ({
    method: 'GET',
    path: `/api/markets/${enc(input.marketId)}/customer`,
    query: defined({ nicheId: input.nicheId }),
  }),
  'profit.calculate': (input: ApiTypes.ProfitCalculateInput) => ({
    method: 'POST',
    path: '/api/profit/calculate',
    body: input,
  }),
  'profit.calculatePayback': (input: ApiTypes.ProfitCalculatePaybackInput) => ({
    method: 'POST',
    path: '/api/profit/payback',
    body: input,
  }),
  'profit.simulate': (input: ApiTypes.ProfitSimulateInput) => ({
    method: 'POST',
    path: '/api/profit/simulate',
    body: input,
  }),
  'profit.saveScenario': (input: ApiTypes.ProfitSaveScenarioInput) => ({
    method: 'POST',
    path: '/api/profit/scenarios',
    body: input,
  }),
  'profit.listScenarios': (input: ApiTypes.ProfitListScenariosInput) => ({
    method: 'GET',
    path: '/api/profit/scenarios',
    query: defined({ productId: input.productId, limit: input.limit, offset: input.offset }),
  }),
  'profit.deleteScenario': (input: ApiTypes.ProfitDeleteScenarioInput) => ({
    method: 'DELETE',
    path: `/api/profit/scenarios/${enc(input.id)}`,
  }),
  'tracking.list': (input: ApiTypes.TrackingListInput) => ({
    method: 'GET',
    path: '/api/tracking',
    query: input,
  }),
  'tracking.updateSettings': (input: ApiTypes.TrackingUpdateSettingsInput) => ({
    method: 'PATCH',
    path: `/api/tracking/${enc(input.productId)}`,
    body: { cadence: input.cadence },
  }),
  'tracking.refresh': (input: ApiTypes.TrackingRefreshInput) => ({
    method: 'POST',
    path: `/api/tracking/${enc(input.productId)}/refresh`,
  }),
  'sellers.get': (input: ApiTypes.SellersGetInput) => ({
    method: 'GET',
    path: `/api/sellers/${enc(input.sellerId)}`,
  }),
  'sourcing.listSuppliers': (input: ApiTypes.SourcingListSuppliersInput) => ({
    method: 'GET',
    path: '/api/sourcing/suppliers',
    query: input,
  }),
  'sourcing.getQuotes': (input: ApiTypes.SourcingGetQuotesInput) => ({
    method: 'GET',
    path: '/api/sourcing/quotes',
    query: defined({ supplierId: input.supplierId, productId: input.productId }),
  }),
  'sourcing.saveSupplier': (input: ApiTypes.SourcingSaveSupplierInput) =>
    input.id === undefined
      ? { method: 'POST', path: '/api/sourcing/suppliers', body: omit(input, 'id') }
      : {
          method: 'PUT',
          path: `/api/sourcing/suppliers/${enc(input.id)}`,
          body: omit(input, 'id'),
        },
  'sourcing.deleteSupplier': (input: ApiTypes.SourcingDeleteSupplierInput) => ({
    method: 'DELETE',
    path: `/api/sourcing/suppliers/${enc(input.id)}`,
  }),
  'sourcing.saveQuote': (input: ApiTypes.SourcingSaveQuoteInput) =>
    input.id === undefined
      ? { method: 'POST', path: '/api/sourcing/quotes', body: omit(input, 'id') }
      : { method: 'PUT', path: `/api/sourcing/quotes/${enc(input.id)}`, body: omit(input, 'id') },
  'sourcing.deleteQuote': (input: ApiTypes.SourcingDeleteQuoteInput) => ({
    method: 'DELETE',
    path: `/api/sourcing/quotes/${enc(input.id)}`,
  }),
  'reports.list': (input: ApiTypes.ReportsListInput) => ({
    method: 'GET',
    path: '/api/reports',
    query: input,
  }),
  'reports.export': (input: ApiTypes.ReportsExportInput) => ({
    method: 'POST',
    path: '/api/reports/export',
    body: input,
  }),
  'reports.generateForProduct': (input: ApiTypes.ReportsGenerateForProductInput) => ({
    method: 'POST',
    path: '/api/reports/generate',
    body: input,
  }),
  'reports.delete': (input: ApiTypes.ReportsDeleteInput) => ({
    method: 'DELETE',
    path: `/api/reports/${enc(input.reportId)}`,
  }),
  'reports.open': (input: ApiTypes.ReportsOpenInput) => ({
    method: 'POST',
    path: `/api/reports/${enc(input.reportId)}/open`,
  }),
  'ai.listProviders': () => ({ method: 'GET', path: '/api/ai/providers' }),
  'ai.saveProvider': (input: ApiTypes.AiSaveProviderInput) =>
    input.id === undefined
      ? { method: 'POST', path: '/api/ai/providers', body: omit(input, 'id') }
      : { method: 'PUT', path: `/api/ai/providers/${enc(input.id)}`, body: omit(input, 'id') },
  'ai.deleteProvider': (input: ApiTypes.AiDeleteProviderInput) => ({
    method: 'DELETE',
    path: `/api/ai/providers/${enc(input.providerId)}`,
  }),
  'ai.testProvider': (input: ApiTypes.AiTestProviderInput) => ({
    method: 'POST',
    path: `/api/ai/providers/${enc(input.providerId)}/test`,
  }),
  'ai.chat': (input: ApiTypes.AiChatInput) => ({
    method: 'POST',
    path: '/api/ai/chat',
    body: input,
  }),
  'skills.list': () => ({ method: 'GET', path: '/api/skills' }),
  'skills.refresh': () => ({ method: 'POST', path: '/api/skills/refresh' }),
  'skills.get': (input: ApiTypes.SkillsGetInput) => ({
    method: 'GET',
    path: `/api/skills/${enc(input.id)}`,
  }),
  'skills.setEnabled': (input: ApiTypes.SkillsSetEnabledInput) => ({
    method: 'PATCH',
    path: `/api/skills/${enc(input.id)}`,
    body: { enabled: input.enabled },
  }),
  'skills.getSettings': () => ({ method: 'GET', path: '/api/skills/settings' }),
  'skills.setScanGlobal': (input: ApiTypes.SkillsSetScanGlobalInput) => ({
    method: 'PUT',
    path: '/api/skills/settings/scan-global',
    body: { enabled: input.enabled },
  }),
  'skills.setRoots': (input: ApiTypes.SkillsSetRootsInput) => ({
    method: 'PUT',
    path: '/api/skills/settings/roots',
    body: { roots: input.roots },
  }),
  'mcp.listServers': () => ({ method: 'GET', path: '/api/mcp/servers' }),
  'mcp.saveServer': (input: ApiTypes.McpSaveServerInput) =>
    input.id === undefined
      ? { method: 'POST', path: '/api/mcp/servers', body: omit(input, 'id') }
      : { method: 'PUT', path: `/api/mcp/servers/${enc(input.id)}`, body: omit(input, 'id') },
  'mcp.deleteServer': (input: ApiTypes.McpDeleteServerInput) => ({
    method: 'DELETE',
    path: `/api/mcp/servers/${enc(input.id)}`,
  }),
  'mcp.importServers': (input: ApiTypes.McpImportServersInput) => ({
    method: 'POST',
    path: '/api/mcp/servers/import',
    body: { document: input.document },
  }),
  'mcp.exportServers': () => ({ method: 'GET', path: '/api/mcp/servers/export' }),
  'mcp.testServer': (input: ApiTypes.McpTestServerInput) => ({
    method: 'POST',
    path: `/api/mcp/servers/${enc(input.id)}/test`,
  }),
  'mcp.listTools': () => ({ method: 'GET', path: '/api/mcp/tools' }),
  'mcp.setToolExposed': (input: ApiTypes.McpSetToolExposedInput) => ({
    method: 'PATCH',
    path: `/api/mcp/servers/${enc(input.serverId)}/tools/${enc(input.toolName)}`,
    body: { exposed: input.exposed },
  }),
  'agent.chat.start': (input: ApiTypes.AgentChatStartInput) => ({
    method: 'POST',
    path: `/api/agent/sessions/${enc(input.sessionId)}/messages`,
    body: omit(input, 'sessionId'),
  }),
  'agent.chat.cancel': (input: ApiTypes.AgentChatCancelInput) => ({
    method: 'POST',
    path: `/api/agent/sessions/${enc(input.sessionId)}/runs/${enc(input.runId)}/cancel`,
  }),
  'agent.chat.reconnect': (input: ApiTypes.AgentChatReconnectInput) => ({
    method: 'GET',
    path: `/api/agent/sessions/${enc(input.sessionId)}/active-run`,
  }),
  'agent.listSessions': () => ({ method: 'GET', path: '/api/agent/sessions' }),
  'agent.getSession': (input: ApiTypes.AgentGetSessionInput) => ({
    method: 'GET',
    path: `/api/agent/sessions/${enc(input.sessionId)}`,
  }),
  'agent.updateSession': (input: ApiTypes.AgentUpdateSessionInput) => ({
    method: 'PATCH',
    path: `/api/agent/sessions/${enc(input.sessionId)}`,
    body: { goal: input.goal },
  }),
  'agent.deleteSession': (input: ApiTypes.AgentDeleteSessionInput) => ({
    method: 'DELETE',
    path: `/api/agent/sessions/${enc(input.sessionId)}`,
  }),
};

export type ApiOperationName = keyof typeof restResolvers;

export function resolveRestRequest(channel: string, input: unknown): RestRequest {
  const resolver = (restResolvers as Record<string, (value?: unknown) => RestRequest>)[channel];
  if (resolver === undefined) {
    throw new Error(`Unknown API operation: ${channel}`);
  }
  return resolver(input);
}

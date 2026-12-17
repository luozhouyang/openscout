import type * as ApiTypes from '@openscout/api-schema';

export type ApiRequest = <TOutput>(channel: string, input: unknown) => Promise<TOutput>;

export interface ApiOperations {
  agent: {
    chat: {
      cancel: (input: ApiTypes.AgentChatCancelInput) => Promise<ApiTypes.AgentChatCancelOutput>;
      reconnect: (
        input: ApiTypes.AgentChatReconnectInput,
      ) => Promise<ApiTypes.AgentChatReconnectOutput>;
      start: (input: ApiTypes.AgentChatStartInput) => Promise<ApiTypes.AgentChatStartOutput>;
    };
    deleteSession: (
      input: ApiTypes.AgentDeleteSessionInput,
    ) => Promise<ApiTypes.AgentDeleteSessionOutput>;
    getSession: (input: ApiTypes.AgentGetSessionInput) => Promise<ApiTypes.AgentGetSessionOutput>;
    listSessions: (
      input?: ApiTypes.AgentListSessionsInput,
    ) => Promise<ApiTypes.AgentListSessionsOutput>;
    updateSession: (
      input: ApiTypes.AgentUpdateSessionInput,
    ) => Promise<ApiTypes.AgentUpdateSessionOutput>;
  };
  ai: {
    chat: (input: ApiTypes.AiChatInput) => Promise<ApiTypes.AiChatOutput>;
    deleteProvider: (
      input: ApiTypes.AiDeleteProviderInput,
    ) => Promise<ApiTypes.AiDeleteProviderOutput>;
    listProviders: (
      input?: ApiTypes.AiListProvidersInput,
    ) => Promise<ApiTypes.AiListProvidersOutput>;
    saveProvider: (input: ApiTypes.AiSaveProviderInput) => Promise<ApiTypes.AiSaveProviderOutput>;
    testProvider: (input: ApiTypes.AiTestProviderInput) => Promise<ApiTypes.AiTestProviderOutput>;
  };
  app: {
    getInfo: (input?: ApiTypes.AppGetInfoInput) => Promise<ApiTypes.AppGetInfoOutput>;
  };
  autostart: {
    get: (input?: ApiTypes.AutostartGetInput) => Promise<ApiTypes.AutostartGetOutput>;
    set: (input: ApiTypes.AutostartSetInput) => Promise<ApiTypes.AutostartSetOutput>;
  };
  dashboard: {
    getSummary: (
      input?: ApiTypes.DashboardGetSummaryInput,
    ) => Promise<ApiTypes.DashboardGetSummaryOutput>;
  };
  dataSources: {
    delete: (input: ApiTypes.DataSourcesDeleteInput) => Promise<ApiTypes.DataSourcesDeleteOutput>;
    list: (input?: ApiTypes.DataSourcesListInput) => Promise<ApiTypes.DataSourcesListOutput>;
    save: (input: ApiTypes.DataSourcesSaveInput) => Promise<ApiTypes.DataSourcesSaveOutput>;
  };
  database: {
    backup: (input: ApiTypes.DatabaseBackupInput) => Promise<ApiTypes.DatabaseBackupOutput>;
    getInfo: (input?: ApiTypes.DatabaseGetInfoInput) => Promise<ApiTypes.DatabaseGetInfoOutput>;
  };
  discovery: {
    discoverNiches: (
      input: ApiTypes.DiscoveryDiscoverNichesInput,
    ) => Promise<ApiTypes.DiscoveryDiscoverNichesOutput>;
    getLastRun: (
      input?: ApiTypes.DiscoveryGetLastRunInput,
    ) => Promise<ApiTypes.DiscoveryGetLastRunOutput>;
    getNiches: (
      input?: ApiTypes.DiscoveryGetNichesInput,
    ) => Promise<ApiTypes.DiscoveryGetNichesOutput>;
  };
  evidence: {
    get: (input: ApiTypes.EvidenceGetInput) => Promise<ApiTypes.EvidenceGetOutput>;
  };
  extension: {
    getStatus: (
      input?: ApiTypes.ExtensionGetStatusInput,
    ) => Promise<ApiTypes.ExtensionGetStatusOutput>;
    openStorePage: (
      input?: ApiTypes.ExtensionOpenStorePageInput,
    ) => Promise<ApiTypes.ExtensionOpenStorePageOutput>;
    respondPairing: (
      input: ApiTypes.ExtensionRespondPairingInput,
    ) => Promise<ApiTypes.ExtensionRespondPairingOutput>;
    revokePairing: (
      input?: ApiTypes.ExtensionRevokePairingInput,
    ) => Promise<ApiTypes.ExtensionRevokePairingOutput>;
  };
  keywords: {
    extractProductKeywords: (
      input: ApiTypes.KeywordsExtractProductKeywordsInput,
    ) => Promise<ApiTypes.KeywordsExtractProductKeywordsOutput>;
    get: (input: ApiTypes.KeywordsGetInput) => Promise<ApiTypes.KeywordsGetOutput>;
    getProductKeywords: (
      input: ApiTypes.KeywordsGetProductKeywordsInput,
    ) => Promise<ApiTypes.KeywordsGetProductKeywordsOutput>;
    importMetrics: (
      input: ApiTypes.KeywordsImportMetricsInput,
    ) => Promise<ApiTypes.KeywordsImportMetricsOutput>;
    list: (input: ApiTypes.KeywordsListInput) => Promise<ApiTypes.KeywordsListOutput>;
  };
  listings: {
    list: (input: ApiTypes.ListingsListInput) => Promise<ApiTypes.ListingsListOutput>;
  };
  market: {
    getCompetition: (
      input: ApiTypes.MarketGetCompetitionInput,
    ) => Promise<ApiTypes.MarketGetCompetitionOutput>;
    getCustomer: (
      input: ApiTypes.MarketGetCustomerInput,
    ) => Promise<ApiTypes.MarketGetCustomerOutput>;
    getOverview: (
      input: ApiTypes.MarketGetOverviewInput,
    ) => Promise<ApiTypes.MarketGetOverviewOutput>;
    getTrends: (input: ApiTypes.MarketGetTrendsInput) => Promise<ApiTypes.MarketGetTrendsOutput>;
  };
  mcp: {
    deleteServer: (input: ApiTypes.McpDeleteServerInput) => Promise<ApiTypes.McpDeleteServerOutput>;
    exportServers: (
      input?: ApiTypes.McpExportServersInput,
    ) => Promise<ApiTypes.McpExportServersOutput>;
    importServers: (
      input: ApiTypes.McpImportServersInput,
    ) => Promise<ApiTypes.McpImportServersOutput>;
    listServers: (input?: ApiTypes.McpListServersInput) => Promise<ApiTypes.McpListServersOutput>;
    listTools: (input?: ApiTypes.McpListToolsInput) => Promise<ApiTypes.McpListToolsOutput>;
    saveServer: (input: ApiTypes.McpSaveServerInput) => Promise<ApiTypes.McpSaveServerOutput>;
    setToolExposed: (
      input: ApiTypes.McpSetToolExposedInput,
    ) => Promise<ApiTypes.McpSetToolExposedOutput>;
    testServer: (input: ApiTypes.McpTestServerInput) => Promise<ApiTypes.McpTestServerOutput>;
  };
  opportunities: {
    get: (input: ApiTypes.OpportunitiesGetInput) => Promise<ApiTypes.OpportunitiesGetOutput>;
    list: (input: ApiTypes.OpportunitiesListInput) => Promise<ApiTypes.OpportunitiesListOutput>;
    recomputeScore: (
      input: ApiTypes.OpportunitiesRecomputeScoreInput,
    ) => Promise<ApiTypes.OpportunitiesRecomputeScoreOutput>;
  };
  platforms: {
    list: (input?: ApiTypes.PlatformsListInput) => Promise<ApiTypes.PlatformsListOutput>;
    setEnabled: (
      input: ApiTypes.PlatformsSetEnabledInput,
    ) => Promise<ApiTypes.PlatformsSetEnabledOutput>;
    update: (input: ApiTypes.PlatformsUpdateInput) => Promise<ApiTypes.PlatformsUpdateOutput>;
  };
  products: {
    archive: (input: ApiTypes.ProductsArchiveInput) => Promise<ApiTypes.ProductsArchiveOutput>;
    backfillKeywords: (
      input: ApiTypes.ProductsBackfillKeywordsInput,
    ) => Promise<ApiTypes.ProductsBackfillKeywordsOutput>;
    delete: (input: ApiTypes.ProductsDeleteInput) => Promise<ApiTypes.ProductsDeleteOutput>;
    get: (input: ApiTypes.ProductsGetInput) => Promise<ApiTypes.ProductsGetOutput>;
    getCompetitionAnalysis: (
      input: ApiTypes.ProductsGetCompetitionAnalysisInput,
    ) => Promise<ApiTypes.ProductsGetCompetitionAnalysisOutput>;
    getCustomerAnalysis: (
      input: ApiTypes.ProductsGetCustomerAnalysisInput,
    ) => Promise<ApiTypes.ProductsGetCustomerAnalysisOutput>;
    getDemandAnalysis: (
      input: ApiTypes.ProductsGetDemandAnalysisInput,
    ) => Promise<ApiTypes.ProductsGetDemandAnalysisOutput>;
    getEntryStrategy: (
      input: ApiTypes.ProductsGetEntryStrategyInput,
    ) => Promise<ApiTypes.ProductsGetEntryStrategyOutput>;
    getEvidence: (
      input: ApiTypes.ProductsGetEvidenceInput,
    ) => Promise<ApiTypes.ProductsGetEvidenceOutput>;
    getReviewSummary: (
      input: ApiTypes.ProductsGetReviewSummaryInput,
    ) => Promise<ApiTypes.ProductsGetReviewSummaryOutput>;
    getReviews: (
      input: ApiTypes.ProductsGetReviewsInput,
    ) => Promise<ApiTypes.ProductsGetReviewsOutput>;
    list: (input: ApiTypes.ProductsListInput) => Promise<ApiTypes.ProductsListOutput>;
    listKeywordFacets: (
      input?: ApiTypes.ProductsListKeywordFacetsInput,
    ) => Promise<ApiTypes.ProductsListKeywordFacetsOutput>;
    listMatches: (
      input: ApiTypes.ProductsListMatchesInput,
    ) => Promise<ApiTypes.ProductsListMatchesOutput>;
    merge: (input: ApiTypes.ProductsMergeInput) => Promise<ApiTypes.ProductsMergeOutput>;
    promoteOpportunity: (
      input: ApiTypes.ProductsPromoteOpportunityInput,
    ) => Promise<ApiTypes.ProductsPromoteOpportunityOutput>;
    resolveMatch: (
      input: ApiTypes.ProductsResolveMatchInput,
    ) => Promise<ApiTypes.ProductsResolveMatchOutput>;
    split: (input: ApiTypes.ProductsSplitInput) => Promise<ApiTypes.ProductsSplitOutput>;
    suggestCompetitors: (
      input: ApiTypes.ProductsSuggestCompetitorsInput,
    ) => Promise<ApiTypes.ProductsSuggestCompetitorsOutput>;
    suggestKeywords: (
      input: ApiTypes.ProductsSuggestKeywordsInput,
    ) => Promise<ApiTypes.ProductsSuggestKeywordsOutput>;
    update: (input: ApiTypes.ProductsUpdateInput) => Promise<ApiTypes.ProductsUpdateOutput>;
    updateCompetitors: (
      input: ApiTypes.ProductsUpdateCompetitorsInput,
    ) => Promise<ApiTypes.ProductsUpdateCompetitorsOutput>;
    updateKeywords: (
      input: ApiTypes.ProductsUpdateKeywordsInput,
    ) => Promise<ApiTypes.ProductsUpdateKeywordsOutput>;
    updateOpportunities: (
      input: ApiTypes.ProductsUpdateOpportunitiesInput,
    ) => Promise<ApiTypes.ProductsUpdateOpportunitiesOutput>;
  };
  profit: {
    calculate: (input: ApiTypes.ProfitCalculateInput) => Promise<ApiTypes.ProfitCalculateOutput>;
    calculatePayback: (
      input: ApiTypes.ProfitCalculatePaybackInput,
    ) => Promise<ApiTypes.ProfitCalculatePaybackOutput>;
    deleteScenario: (
      input: ApiTypes.ProfitDeleteScenarioInput,
    ) => Promise<ApiTypes.ProfitDeleteScenarioOutput>;
    listScenarios: (
      input: ApiTypes.ProfitListScenariosInput,
    ) => Promise<ApiTypes.ProfitListScenariosOutput>;
    saveScenario: (
      input: ApiTypes.ProfitSaveScenarioInput,
    ) => Promise<ApiTypes.ProfitSaveScenarioOutput>;
    simulate: (input: ApiTypes.ProfitSimulateInput) => Promise<ApiTypes.ProfitSimulateOutput>;
  };
  reports: {
    delete: (input: ApiTypes.ReportsDeleteInput) => Promise<ApiTypes.ReportsDeleteOutput>;
    export: (input: ApiTypes.ReportsExportInput) => Promise<ApiTypes.ReportsExportOutput>;
    generateForProduct: (
      input: ApiTypes.ReportsGenerateForProductInput,
    ) => Promise<ApiTypes.ReportsGenerateForProductOutput>;
    list: (input: ApiTypes.ReportsListInput) => Promise<ApiTypes.ReportsListOutput>;
    open: (input: ApiTypes.ReportsOpenInput) => Promise<ApiTypes.ReportsOpenOutput>;
  };
  research: {
    cancel: (input: ApiTypes.ResearchCancelInput) => Promise<ApiTypes.ResearchCancelOutput>;
    collectReviews: (
      input: ApiTypes.ResearchCollectReviewsInput,
    ) => Promise<ApiTypes.ResearchCollectReviewsOutput>;
    create: (input: ApiTypes.ResearchCreateInput) => Promise<ApiTypes.ResearchCreateOutput>;
    delete: (input: ApiTypes.ResearchDeleteInput) => Promise<ApiTypes.ResearchDeleteOutput>;
    get: (input: ApiTypes.ResearchGetInput) => Promise<ApiTypes.ResearchGetOutput>;
    getSummary: (
      input: ApiTypes.ResearchGetSummaryInput,
    ) => Promise<ApiTypes.ResearchGetSummaryOutput>;
    list: (input: ApiTypes.ResearchListInput) => Promise<ApiTypes.ResearchListOutput>;
    pause: (input: ApiTypes.ResearchPauseInput) => Promise<ApiTypes.ResearchPauseOutput>;
    plan: (input: ApiTypes.ResearchPlanInput) => Promise<ApiTypes.ResearchPlanOutput>;
    rerunStep: (
      input: ApiTypes.ResearchRerunStepInput,
    ) => Promise<ApiTypes.ResearchRerunStepOutput>;
    resume: (input: ApiTypes.ResearchResumeInput) => Promise<ApiTypes.ResearchResumeOutput>;
    retry: (input: ApiTypes.ResearchRetryInput) => Promise<ApiTypes.ResearchRetryOutput>;
    start: (input: ApiTypes.ResearchStartInput) => Promise<ApiTypes.ResearchStartOutput>;
    update: (input: ApiTypes.ResearchUpdateInput) => Promise<ApiTypes.ResearchUpdateOutput>;
    updateObjective: (
      input: ApiTypes.ResearchUpdateObjectiveInput,
    ) => Promise<ApiTypes.ResearchUpdateObjectiveOutput>;
  };
  sellers: {
    get: (input: ApiTypes.SellersGetInput) => Promise<ApiTypes.SellersGetOutput>;
  };
  settings: {
    get: (input?: ApiTypes.SettingsGetInput) => Promise<ApiTypes.SettingsGetOutput>;
    getToolset: (
      input?: ApiTypes.SettingsGetToolsetInput,
    ) => Promise<ApiTypes.SettingsGetToolsetOutput>;
    getWindow: (
      input?: ApiTypes.SettingsGetWindowInput,
    ) => Promise<ApiTypes.SettingsGetWindowOutput>;
    update: (input: ApiTypes.SettingsUpdateInput) => Promise<ApiTypes.SettingsUpdateOutput>;
    updateToolset: (
      input: ApiTypes.SettingsUpdateToolsetInput,
    ) => Promise<ApiTypes.SettingsUpdateToolsetOutput>;
    updateWindow: (
      input: ApiTypes.SettingsUpdateWindowInput,
    ) => Promise<ApiTypes.SettingsUpdateWindowOutput>;
  };
  skills: {
    get: (input: ApiTypes.SkillsGetInput) => Promise<ApiTypes.SkillsGetOutput>;
    getSettings: (
      input?: ApiTypes.SkillsGetSettingsInput,
    ) => Promise<ApiTypes.SkillsGetSettingsOutput>;
    list: (input?: ApiTypes.SkillsListInput) => Promise<ApiTypes.SkillsListOutput>;
    refresh: (input?: ApiTypes.SkillsRefreshInput) => Promise<ApiTypes.SkillsRefreshOutput>;
    setEnabled: (input: ApiTypes.SkillsSetEnabledInput) => Promise<ApiTypes.SkillsSetEnabledOutput>;
    setRoots: (input: ApiTypes.SkillsSetRootsInput) => Promise<ApiTypes.SkillsSetRootsOutput>;
    setScanGlobal: (
      input: ApiTypes.SkillsSetScanGlobalInput,
    ) => Promise<ApiTypes.SkillsSetScanGlobalOutput>;
  };
  social: {
    cancelCapture: (
      input: ApiTypes.SocialCancelCaptureInput,
    ) => Promise<ApiTypes.SocialCancelCaptureOutput>;
    getCapture: (input: ApiTypes.SocialGetCaptureInput) => Promise<ApiTypes.SocialGetCaptureOutput>;
    listCaptures: (
      input: ApiTypes.SocialListCapturesInput,
    ) => Promise<ApiTypes.SocialListCapturesOutput>;
    listComments: (
      input: ApiTypes.SocialListCommentsInput,
    ) => Promise<ApiTypes.SocialListCommentsOutput>;
    listPosts: (input: ApiTypes.SocialListPostsInput) => Promise<ApiTypes.SocialListPostsOutput>;
    startCapture: (
      input: ApiTypes.SocialStartCaptureInput,
    ) => Promise<ApiTypes.SocialStartCaptureOutput>;
    startSession: (
      input: ApiTypes.SocialStartSessionInput,
    ) => Promise<ApiTypes.SocialStartSessionOutput>;
  };
  sourcing: {
    deleteQuote: (
      input: ApiTypes.SourcingDeleteQuoteInput,
    ) => Promise<ApiTypes.SourcingDeleteQuoteOutput>;
    deleteSupplier: (
      input: ApiTypes.SourcingDeleteSupplierInput,
    ) => Promise<ApiTypes.SourcingDeleteSupplierOutput>;
    getQuotes: (
      input: ApiTypes.SourcingGetQuotesInput,
    ) => Promise<ApiTypes.SourcingGetQuotesOutput>;
    listSuppliers: (
      input: ApiTypes.SourcingListSuppliersInput,
    ) => Promise<ApiTypes.SourcingListSuppliersOutput>;
    saveQuote: (
      input: ApiTypes.SourcingSaveQuoteInput,
    ) => Promise<ApiTypes.SourcingSaveQuoteOutput>;
    saveSupplier: (
      input: ApiTypes.SourcingSaveSupplierInput,
    ) => Promise<ApiTypes.SourcingSaveSupplierOutput>;
  };
  tracking: {
    list: (input: ApiTypes.TrackingListInput) => Promise<ApiTypes.TrackingListOutput>;
    refresh: (input: ApiTypes.TrackingRefreshInput) => Promise<ApiTypes.TrackingRefreshOutput>;
    updateSettings: (
      input: ApiTypes.TrackingUpdateSettingsInput,
    ) => Promise<ApiTypes.TrackingUpdateSettingsOutput>;
  };
  trends: {
    getListingView: (
      input: ApiTypes.TrendsGetListingViewInput,
    ) => Promise<ApiTypes.TrendsGetListingViewOutput>;
    getMarketView: (
      input: ApiTypes.TrendsGetMarketViewInput,
    ) => Promise<ApiTypes.TrendsGetMarketViewOutput>;
    import: (input: ApiTypes.TrendsImportInput) => Promise<ApiTypes.TrendsImportOutput>;
    listSources: (
      input?: ApiTypes.TrendsListSourcesInput,
    ) => Promise<ApiTypes.TrendsListSourcesOutput>;
  };
  update: {
    check: (input?: ApiTypes.UpdateCheckInput) => Promise<ApiTypes.UpdateCheckOutput>;
    getStatus: (input?: ApiTypes.UpdateGetStatusInput) => Promise<ApiTypes.UpdateGetStatusOutput>;
    install: (input?: ApiTypes.UpdateInstallInput) => Promise<ApiTypes.UpdateInstallOutput>;
    openReleasePage: (
      input?: ApiTypes.UpdateOpenReleasePageInput,
    ) => Promise<ApiTypes.UpdateOpenReleasePageOutput>;
  };
}

export function createOperations(request: ApiRequest): ApiOperations {
  return {
    agent: {
      chat: {
        cancel: (input) => request<ApiTypes.AgentChatCancelOutput>('agent.chat.cancel', input),
        reconnect: (input) =>
          request<ApiTypes.AgentChatReconnectOutput>('agent.chat.reconnect', input),
        start: (input) => request<ApiTypes.AgentChatStartOutput>('agent.chat.start', input),
      },
      deleteSession: (input) =>
        request<ApiTypes.AgentDeleteSessionOutput>('agent.deleteSession', input),
      getSession: (input) => request<ApiTypes.AgentGetSessionOutput>('agent.getSession', input),
      listSessions: (input) =>
        request<ApiTypes.AgentListSessionsOutput>('agent.listSessions', input),
      updateSession: (input) =>
        request<ApiTypes.AgentUpdateSessionOutput>('agent.updateSession', input),
    },
    ai: {
      chat: (input) => request<ApiTypes.AiChatOutput>('ai.chat', input),
      deleteProvider: (input) =>
        request<ApiTypes.AiDeleteProviderOutput>('ai.deleteProvider', input),
      listProviders: (input) => request<ApiTypes.AiListProvidersOutput>('ai.listProviders', input),
      saveProvider: (input) => request<ApiTypes.AiSaveProviderOutput>('ai.saveProvider', input),
      testProvider: (input) => request<ApiTypes.AiTestProviderOutput>('ai.testProvider', input),
    },
    app: {
      getInfo: (input) => request<ApiTypes.AppGetInfoOutput>('app.getInfo', input),
    },
    autostart: {
      get: (input) => request<ApiTypes.AutostartGetOutput>('autostart.get', input),
      set: (input) => request<ApiTypes.AutostartSetOutput>('autostart.set', input),
    },
    dashboard: {
      getSummary: (input) =>
        request<ApiTypes.DashboardGetSummaryOutput>('dashboard.getSummary', input),
    },
    dataSources: {
      delete: (input) => request<ApiTypes.DataSourcesDeleteOutput>('dataSources.delete', input),
      list: (input) => request<ApiTypes.DataSourcesListOutput>('dataSources.list', input),
      save: (input) => request<ApiTypes.DataSourcesSaveOutput>('dataSources.save', input),
    },
    database: {
      backup: (input) => request<ApiTypes.DatabaseBackupOutput>('database.backup', input),
      getInfo: (input) => request<ApiTypes.DatabaseGetInfoOutput>('database.getInfo', input),
    },
    discovery: {
      discoverNiches: (input) =>
        request<ApiTypes.DiscoveryDiscoverNichesOutput>('discovery.discoverNiches', input),
      getLastRun: (input) =>
        request<ApiTypes.DiscoveryGetLastRunOutput>('discovery.getLastRun', input),
      getNiches: (input) =>
        request<ApiTypes.DiscoveryGetNichesOutput>('discovery.getNiches', input),
    },
    evidence: {
      get: (input) => request<ApiTypes.EvidenceGetOutput>('evidence.get', input),
    },
    extension: {
      getStatus: (input) =>
        request<ApiTypes.ExtensionGetStatusOutput>('extension.getStatus', input),
      openStorePage: (input) =>
        request<ApiTypes.ExtensionOpenStorePageOutput>('extension.openStorePage', input),
      respondPairing: (input) =>
        request<ApiTypes.ExtensionRespondPairingOutput>('extension.respondPairing', input),
      revokePairing: (input) =>
        request<ApiTypes.ExtensionRevokePairingOutput>('extension.revokePairing', input),
    },
    keywords: {
      extractProductKeywords: (input) =>
        request<ApiTypes.KeywordsExtractProductKeywordsOutput>(
          'keywords.extractProductKeywords',
          input,
        ),
      get: (input) => request<ApiTypes.KeywordsGetOutput>('keywords.get', input),
      getProductKeywords: (input) =>
        request<ApiTypes.KeywordsGetProductKeywordsOutput>('keywords.getProductKeywords', input),
      importMetrics: (input) =>
        request<ApiTypes.KeywordsImportMetricsOutput>('keywords.importMetrics', input),
      list: (input) => request<ApiTypes.KeywordsListOutput>('keywords.list', input),
    },
    listings: {
      list: (input) => request<ApiTypes.ListingsListOutput>('listings.list', input),
    },
    market: {
      getCompetition: (input) =>
        request<ApiTypes.MarketGetCompetitionOutput>('market.getCompetition', input),
      getCustomer: (input) =>
        request<ApiTypes.MarketGetCustomerOutput>('market.getCustomer', input),
      getOverview: (input) =>
        request<ApiTypes.MarketGetOverviewOutput>('market.getOverview', input),
      getTrends: (input) => request<ApiTypes.MarketGetTrendsOutput>('market.getTrends', input),
    },
    mcp: {
      deleteServer: (input) => request<ApiTypes.McpDeleteServerOutput>('mcp.deleteServer', input),
      exportServers: (input) =>
        request<ApiTypes.McpExportServersOutput>('mcp.exportServers', input),
      importServers: (input) =>
        request<ApiTypes.McpImportServersOutput>('mcp.importServers', input),
      listServers: (input) => request<ApiTypes.McpListServersOutput>('mcp.listServers', input),
      listTools: (input) => request<ApiTypes.McpListToolsOutput>('mcp.listTools', input),
      saveServer: (input) => request<ApiTypes.McpSaveServerOutput>('mcp.saveServer', input),
      setToolExposed: (input) =>
        request<ApiTypes.McpSetToolExposedOutput>('mcp.setToolExposed', input),
      testServer: (input) => request<ApiTypes.McpTestServerOutput>('mcp.testServer', input),
    },
    opportunities: {
      get: (input) => request<ApiTypes.OpportunitiesGetOutput>('opportunities.get', input),
      list: (input) => request<ApiTypes.OpportunitiesListOutput>('opportunities.list', input),
      recomputeScore: (input) =>
        request<ApiTypes.OpportunitiesRecomputeScoreOutput>('opportunities.recomputeScore', input),
    },
    platforms: {
      list: (input) => request<ApiTypes.PlatformsListOutput>('platforms.list', input),
      setEnabled: (input) =>
        request<ApiTypes.PlatformsSetEnabledOutput>('platforms.setEnabled', input),
      update: (input) => request<ApiTypes.PlatformsUpdateOutput>('platforms.update', input),
    },
    products: {
      archive: (input) => request<ApiTypes.ProductsArchiveOutput>('products.archive', input),
      backfillKeywords: (input) =>
        request<ApiTypes.ProductsBackfillKeywordsOutput>('products.backfillKeywords', input),
      delete: (input) => request<ApiTypes.ProductsDeleteOutput>('products.delete', input),
      get: (input) => request<ApiTypes.ProductsGetOutput>('products.get', input),
      getCompetitionAnalysis: (input) =>
        request<ApiTypes.ProductsGetCompetitionAnalysisOutput>(
          'products.getCompetitionAnalysis',
          input,
        ),
      getCustomerAnalysis: (input) =>
        request<ApiTypes.ProductsGetCustomerAnalysisOutput>('products.getCustomerAnalysis', input),
      getDemandAnalysis: (input) =>
        request<ApiTypes.ProductsGetDemandAnalysisOutput>('products.getDemandAnalysis', input),
      getEntryStrategy: (input) =>
        request<ApiTypes.ProductsGetEntryStrategyOutput>('products.getEntryStrategy', input),
      getEvidence: (input) =>
        request<ApiTypes.ProductsGetEvidenceOutput>('products.getEvidence', input),
      getReviewSummary: (input) =>
        request<ApiTypes.ProductsGetReviewSummaryOutput>('products.getReviewSummary', input),
      getReviews: (input) =>
        request<ApiTypes.ProductsGetReviewsOutput>('products.getReviews', input),
      list: (input) => request<ApiTypes.ProductsListOutput>('products.list', input),
      listKeywordFacets: (input) =>
        request<ApiTypes.ProductsListKeywordFacetsOutput>('products.listKeywordFacets', input),
      listMatches: (input) =>
        request<ApiTypes.ProductsListMatchesOutput>('products.listMatches', input),
      merge: (input) => request<ApiTypes.ProductsMergeOutput>('products.merge', input),
      promoteOpportunity: (input) =>
        request<ApiTypes.ProductsPromoteOpportunityOutput>('products.promoteOpportunity', input),
      resolveMatch: (input) =>
        request<ApiTypes.ProductsResolveMatchOutput>('products.resolveMatch', input),
      split: (input) => request<ApiTypes.ProductsSplitOutput>('products.split', input),
      suggestCompetitors: (input) =>
        request<ApiTypes.ProductsSuggestCompetitorsOutput>('products.suggestCompetitors', input),
      suggestKeywords: (input) =>
        request<ApiTypes.ProductsSuggestKeywordsOutput>('products.suggestKeywords', input),
      update: (input) => request<ApiTypes.ProductsUpdateOutput>('products.update', input),
      updateCompetitors: (input) =>
        request<ApiTypes.ProductsUpdateCompetitorsOutput>('products.updateCompetitors', input),
      updateKeywords: (input) =>
        request<ApiTypes.ProductsUpdateKeywordsOutput>('products.updateKeywords', input),
      updateOpportunities: (input) =>
        request<ApiTypes.ProductsUpdateOpportunitiesOutput>('products.updateOpportunities', input),
    },
    profit: {
      calculate: (input) => request<ApiTypes.ProfitCalculateOutput>('profit.calculate', input),
      calculatePayback: (input) =>
        request<ApiTypes.ProfitCalculatePaybackOutput>('profit.calculatePayback', input),
      deleteScenario: (input) =>
        request<ApiTypes.ProfitDeleteScenarioOutput>('profit.deleteScenario', input),
      listScenarios: (input) =>
        request<ApiTypes.ProfitListScenariosOutput>('profit.listScenarios', input),
      saveScenario: (input) =>
        request<ApiTypes.ProfitSaveScenarioOutput>('profit.saveScenario', input),
      simulate: (input) => request<ApiTypes.ProfitSimulateOutput>('profit.simulate', input),
    },
    reports: {
      delete: (input) => request<ApiTypes.ReportsDeleteOutput>('reports.delete', input),
      export: (input) => request<ApiTypes.ReportsExportOutput>('reports.export', input),
      generateForProduct: (input) =>
        request<ApiTypes.ReportsGenerateForProductOutput>('reports.generateForProduct', input),
      list: (input) => request<ApiTypes.ReportsListOutput>('reports.list', input),
      open: (input) => request<ApiTypes.ReportsOpenOutput>('reports.open', input),
    },
    research: {
      cancel: (input) => request<ApiTypes.ResearchCancelOutput>('research.cancel', input),
      collectReviews: (input) =>
        request<ApiTypes.ResearchCollectReviewsOutput>('research.collectReviews', input),
      create: (input) => request<ApiTypes.ResearchCreateOutput>('research.create', input),
      delete: (input) => request<ApiTypes.ResearchDeleteOutput>('research.delete', input),
      get: (input) => request<ApiTypes.ResearchGetOutput>('research.get', input),
      getSummary: (input) =>
        request<ApiTypes.ResearchGetSummaryOutput>('research.getSummary', input),
      list: (input) => request<ApiTypes.ResearchListOutput>('research.list', input),
      pause: (input) => request<ApiTypes.ResearchPauseOutput>('research.pause', input),
      plan: (input) => request<ApiTypes.ResearchPlanOutput>('research.plan', input),
      rerunStep: (input) => request<ApiTypes.ResearchRerunStepOutput>('research.rerunStep', input),
      resume: (input) => request<ApiTypes.ResearchResumeOutput>('research.resume', input),
      retry: (input) => request<ApiTypes.ResearchRetryOutput>('research.retry', input),
      start: (input) => request<ApiTypes.ResearchStartOutput>('research.start', input),
      update: (input) => request<ApiTypes.ResearchUpdateOutput>('research.update', input),
      updateObjective: (input) =>
        request<ApiTypes.ResearchUpdateObjectiveOutput>('research.updateObjective', input),
    },
    sellers: {
      get: (input) => request<ApiTypes.SellersGetOutput>('sellers.get', input),
    },
    settings: {
      get: (input) => request<ApiTypes.SettingsGetOutput>('settings.get', input),
      getToolset: (input) =>
        request<ApiTypes.SettingsGetToolsetOutput>('settings.getToolset', input),
      getWindow: (input) => request<ApiTypes.SettingsGetWindowOutput>('settings.getWindow', input),
      update: (input) => request<ApiTypes.SettingsUpdateOutput>('settings.update', input),
      updateToolset: (input) =>
        request<ApiTypes.SettingsUpdateToolsetOutput>('settings.updateToolset', input),
      updateWindow: (input) =>
        request<ApiTypes.SettingsUpdateWindowOutput>('settings.updateWindow', input),
    },
    skills: {
      get: (input) => request<ApiTypes.SkillsGetOutput>('skills.get', input),
      getSettings: (input) =>
        request<ApiTypes.SkillsGetSettingsOutput>('skills.getSettings', input),
      list: (input) => request<ApiTypes.SkillsListOutput>('skills.list', input),
      refresh: (input) => request<ApiTypes.SkillsRefreshOutput>('skills.refresh', input),
      setEnabled: (input) => request<ApiTypes.SkillsSetEnabledOutput>('skills.setEnabled', input),
      setRoots: (input) => request<ApiTypes.SkillsSetRootsOutput>('skills.setRoots', input),
      setScanGlobal: (input) =>
        request<ApiTypes.SkillsSetScanGlobalOutput>('skills.setScanGlobal', input),
    },
    social: {
      cancelCapture: (input) =>
        request<ApiTypes.SocialCancelCaptureOutput>('social.cancelCapture', input),
      getCapture: (input) => request<ApiTypes.SocialGetCaptureOutput>('social.getCapture', input),
      listCaptures: (input) =>
        request<ApiTypes.SocialListCapturesOutput>('social.listCaptures', input),
      listComments: (input) =>
        request<ApiTypes.SocialListCommentsOutput>('social.listComments', input),
      listPosts: (input) => request<ApiTypes.SocialListPostsOutput>('social.listPosts', input),
      startCapture: (input) =>
        request<ApiTypes.SocialStartCaptureOutput>('social.startCapture', input),
      startSession: (input) =>
        request<ApiTypes.SocialStartSessionOutput>('social.startSession', input),
    },
    sourcing: {
      deleteQuote: (input) =>
        request<ApiTypes.SourcingDeleteQuoteOutput>('sourcing.deleteQuote', input),
      deleteSupplier: (input) =>
        request<ApiTypes.SourcingDeleteSupplierOutput>('sourcing.deleteSupplier', input),
      getQuotes: (input) => request<ApiTypes.SourcingGetQuotesOutput>('sourcing.getQuotes', input),
      listSuppliers: (input) =>
        request<ApiTypes.SourcingListSuppliersOutput>('sourcing.listSuppliers', input),
      saveQuote: (input) => request<ApiTypes.SourcingSaveQuoteOutput>('sourcing.saveQuote', input),
      saveSupplier: (input) =>
        request<ApiTypes.SourcingSaveSupplierOutput>('sourcing.saveSupplier', input),
    },
    tracking: {
      list: (input) => request<ApiTypes.TrackingListOutput>('tracking.list', input),
      refresh: (input) => request<ApiTypes.TrackingRefreshOutput>('tracking.refresh', input),
      updateSettings: (input) =>
        request<ApiTypes.TrackingUpdateSettingsOutput>('tracking.updateSettings', input),
    },
    trends: {
      getListingView: (input) =>
        request<ApiTypes.TrendsGetListingViewOutput>('trends.getListingView', input),
      getMarketView: (input) =>
        request<ApiTypes.TrendsGetMarketViewOutput>('trends.getMarketView', input),
      import: (input) => request<ApiTypes.TrendsImportOutput>('trends.import', input),
      listSources: (input) =>
        request<ApiTypes.TrendsListSourcesOutput>('trends.listSources', input),
    },
    update: {
      check: (input) => request<ApiTypes.UpdateCheckOutput>('update.check', input),
      getStatus: (input) => request<ApiTypes.UpdateGetStatusOutput>('update.getStatus', input),
      install: (input) => request<ApiTypes.UpdateInstallOutput>('update.install', input),
      openReleasePage: (input) =>
        request<ApiTypes.UpdateOpenReleasePageOutput>('update.openReleasePage', input),
    },
  };
}

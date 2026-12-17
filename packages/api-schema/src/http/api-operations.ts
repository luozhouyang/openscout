import type * as ApiTypes from './operations.ts';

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

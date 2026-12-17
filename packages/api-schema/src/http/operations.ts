import { z } from 'zod';
import * as Contracts from '@openscout/contracts';

/** Concrete HTTP operation schemas. This file is the single source of truth for API input/output types. */
export const UpdateGetStatusInputSchema = z.undefined();
export type UpdateGetStatusInput = z.input<typeof UpdateGetStatusInputSchema>;
export const UpdateGetStatusOutputSchema = Contracts.UpdateStatusSchema;
export type UpdateGetStatusOutput = z.output<typeof UpdateGetStatusOutputSchema>;

export const UpdateCheckInputSchema = z.undefined();
export type UpdateCheckInput = z.input<typeof UpdateCheckInputSchema>;
export const UpdateCheckOutputSchema = Contracts.UpdateStatusSchema;
export type UpdateCheckOutput = z.output<typeof UpdateCheckOutputSchema>;

export const UpdateInstallInputSchema = z.undefined();
export type UpdateInstallInput = z.input<typeof UpdateInstallInputSchema>;
export const UpdateInstallOutputSchema = z.object({ ok: z.boolean() });
export type UpdateInstallOutput = z.output<typeof UpdateInstallOutputSchema>;

export const UpdateOpenReleasePageInputSchema = z.undefined();
export type UpdateOpenReleasePageInput = z.input<typeof UpdateOpenReleasePageInputSchema>;
export const UpdateOpenReleasePageOutputSchema = z.object({ ok: z.boolean() });
export type UpdateOpenReleasePageOutput = z.output<typeof UpdateOpenReleasePageOutputSchema>;

export const ExtensionOpenStorePageInputSchema = z.undefined();
export type ExtensionOpenStorePageInput = z.input<typeof ExtensionOpenStorePageInputSchema>;
export const ExtensionOpenStorePageOutputSchema = z.object({ ok: z.boolean() });
export type ExtensionOpenStorePageOutput = z.output<typeof ExtensionOpenStorePageOutputSchema>;

export const AppGetInfoInputSchema = z.undefined();
export type AppGetInfoInput = z.input<typeof AppGetInfoInputSchema>;
export const AppGetInfoOutputSchema = Contracts.AppInfoSchema;
export type AppGetInfoOutput = z.output<typeof AppGetInfoOutputSchema>;

export const SettingsGetInputSchema = z.undefined();
export type SettingsGetInput = z.input<typeof SettingsGetInputSchema>;
export const SettingsGetOutputSchema = Contracts.AppSettingsSchema;
export type SettingsGetOutput = z.output<typeof SettingsGetOutputSchema>;

export const SettingsUpdateInputSchema = Contracts.AppSettingsUpdateSchema;
export type SettingsUpdateInput = z.input<typeof SettingsUpdateInputSchema>;
export const SettingsUpdateOutputSchema = Contracts.AppSettingsSchema;
export type SettingsUpdateOutput = z.output<typeof SettingsUpdateOutputSchema>;

export const SettingsGetToolsetInputSchema = z.undefined();
export type SettingsGetToolsetInput = z.input<typeof SettingsGetToolsetInputSchema>;
export const SettingsGetToolsetOutputSchema = Contracts.ToolsetSettingSchema;
export type SettingsGetToolsetOutput = z.output<typeof SettingsGetToolsetOutputSchema>;

export const SettingsUpdateToolsetInputSchema = Contracts.ToolsetSettingSchema;
export type SettingsUpdateToolsetInput = z.input<typeof SettingsUpdateToolsetInputSchema>;
export const SettingsUpdateToolsetOutputSchema = Contracts.ToolsetSettingSchema;
export type SettingsUpdateToolsetOutput = z.output<typeof SettingsUpdateToolsetOutputSchema>;

export const SettingsGetWindowInputSchema = z.undefined();
export type SettingsGetWindowInput = z.input<typeof SettingsGetWindowInputSchema>;
export const SettingsGetWindowOutputSchema = Contracts.WindowSettingsSchema;
export type SettingsGetWindowOutput = z.output<typeof SettingsGetWindowOutputSchema>;

export const SettingsUpdateWindowInputSchema = Contracts.WindowSettingsUpdateSchema;
export type SettingsUpdateWindowInput = z.input<typeof SettingsUpdateWindowInputSchema>;
export const SettingsUpdateWindowOutputSchema = Contracts.WindowSettingsSchema;
export type SettingsUpdateWindowOutput = z.output<typeof SettingsUpdateWindowOutputSchema>;

export const AutostartGetInputSchema = z.undefined();
export type AutostartGetInput = z.input<typeof AutostartGetInputSchema>;
export const AutostartGetOutputSchema = Contracts.AutoStartStatusSchema;
export type AutostartGetOutput = z.output<typeof AutostartGetOutputSchema>;

export const AutostartSetInputSchema = Contracts.AutoStartSetInputSchema;
export type AutostartSetInput = z.input<typeof AutostartSetInputSchema>;
export const AutostartSetOutputSchema = Contracts.AutoStartStatusSchema;
export type AutostartSetOutput = z.output<typeof AutostartSetOutputSchema>;

export const ExtensionGetStatusInputSchema = z.undefined();
export type ExtensionGetStatusInput = z.input<typeof ExtensionGetStatusInputSchema>;
export const ExtensionGetStatusOutputSchema = Contracts.ExtensionStatusSchema;
export type ExtensionGetStatusOutput = z.output<typeof ExtensionGetStatusOutputSchema>;

export const ExtensionRevokePairingInputSchema = z.undefined();
export type ExtensionRevokePairingInput = z.input<typeof ExtensionRevokePairingInputSchema>;
export const ExtensionRevokePairingOutputSchema = Contracts.RevokePairingResultSchema;
export type ExtensionRevokePairingOutput = z.output<typeof ExtensionRevokePairingOutputSchema>;

export const ExtensionRespondPairingInputSchema = Contracts.RespondPairingInputSchema;
export type ExtensionRespondPairingInput = z.input<typeof ExtensionRespondPairingInputSchema>;
export const ExtensionRespondPairingOutputSchema = Contracts.RespondPairingResultSchema;
export type ExtensionRespondPairingOutput = z.output<typeof ExtensionRespondPairingOutputSchema>;

export const DatabaseGetInfoInputSchema = z.undefined();
export type DatabaseGetInfoInput = z.input<typeof DatabaseGetInfoInputSchema>;
export const DatabaseGetInfoOutputSchema = Contracts.DatabaseInfoSchema;
export type DatabaseGetInfoOutput = z.output<typeof DatabaseGetInfoOutputSchema>;

export const DatabaseBackupInputSchema = Contracts.DatabaseBackupInputSchema;
export type DatabaseBackupInput = z.input<typeof DatabaseBackupInputSchema>;
export const DatabaseBackupOutputSchema = Contracts.DatabaseBackupResultSchema;
export type DatabaseBackupOutput = z.output<typeof DatabaseBackupOutputSchema>;

export const PlatformsListInputSchema = z.undefined();
export type PlatformsListInput = z.input<typeof PlatformsListInputSchema>;
export const PlatformsListOutputSchema = z.array(Contracts.PlatformSchema);
export type PlatformsListOutput = z.output<typeof PlatformsListOutputSchema>;

export const PlatformsSetEnabledInputSchema = z.object({
  id: Contracts.IdSchema,
  enabled: z.boolean(),
});
export type PlatformsSetEnabledInput = z.input<typeof PlatformsSetEnabledInputSchema>;
export const PlatformsSetEnabledOutputSchema = Contracts.PlatformSchema;
export type PlatformsSetEnabledOutput = z.output<typeof PlatformsSetEnabledOutputSchema>;

export const PlatformsUpdateInputSchema = Contracts.PlatformUpdateInputSchema;
export type PlatformsUpdateInput = z.input<typeof PlatformsUpdateInputSchema>;
export const PlatformsUpdateOutputSchema = Contracts.PlatformSchema;
export type PlatformsUpdateOutput = z.output<typeof PlatformsUpdateOutputSchema>;

export const DataSourcesListInputSchema = z.undefined();
export type DataSourcesListInput = z.input<typeof DataSourcesListInputSchema>;
export const DataSourcesListOutputSchema = z.array(Contracts.DataSourceSchema);
export type DataSourcesListOutput = z.output<typeof DataSourcesListOutputSchema>;

export const DataSourcesSaveInputSchema = Contracts.DataSourceUpsertSchema;
export type DataSourcesSaveInput = z.input<typeof DataSourcesSaveInputSchema>;
export const DataSourcesSaveOutputSchema = Contracts.DataSourceSchema;
export type DataSourcesSaveOutput = z.output<typeof DataSourcesSaveOutputSchema>;

export const DataSourcesDeleteInputSchema = z.object({ id: Contracts.IdSchema });
export type DataSourcesDeleteInput = z.input<typeof DataSourcesDeleteInputSchema>;
export const DataSourcesDeleteOutputSchema = z.object({ deleted: z.boolean() });
export type DataSourcesDeleteOutput = z.output<typeof DataSourcesDeleteOutputSchema>;

export const DashboardGetSummaryInputSchema = z.undefined();
export type DashboardGetSummaryInput = z.input<typeof DashboardGetSummaryInputSchema>;
export const DashboardGetSummaryOutputSchema = Contracts.DashboardSummarySchema;
export type DashboardGetSummaryOutput = z.output<typeof DashboardGetSummaryOutputSchema>;

export const ListingsListInputSchema = Contracts.ListingsListInputSchema;
export type ListingsListInput = z.input<typeof ListingsListInputSchema>;
export const ListingsListOutputSchema = Contracts.ListingsListResultSchema;
export type ListingsListOutput = z.output<typeof ListingsListOutputSchema>;

export const ProductsListInputSchema = Contracts.ProductListInputSchema;
export type ProductsListInput = z.input<typeof ProductsListInputSchema>;
export const ProductsListOutputSchema = Contracts.ProductListResultSchema;
export type ProductsListOutput = z.output<typeof ProductsListOutputSchema>;

export const ProductsGetInputSchema = z.object({ id: Contracts.IdSchema });
export type ProductsGetInput = z.input<typeof ProductsGetInputSchema>;
export const ProductsGetOutputSchema = Contracts.ProductDetailSchema;
export type ProductsGetOutput = z.output<typeof ProductsGetOutputSchema>;

export const ProductsUpdateInputSchema = Contracts.ProductUpdateInputSchema;
export type ProductsUpdateInput = z.input<typeof ProductsUpdateInputSchema>;
export const ProductsUpdateOutputSchema = Contracts.ProductRecordSchema;
export type ProductsUpdateOutput = z.output<typeof ProductsUpdateOutputSchema>;

export const ProductsMergeInputSchema = Contracts.ProductMergeInputSchema;
export type ProductsMergeInput = z.input<typeof ProductsMergeInputSchema>;
export const ProductsMergeOutputSchema = Contracts.ProductRecordSchema;
export type ProductsMergeOutput = z.output<typeof ProductsMergeOutputSchema>;

export const ProductsSplitInputSchema = Contracts.ProductSplitInputSchema;
export type ProductsSplitInput = z.input<typeof ProductsSplitInputSchema>;
export const ProductsSplitOutputSchema = Contracts.ProductRecordSchema;
export type ProductsSplitOutput = z.output<typeof ProductsSplitOutputSchema>;

export const ProductsArchiveInputSchema = z.object({ id: Contracts.IdSchema });
export type ProductsArchiveInput = z.input<typeof ProductsArchiveInputSchema>;
export const ProductsArchiveOutputSchema = Contracts.ProductRecordSchema;
export type ProductsArchiveOutput = z.output<typeof ProductsArchiveOutputSchema>;

export const ProductsDeleteInputSchema = z.object({ id: Contracts.IdSchema });
export type ProductsDeleteInput = z.input<typeof ProductsDeleteInputSchema>;
export const ProductsDeleteOutputSchema = z.object({ deleted: z.boolean() });
export type ProductsDeleteOutput = z.output<typeof ProductsDeleteOutputSchema>;

export const ProductsListMatchesInputSchema = z.object({
  limit: z.number().int().positive().max(100).optional(),
  offset: z.number().int().nonnegative().optional(),
});
export type ProductsListMatchesInput = z.input<typeof ProductsListMatchesInputSchema>;
export const ProductsListMatchesOutputSchema = Contracts.ProductMatchListResultSchema;
export type ProductsListMatchesOutput = z.output<typeof ProductsListMatchesOutputSchema>;

export const ProductsResolveMatchInputSchema = Contracts.ProductResolveMatchInputSchema;
export type ProductsResolveMatchInput = z.input<typeof ProductsResolveMatchInputSchema>;
export const ProductsResolveMatchOutputSchema = z.object({ merged: z.boolean() });
export type ProductsResolveMatchOutput = z.output<typeof ProductsResolveMatchOutputSchema>;

export const ProductsPromoteOpportunityInputSchema = z.object({
  opportunityId: Contracts.IdSchema,
});
export type ProductsPromoteOpportunityInput = z.input<typeof ProductsPromoteOpportunityInputSchema>;
export const ProductsPromoteOpportunityOutputSchema = Contracts.ProductRecordSchema;
export type ProductsPromoteOpportunityOutput = z.output<
  typeof ProductsPromoteOpportunityOutputSchema
>;

export const ProductsUpdateKeywordsInputSchema = Contracts.ProductUpdateKeywordsInputSchema;
export type ProductsUpdateKeywordsInput = z.input<typeof ProductsUpdateKeywordsInputSchema>;
export const ProductsUpdateKeywordsOutputSchema = z.array(Contracts.ProductKeywordLinkSchema);
export type ProductsUpdateKeywordsOutput = z.output<typeof ProductsUpdateKeywordsOutputSchema>;

export const ProductsUpdateCompetitorsInputSchema = Contracts.ProductUpdateCompetitorsInputSchema;
export type ProductsUpdateCompetitorsInput = z.input<typeof ProductsUpdateCompetitorsInputSchema>;
export const ProductsUpdateCompetitorsOutputSchema = z.array(Contracts.ProductCompetitorLinkSchema);
export type ProductsUpdateCompetitorsOutput = z.output<
  typeof ProductsUpdateCompetitorsOutputSchema
>;

export const ProductsUpdateOpportunitiesInputSchema =
  Contracts.ProductUpdateOpportunitiesInputSchema;
export type ProductsUpdateOpportunitiesInput = z.input<
  typeof ProductsUpdateOpportunitiesInputSchema
>;
export const ProductsUpdateOpportunitiesOutputSchema = z.array(
  Contracts.ProductOpportunityLinkSchema,
);
export type ProductsUpdateOpportunitiesOutput = z.output<
  typeof ProductsUpdateOpportunitiesOutputSchema
>;

export const ProductsSuggestKeywordsInputSchema = z.object({ productId: Contracts.IdSchema });
export type ProductsSuggestKeywordsInput = z.input<typeof ProductsSuggestKeywordsInputSchema>;
export const ProductsSuggestKeywordsOutputSchema = Contracts.ProductSuggestionsSchema;
export type ProductsSuggestKeywordsOutput = z.output<typeof ProductsSuggestKeywordsOutputSchema>;

export const ProductsSuggestCompetitorsInputSchema = z.object({
  productId: Contracts.IdSchema,
  marketId: Contracts.IdSchema,
});
export type ProductsSuggestCompetitorsInput = z.input<typeof ProductsSuggestCompetitorsInputSchema>;
export const ProductsSuggestCompetitorsOutputSchema = Contracts.ProductSuggestionsSchema;
export type ProductsSuggestCompetitorsOutput = z.output<
  typeof ProductsSuggestCompetitorsOutputSchema
>;

export const ProductsGetEvidenceInputSchema = z.object({
  productId: Contracts.IdSchema,
  limit: z.number().int().positive().max(200).optional(),
});
export type ProductsGetEvidenceInput = z.input<typeof ProductsGetEvidenceInputSchema>;
export const ProductsGetEvidenceOutputSchema = z.array(Contracts.EvidenceSchema);
export type ProductsGetEvidenceOutput = z.output<typeof ProductsGetEvidenceOutputSchema>;

export const ProductsGetDemandAnalysisInputSchema = z.object({
  productId: Contracts.IdSchema,
  marketId: Contracts.IdSchema,
  period: z.object({ start: Contracts.IsoDateSchema, end: Contracts.IsoDateSchema }),
});
export type ProductsGetDemandAnalysisInput = z.input<typeof ProductsGetDemandAnalysisInputSchema>;
export const ProductsGetDemandAnalysisOutputSchema = Contracts.ProductDemandAnalysisSchema;
export type ProductsGetDemandAnalysisOutput = z.output<
  typeof ProductsGetDemandAnalysisOutputSchema
>;

export const ProductsGetCompetitionAnalysisInputSchema = z.object({
  productId: Contracts.IdSchema,
  marketId: Contracts.IdSchema,
});
export type ProductsGetCompetitionAnalysisInput = z.input<
  typeof ProductsGetCompetitionAnalysisInputSchema
>;
export const ProductsGetCompetitionAnalysisOutputSchema =
  Contracts.ProductCompetitionAnalysisSchema;
export type ProductsGetCompetitionAnalysisOutput = z.output<
  typeof ProductsGetCompetitionAnalysisOutputSchema
>;

export const ProductsGetCustomerAnalysisInputSchema = z.object({
  productId: Contracts.IdSchema,
  marketId: Contracts.IdSchema,
});
export type ProductsGetCustomerAnalysisInput = z.input<
  typeof ProductsGetCustomerAnalysisInputSchema
>;
export const ProductsGetCustomerAnalysisOutputSchema = Contracts.ProductCustomerAnalysisSchema;
export type ProductsGetCustomerAnalysisOutput = z.output<
  typeof ProductsGetCustomerAnalysisOutputSchema
>;

export const ProductsGetEntryStrategyInputSchema = Contracts.ProductEntryStrategyInputSchema;
export type ProductsGetEntryStrategyInput = z.input<typeof ProductsGetEntryStrategyInputSchema>;
export const ProductsGetEntryStrategyOutputSchema = Contracts.ProductEntryStrategySchema;
export type ProductsGetEntryStrategyOutput = z.output<typeof ProductsGetEntryStrategyOutputSchema>;

export const ProductsGetReviewSummaryInputSchema = z.object({
  productId: Contracts.IdSchema,
  listingId: Contracts.IdSchema.optional(),
});
export type ProductsGetReviewSummaryInput = z.input<typeof ProductsGetReviewSummaryInputSchema>;
export const ProductsGetReviewSummaryOutputSchema = Contracts.ProductReviewSummarySchema;
export type ProductsGetReviewSummaryOutput = z.output<typeof ProductsGetReviewSummaryOutputSchema>;

export const ProductsGetReviewsInputSchema = Contracts.ProductReviewListInputSchema;
export type ProductsGetReviewsInput = z.input<typeof ProductsGetReviewsInputSchema>;
export const ProductsGetReviewsOutputSchema = Contracts.ProductReviewListResultSchema;
export type ProductsGetReviewsOutput = z.output<typeof ProductsGetReviewsOutputSchema>;

export const ProductsListKeywordFacetsInputSchema = z.undefined();
export type ProductsListKeywordFacetsInput = z.input<typeof ProductsListKeywordFacetsInputSchema>;
export const ProductsListKeywordFacetsOutputSchema = z.array(Contracts.ProductKeywordFacetSchema);
export type ProductsListKeywordFacetsOutput = z.output<
  typeof ProductsListKeywordFacetsOutputSchema
>;

export const ProductsBackfillKeywordsInputSchema = z
  .object({ dryRun: z.boolean().optional() })
  .optional();
export type ProductsBackfillKeywordsInput = z.input<typeof ProductsBackfillKeywordsInputSchema>;
export const ProductsBackfillKeywordsOutputSchema = Contracts.ProductBackfillKeywordsResultSchema;
export type ProductsBackfillKeywordsOutput = z.output<typeof ProductsBackfillKeywordsOutputSchema>;

export const KeywordsListInputSchema = Contracts.KeywordListInputSchema;
export type KeywordsListInput = z.input<typeof KeywordsListInputSchema>;
export const KeywordsListOutputSchema = Contracts.KeywordListResultSchema;
export type KeywordsListOutput = z.output<typeof KeywordsListOutputSchema>;

export const KeywordsGetInputSchema = Contracts.KeywordIdInputSchema;
export type KeywordsGetInput = z.input<typeof KeywordsGetInputSchema>;
export const KeywordsGetOutputSchema = Contracts.KeywordDetailSchema;
export type KeywordsGetOutput = z.output<typeof KeywordsGetOutputSchema>;

export const KeywordsGetProductKeywordsInputSchema = Contracts.ProductKeywordsInputSchema;
export type KeywordsGetProductKeywordsInput = z.input<typeof KeywordsGetProductKeywordsInputSchema>;
export const KeywordsGetProductKeywordsOutputSchema = Contracts.ProductKeywordsResultSchema;
export type KeywordsGetProductKeywordsOutput = z.output<
  typeof KeywordsGetProductKeywordsOutputSchema
>;

export const KeywordsExtractProductKeywordsInputSchema = Contracts.KeywordExtractProductInputSchema;
export type KeywordsExtractProductKeywordsInput = z.input<
  typeof KeywordsExtractProductKeywordsInputSchema
>;
export const KeywordsExtractProductKeywordsOutputSchema = Contracts.ProductKeywordsResultSchema;
export type KeywordsExtractProductKeywordsOutput = z.output<
  typeof KeywordsExtractProductKeywordsOutputSchema
>;

export const KeywordsImportMetricsInputSchema = Contracts.KeywordMetricImportRequestSchema;
export type KeywordsImportMetricsInput = z.input<typeof KeywordsImportMetricsInputSchema>;
export const KeywordsImportMetricsOutputSchema = Contracts.KeywordMetricImportResultSchema;
export type KeywordsImportMetricsOutput = z.output<typeof KeywordsImportMetricsOutputSchema>;

export const SocialListPostsInputSchema = Contracts.SocialPostsListInputSchema;
export type SocialListPostsInput = z.input<typeof SocialListPostsInputSchema>;
export const SocialListPostsOutputSchema = Contracts.SocialPostsListResultSchema;
export type SocialListPostsOutput = z.output<typeof SocialListPostsOutputSchema>;

export const SocialStartCaptureInputSchema = Contracts.SocialStartCaptureInputSchema;
export type SocialStartCaptureInput = z.input<typeof SocialStartCaptureInputSchema>;
export const SocialStartCaptureOutputSchema = Contracts.SocialCaptureRunSummarySchema;
export type SocialStartCaptureOutput = z.output<typeof SocialStartCaptureOutputSchema>;

export const SocialStartSessionInputSchema = Contracts.SocialStartCaptureSessionInputSchema;
export type SocialStartSessionInput = z.input<typeof SocialStartSessionInputSchema>;
export const SocialStartSessionOutputSchema = Contracts.SocialStartCaptureSessionResultSchema;
export type SocialStartSessionOutput = z.output<typeof SocialStartSessionOutputSchema>;

export const SocialCancelCaptureInputSchema = z.object({ runId: Contracts.IdSchema });
export type SocialCancelCaptureInput = z.input<typeof SocialCancelCaptureInputSchema>;
export const SocialCancelCaptureOutputSchema = Contracts.SocialCaptureRunSummarySchema;
export type SocialCancelCaptureOutput = z.output<typeof SocialCancelCaptureOutputSchema>;

export const SocialGetCaptureInputSchema = z.object({
  runId: Contracts.IdSchema,
  postLimit: Contracts.PositiveIntSchema.optional(),
  commentLimit: Contracts.PositiveIntSchema.optional(),
});
export type SocialGetCaptureInput = z.input<typeof SocialGetCaptureInputSchema>;
export const SocialGetCaptureOutputSchema = Contracts.SocialCaptureRunDetailSchema;
export type SocialGetCaptureOutput = z.output<typeof SocialGetCaptureOutputSchema>;

export const SocialListCapturesInputSchema = z.object({
  limit: Contracts.PositiveIntSchema.optional(),
  status: Contracts.SocialCaptureRunStatusSchema.optional(),
});
export type SocialListCapturesInput = z.input<typeof SocialListCapturesInputSchema>;
export const SocialListCapturesOutputSchema = z.object({
  runs: z.array(Contracts.SocialCaptureRunSummarySchema),
  truncated: z.boolean(),
});
export type SocialListCapturesOutput = z.output<typeof SocialListCapturesOutputSchema>;

export const SocialListCommentsInputSchema = z.object({
  postId: Contracts.IdSchema,
  limit: Contracts.PositiveIntSchema.optional(),
});
export type SocialListCommentsInput = z.input<typeof SocialListCommentsInputSchema>;
export const SocialListCommentsOutputSchema = z.object({
  comments: z.array(Contracts.SocialCommentSummarySchema),
  truncated: z.boolean(),
});
export type SocialListCommentsOutput = z.output<typeof SocialListCommentsOutputSchema>;

export const EvidenceGetInputSchema = z.object({ evidenceId: Contracts.IdSchema });
export type EvidenceGetInput = z.input<typeof EvidenceGetInputSchema>;
export const EvidenceGetOutputSchema = Contracts.EvidenceSchema;
export type EvidenceGetOutput = z.output<typeof EvidenceGetOutputSchema>;

export const ResearchCreateInputSchema = Contracts.ResearchTaskInputSchema;
export type ResearchCreateInput = z.input<typeof ResearchCreateInputSchema>;
export const ResearchCreateOutputSchema = Contracts.ResearchTaskSchema;
export type ResearchCreateOutput = z.output<typeof ResearchCreateOutputSchema>;

export const ResearchCollectReviewsInputSchema = z.object({
  productId: Contracts.IdSchema,
  listingId: Contracts.IdSchema,
});
export type ResearchCollectReviewsInput = z.input<typeof ResearchCollectReviewsInputSchema>;
export const ResearchCollectReviewsOutputSchema = Contracts.ResearchTaskSchema;
export type ResearchCollectReviewsOutput = z.output<typeof ResearchCollectReviewsOutputSchema>;

export const ResearchListInputSchema = Contracts.ResearchListInputSchema;
export type ResearchListInput = z.input<typeof ResearchListInputSchema>;
export const ResearchListOutputSchema = z.array(Contracts.ResearchTaskSchema);
export type ResearchListOutput = z.output<typeof ResearchListOutputSchema>;

export const ResearchGetInputSchema = Contracts.ResearchIdInputSchema;
export type ResearchGetInput = z.input<typeof ResearchGetInputSchema>;
export const ResearchGetOutputSchema = Contracts.ResearchTaskDetailSchema;
export type ResearchGetOutput = z.output<typeof ResearchGetOutputSchema>;

export const ResearchGetSummaryInputSchema = z.object({ sessionId: Contracts.IdSchema });
export type ResearchGetSummaryInput = z.input<typeof ResearchGetSummaryInputSchema>;
export const ResearchGetSummaryOutputSchema = z
  .object({
    research: Contracts.ResearchRunSchema,
    context: Contracts.ResearchContextSchema,
  })
  .optional();
export type ResearchGetSummaryOutput = z.output<typeof ResearchGetSummaryOutputSchema>;

export const ResearchStartInputSchema = Contracts.ResearchIdInputSchema;
export type ResearchStartInput = z.input<typeof ResearchStartInputSchema>;
export const ResearchStartOutputSchema = Contracts.ResearchTaskSchema;
export type ResearchStartOutput = z.output<typeof ResearchStartOutputSchema>;

export const ResearchPauseInputSchema = Contracts.ResearchIdInputSchema;
export type ResearchPauseInput = z.input<typeof ResearchPauseInputSchema>;
export const ResearchPauseOutputSchema = Contracts.ResearchTaskSchema;
export type ResearchPauseOutput = z.output<typeof ResearchPauseOutputSchema>;

export const ResearchResumeInputSchema = Contracts.ResearchIdInputSchema;
export type ResearchResumeInput = z.input<typeof ResearchResumeInputSchema>;
export const ResearchResumeOutputSchema = Contracts.ResearchTaskSchema;
export type ResearchResumeOutput = z.output<typeof ResearchResumeOutputSchema>;

export const ResearchCancelInputSchema = Contracts.ResearchIdInputSchema;
export type ResearchCancelInput = z.input<typeof ResearchCancelInputSchema>;
export const ResearchCancelOutputSchema = Contracts.ResearchTaskSchema;
export type ResearchCancelOutput = z.output<typeof ResearchCancelOutputSchema>;

export const ResearchRetryInputSchema = Contracts.ResearchRetryInputSchema;
export type ResearchRetryInput = z.input<typeof ResearchRetryInputSchema>;
export const ResearchRetryOutputSchema = Contracts.ResearchTaskSchema;
export type ResearchRetryOutput = z.output<typeof ResearchRetryOutputSchema>;

export const ResearchRerunStepInputSchema = Contracts.ResearchRerunStepInputSchema;
export type ResearchRerunStepInput = z.input<typeof ResearchRerunStepInputSchema>;
export const ResearchRerunStepOutputSchema = Contracts.ResearchTaskStepSchema;
export type ResearchRerunStepOutput = z.output<typeof ResearchRerunStepOutputSchema>;

export const ResearchPlanInputSchema = Contracts.ResearchPlanInputSchema;
export type ResearchPlanInput = z.input<typeof ResearchPlanInputSchema>;
export const ResearchPlanOutputSchema = Contracts.AgentPlanSchema;
export type ResearchPlanOutput = z.output<typeof ResearchPlanOutputSchema>;

export const ResearchUpdateInputSchema = Contracts.ResearchUpdateInputSchema;
export type ResearchUpdateInput = z.input<typeof ResearchUpdateInputSchema>;
export const ResearchUpdateOutputSchema = Contracts.ResearchTaskSchema;
export type ResearchUpdateOutput = z.output<typeof ResearchUpdateOutputSchema>;

export const ResearchUpdateObjectiveInputSchema = z.object({
  sessionId: Contracts.IdSchema,
  objective: z.string().min(1),
});
export type ResearchUpdateObjectiveInput = z.input<typeof ResearchUpdateObjectiveInputSchema>;
export const ResearchUpdateObjectiveOutputSchema = Contracts.ResearchRunSchema.optional();
export type ResearchUpdateObjectiveOutput = z.output<typeof ResearchUpdateObjectiveOutputSchema>;

export const ResearchDeleteInputSchema = Contracts.ResearchIdInputSchema;
export type ResearchDeleteInput = z.input<typeof ResearchDeleteInputSchema>;
export const ResearchDeleteOutputSchema = z.object({ deleted: z.boolean() });
export type ResearchDeleteOutput = z.output<typeof ResearchDeleteOutputSchema>;

export const OpportunitiesListInputSchema = Contracts.OpportunityListInputSchema;
export type OpportunitiesListInput = z.input<typeof OpportunitiesListInputSchema>;
export const OpportunitiesListOutputSchema = z.array(Contracts.OpportunitySchema);
export type OpportunitiesListOutput = z.output<typeof OpportunitiesListOutputSchema>;

export const OpportunitiesGetInputSchema = Contracts.OpportunityIdInputSchema;
export type OpportunitiesGetInput = z.input<typeof OpportunitiesGetInputSchema>;
export const OpportunitiesGetOutputSchema = Contracts.OpportunityDetailSchema;
export type OpportunitiesGetOutput = z.output<typeof OpportunitiesGetOutputSchema>;

export const OpportunitiesRecomputeScoreInputSchema = Contracts.OpportunityIdInputSchema;
export type OpportunitiesRecomputeScoreInput = z.input<
  typeof OpportunitiesRecomputeScoreInputSchema
>;
export const OpportunitiesRecomputeScoreOutputSchema = Contracts.OpportunityDetailSchema;
export type OpportunitiesRecomputeScoreOutput = z.output<
  typeof OpportunitiesRecomputeScoreOutputSchema
>;

export const DiscoveryGetNichesInputSchema = z.undefined();
export type DiscoveryGetNichesInput = z.input<typeof DiscoveryGetNichesInputSchema>;
export const DiscoveryGetNichesOutputSchema = z.array(Contracts.NicheSummarySchema);
export type DiscoveryGetNichesOutput = z.output<typeof DiscoveryGetNichesOutputSchema>;

export const DiscoveryDiscoverNichesInputSchema = Contracts.DiscoveryRunInputSchema;
export type DiscoveryDiscoverNichesInput = z.input<typeof DiscoveryDiscoverNichesInputSchema>;
export const DiscoveryDiscoverNichesOutputSchema = Contracts.DiscoveryRunResultSchema;
export type DiscoveryDiscoverNichesOutput = z.output<typeof DiscoveryDiscoverNichesOutputSchema>;

export const DiscoveryGetLastRunInputSchema = z.undefined();
export type DiscoveryGetLastRunInput = z.input<typeof DiscoveryGetLastRunInputSchema>;
export const DiscoveryGetLastRunOutputSchema = Contracts.DiscoveryRunSummarySchema.nullable();
export type DiscoveryGetLastRunOutput = z.output<typeof DiscoveryGetLastRunOutputSchema>;

export const MarketGetOverviewInputSchema = Contracts.MarketIdInputSchema;
export type MarketGetOverviewInput = z.input<typeof MarketGetOverviewInputSchema>;
export const MarketGetOverviewOutputSchema = Contracts.MarketOverviewSchema;
export type MarketGetOverviewOutput = z.output<typeof MarketGetOverviewOutputSchema>;

export const MarketGetTrendsInputSchema = Contracts.MarketTrendsInputSchema;
export type MarketGetTrendsInput = z.input<typeof MarketGetTrendsInputSchema>;
export const MarketGetTrendsOutputSchema = z.array(Contracts.TrendObservationSchema);
export type MarketGetTrendsOutput = z.output<typeof MarketGetTrendsOutputSchema>;

export const TrendsImportInputSchema = Contracts.TrendImportRequestSchema;
export type TrendsImportInput = z.input<typeof TrendsImportInputSchema>;
export const TrendsImportOutputSchema = Contracts.TrendImportResultSchema;
export type TrendsImportOutput = z.output<typeof TrendsImportOutputSchema>;

export const TrendsGetMarketViewInputSchema = Contracts.TrendMarketViewInputSchema;
export type TrendsGetMarketViewInput = z.input<typeof TrendsGetMarketViewInputSchema>;
export const TrendsGetMarketViewOutputSchema = Contracts.TrendMarketViewSchema;
export type TrendsGetMarketViewOutput = z.output<typeof TrendsGetMarketViewOutputSchema>;

export const TrendsGetListingViewInputSchema = Contracts.TrendListingViewInputSchema;
export type TrendsGetListingViewInput = z.input<typeof TrendsGetListingViewInputSchema>;
export const TrendsGetListingViewOutputSchema = Contracts.TrendListingViewResultSchema;
export type TrendsGetListingViewOutput = z.output<typeof TrendsGetListingViewOutputSchema>;

export const TrendsListSourcesInputSchema = z.undefined();
export type TrendsListSourcesInput = z.input<typeof TrendsListSourcesInputSchema>;
export const TrendsListSourcesOutputSchema = z.array(Contracts.TrendSourceDescriptorSchema);
export type TrendsListSourcesOutput = z.output<typeof TrendsListSourcesOutputSchema>;

export const MarketGetCompetitionInputSchema = Contracts.CompetitionAnalysisInputSchema;
export type MarketGetCompetitionInput = z.input<typeof MarketGetCompetitionInputSchema>;
export const MarketGetCompetitionOutputSchema = Contracts.CompetitionAnalysisSchema;
export type MarketGetCompetitionOutput = z.output<typeof MarketGetCompetitionOutputSchema>;

export const MarketGetCustomerInputSchema = Contracts.CustomerAnalysisInputSchema;
export type MarketGetCustomerInput = z.input<typeof MarketGetCustomerInputSchema>;
export const MarketGetCustomerOutputSchema = Contracts.CustomerAnalysisSchema;
export type MarketGetCustomerOutput = z.output<typeof MarketGetCustomerOutputSchema>;

export const ProfitCalculateInputSchema = Contracts.ProfitCalculationInputSchema;
export type ProfitCalculateInput = z.input<typeof ProfitCalculateInputSchema>;
export const ProfitCalculateOutputSchema = Contracts.ProfitCalculationResultSchema;
export type ProfitCalculateOutput = z.output<typeof ProfitCalculateOutputSchema>;

export const ProfitCalculatePaybackInputSchema = Contracts.ProfitPaybackInputSchema;
export type ProfitCalculatePaybackInput = z.input<typeof ProfitCalculatePaybackInputSchema>;
export const ProfitCalculatePaybackOutputSchema = Contracts.ProfitPaybackResultSchema;
export type ProfitCalculatePaybackOutput = z.output<typeof ProfitCalculatePaybackOutputSchema>;

export const ProfitSimulateInputSchema = Contracts.ProfitSimulationInputSchema;
export type ProfitSimulateInput = z.input<typeof ProfitSimulateInputSchema>;
export const ProfitSimulateOutputSchema = z.array(Contracts.ProfitSimulationResultSchema);
export type ProfitSimulateOutput = z.output<typeof ProfitSimulateOutputSchema>;

export const ProfitSaveScenarioInputSchema = Contracts.ProfitSaveScenarioInputSchema;
export type ProfitSaveScenarioInput = z.input<typeof ProfitSaveScenarioInputSchema>;
export const ProfitSaveScenarioOutputSchema = Contracts.ProfitScenarioSchema;
export type ProfitSaveScenarioOutput = z.output<typeof ProfitSaveScenarioOutputSchema>;

export const ProfitListScenariosInputSchema = z.object({
  limit: Contracts.PositiveIntSchema.optional(),
  offset: Contracts.NonNegativeIntSchema.optional(),
  productId: Contracts.IdSchema.optional(),
});
export type ProfitListScenariosInput = z.input<typeof ProfitListScenariosInputSchema>;
export const ProfitListScenariosOutputSchema = z.array(Contracts.ProfitScenarioSchema);
export type ProfitListScenariosOutput = z.output<typeof ProfitListScenariosOutputSchema>;

export const ProfitDeleteScenarioInputSchema = Contracts.ProfitScenarioIdInputSchema;
export type ProfitDeleteScenarioInput = z.input<typeof ProfitDeleteScenarioInputSchema>;
export const ProfitDeleteScenarioOutputSchema = z.object({ deleted: z.boolean() });
export type ProfitDeleteScenarioOutput = z.output<typeof ProfitDeleteScenarioOutputSchema>;

export const TrackingListInputSchema = Contracts.TrackingListInputSchema;
export type TrackingListInput = z.input<typeof TrackingListInputSchema>;
export const TrackingListOutputSchema = Contracts.TrackingListResultSchema;
export type TrackingListOutput = z.output<typeof TrackingListOutputSchema>;

export const TrackingUpdateSettingsInputSchema = Contracts.TrackingUpdateSettingsInputSchema;
export type TrackingUpdateSettingsInput = z.input<typeof TrackingUpdateSettingsInputSchema>;
export const TrackingUpdateSettingsOutputSchema = Contracts.TrackedProductSchema;
export type TrackingUpdateSettingsOutput = z.output<typeof TrackingUpdateSettingsOutputSchema>;

export const TrackingRefreshInputSchema = Contracts.TrackingRefreshInputSchema;
export type TrackingRefreshInput = z.input<typeof TrackingRefreshInputSchema>;
export const TrackingRefreshOutputSchema = Contracts.TrackingRefreshResultSchema;
export type TrackingRefreshOutput = z.output<typeof TrackingRefreshOutputSchema>;

export const SellersGetInputSchema = z.object({ sellerId: Contracts.IdSchema });
export type SellersGetInput = z.input<typeof SellersGetInputSchema>;
export const SellersGetOutputSchema = Contracts.SellerDetailSchema;
export type SellersGetOutput = z.output<typeof SellersGetOutputSchema>;

export const SourcingListSuppliersInputSchema = Contracts.SourcingListSuppliersInputSchema;
export type SourcingListSuppliersInput = z.input<typeof SourcingListSuppliersInputSchema>;
export const SourcingListSuppliersOutputSchema = z.array(Contracts.SupplierSchema);
export type SourcingListSuppliersOutput = z.output<typeof SourcingListSuppliersOutputSchema>;

export const SourcingGetQuotesInputSchema = Contracts.SourcingGetQuotesInputSchema;
export type SourcingGetQuotesInput = z.input<typeof SourcingGetQuotesInputSchema>;
export const SourcingGetQuotesOutputSchema = z.array(Contracts.SupplierQuoteSchema);
export type SourcingGetQuotesOutput = z.output<typeof SourcingGetQuotesOutputSchema>;

export const SourcingSaveSupplierInputSchema = Contracts.SupplierUpsertSchema;
export type SourcingSaveSupplierInput = z.input<typeof SourcingSaveSupplierInputSchema>;
export const SourcingSaveSupplierOutputSchema = Contracts.SupplierSchema;
export type SourcingSaveSupplierOutput = z.output<typeof SourcingSaveSupplierOutputSchema>;

export const SourcingDeleteSupplierInputSchema = z.object({ id: Contracts.IdSchema });
export type SourcingDeleteSupplierInput = z.input<typeof SourcingDeleteSupplierInputSchema>;
export const SourcingDeleteSupplierOutputSchema = z.object({ deleted: z.boolean() });
export type SourcingDeleteSupplierOutput = z.output<typeof SourcingDeleteSupplierOutputSchema>;

export const SourcingSaveQuoteInputSchema = Contracts.SupplierQuoteUpsertSchema;
export type SourcingSaveQuoteInput = z.input<typeof SourcingSaveQuoteInputSchema>;
export const SourcingSaveQuoteOutputSchema = Contracts.SupplierQuoteSchema;
export type SourcingSaveQuoteOutput = z.output<typeof SourcingSaveQuoteOutputSchema>;

export const SourcingDeleteQuoteInputSchema = z.object({ id: Contracts.IdSchema });
export type SourcingDeleteQuoteInput = z.input<typeof SourcingDeleteQuoteInputSchema>;
export const SourcingDeleteQuoteOutputSchema = z.object({ deleted: z.boolean() });
export type SourcingDeleteQuoteOutput = z.output<typeof SourcingDeleteQuoteOutputSchema>;

export const ReportsListInputSchema = Contracts.ReportsListInputSchema;
export type ReportsListInput = z.input<typeof ReportsListInputSchema>;
export const ReportsListOutputSchema = z.array(Contracts.ResearchReportSchema);
export type ReportsListOutput = z.output<typeof ReportsListOutputSchema>;

export const ReportsExportInputSchema = Contracts.ReportsExportInputSchema;
export type ReportsExportInput = z.input<typeof ReportsExportInputSchema>;
export const ReportsExportOutputSchema = Contracts.ResearchReportSchema;
export type ReportsExportOutput = z.output<typeof ReportsExportOutputSchema>;

export const ReportsGenerateForProductInputSchema = Contracts.ReportsGenerateForProductInputSchema;
export type ReportsGenerateForProductInput = z.input<typeof ReportsGenerateForProductInputSchema>;
export const ReportsGenerateForProductOutputSchema = Contracts.ResearchReportSchema;
export type ReportsGenerateForProductOutput = z.output<
  typeof ReportsGenerateForProductOutputSchema
>;

export const ReportsDeleteInputSchema = Contracts.ReportsIdInputSchema;
export type ReportsDeleteInput = z.input<typeof ReportsDeleteInputSchema>;
export const ReportsDeleteOutputSchema = z.object({ deleted: z.boolean() });
export type ReportsDeleteOutput = z.output<typeof ReportsDeleteOutputSchema>;

export const ReportsOpenInputSchema = Contracts.ReportsIdInputSchema;
export type ReportsOpenInput = z.input<typeof ReportsOpenInputSchema>;
export const ReportsOpenOutputSchema = z.object({ opened: z.boolean() });
export type ReportsOpenOutput = z.output<typeof ReportsOpenOutputSchema>;

export const AiListProvidersInputSchema = z.undefined();
export type AiListProvidersInput = z.input<typeof AiListProvidersInputSchema>;
export const AiListProvidersOutputSchema = z.array(Contracts.AiProviderSchema);
export type AiListProvidersOutput = z.output<typeof AiListProvidersOutputSchema>;

export const AiSaveProviderInputSchema = Contracts.AiProviderUpsertSchema;
export type AiSaveProviderInput = z.input<typeof AiSaveProviderInputSchema>;
export const AiSaveProviderOutputSchema = Contracts.AiProviderSchema;
export type AiSaveProviderOutput = z.output<typeof AiSaveProviderOutputSchema>;

export const AiDeleteProviderInputSchema = Contracts.AiProviderIdInputSchema;
export type AiDeleteProviderInput = z.input<typeof AiDeleteProviderInputSchema>;
export const AiDeleteProviderOutputSchema = z.object({ deleted: z.boolean() });
export type AiDeleteProviderOutput = z.output<typeof AiDeleteProviderOutputSchema>;

export const AiTestProviderInputSchema = Contracts.AiTestProviderInputSchema;
export type AiTestProviderInput = z.input<typeof AiTestProviderInputSchema>;
export const AiTestProviderOutputSchema = Contracts.AiTestProviderResultSchema;
export type AiTestProviderOutput = z.output<typeof AiTestProviderOutputSchema>;

export const AiChatInputSchema = Contracts.AiChatInputSchema;
export type AiChatInput = z.input<typeof AiChatInputSchema>;
export const AiChatOutputSchema = Contracts.AiChatResultSchema;
export type AiChatOutput = z.output<typeof AiChatOutputSchema>;

export const SkillsListInputSchema = z.undefined();
export type SkillsListInput = z.input<typeof SkillsListInputSchema>;
export const SkillsListOutputSchema = z.array(Contracts.SkillSchema);
export type SkillsListOutput = z.output<typeof SkillsListOutputSchema>;

export const SkillsRefreshInputSchema = z.undefined();
export type SkillsRefreshInput = z.input<typeof SkillsRefreshInputSchema>;
export const SkillsRefreshOutputSchema = z.array(Contracts.SkillSchema);
export type SkillsRefreshOutput = z.output<typeof SkillsRefreshOutputSchema>;

export const SkillsGetInputSchema = z.object({ id: z.string().min(1) });
export type SkillsGetInput = z.input<typeof SkillsGetInputSchema>;
export const SkillsGetOutputSchema = Contracts.SkillSchema;
export type SkillsGetOutput = z.output<typeof SkillsGetOutputSchema>;

export const SkillsSetEnabledInputSchema = z.object({
  id: z.string().min(1),
  enabled: z.boolean(),
});
export type SkillsSetEnabledInput = z.input<typeof SkillsSetEnabledInputSchema>;
export const SkillsSetEnabledOutputSchema = z.undefined();
export type SkillsSetEnabledOutput = z.output<typeof SkillsSetEnabledOutputSchema>;

export const SkillsGetSettingsInputSchema = z.undefined();
export type SkillsGetSettingsInput = z.input<typeof SkillsGetSettingsInputSchema>;
export const SkillsGetSettingsOutputSchema = z.object({
  scanGlobal: z.boolean(),
  roots: z.array(z.string()),
});
export type SkillsGetSettingsOutput = z.output<typeof SkillsGetSettingsOutputSchema>;

export const SkillsSetScanGlobalInputSchema = z.object({ enabled: z.boolean() });
export type SkillsSetScanGlobalInput = z.input<typeof SkillsSetScanGlobalInputSchema>;
export const SkillsSetScanGlobalOutputSchema = z.undefined();
export type SkillsSetScanGlobalOutput = z.output<typeof SkillsSetScanGlobalOutputSchema>;

export const SkillsSetRootsInputSchema = z.object({ roots: z.array(z.string().min(1)) });
export type SkillsSetRootsInput = z.input<typeof SkillsSetRootsInputSchema>;
export const SkillsSetRootsOutputSchema = z.undefined();
export type SkillsSetRootsOutput = z.output<typeof SkillsSetRootsOutputSchema>;

export const McpListServersInputSchema = z.undefined();
export type McpListServersInput = z.input<typeof McpListServersInputSchema>;
export const McpListServersOutputSchema = z.array(Contracts.McpServerSummarySchema);
export type McpListServersOutput = z.output<typeof McpListServersOutputSchema>;

export const McpSaveServerInputSchema = Contracts.McpServerUpsertSchema;
export type McpSaveServerInput = z.input<typeof McpSaveServerInputSchema>;
export const McpSaveServerOutputSchema = Contracts.McpServerSummarySchema;
export type McpSaveServerOutput = z.output<typeof McpSaveServerOutputSchema>;

export const McpDeleteServerInputSchema = z.object({ id: Contracts.IdSchema });
export type McpDeleteServerInput = z.input<typeof McpDeleteServerInputSchema>;
export const McpDeleteServerOutputSchema = z.object({ deleted: z.boolean() });
export type McpDeleteServerOutput = z.output<typeof McpDeleteServerOutputSchema>;

export const McpImportServersInputSchema = z.object({ document: z.unknown() });
export type McpImportServersInput = z.input<typeof McpImportServersInputSchema>;
export const McpImportServersOutputSchema = Contracts.McpImportResultSchema;
export type McpImportServersOutput = z.output<typeof McpImportServersOutputSchema>;

export const McpExportServersInputSchema = z.undefined();
export type McpExportServersInput = z.input<typeof McpExportServersInputSchema>;
export const McpExportServersOutputSchema = z.unknown();
export type McpExportServersOutput = z.output<typeof McpExportServersOutputSchema>;

export const McpTestServerInputSchema = z.object({ id: Contracts.IdSchema });
export type McpTestServerInput = z.input<typeof McpTestServerInputSchema>;
export const McpTestServerOutputSchema = Contracts.McpTestResultSchema;
export type McpTestServerOutput = z.output<typeof McpTestServerOutputSchema>;

export const McpListToolsInputSchema = z.undefined();
export type McpListToolsInput = z.input<typeof McpListToolsInputSchema>;
export const McpListToolsOutputSchema = z.array(Contracts.McpToolSchema);
export type McpListToolsOutput = z.output<typeof McpListToolsOutputSchema>;

export const McpSetToolExposedInputSchema = z.object({
  serverId: Contracts.IdSchema,
  toolName: z.string().min(1),
  exposed: z.boolean(),
});
export type McpSetToolExposedInput = z.input<typeof McpSetToolExposedInputSchema>;
export const McpSetToolExposedOutputSchema = z.undefined();
export type McpSetToolExposedOutput = z.output<typeof McpSetToolExposedOutputSchema>;

export const AgentChatStartInputSchema = Contracts.AgentChatStartInputSchema;
export type AgentChatStartInput = z.input<typeof AgentChatStartInputSchema>;
export const AgentChatStartOutputSchema = z.object({ runId: Contracts.IdSchema });
export type AgentChatStartOutput = z.output<typeof AgentChatStartOutputSchema>;

export const AgentChatCancelInputSchema = Contracts.AgentChatCancelInputSchema;
export type AgentChatCancelInput = z.input<typeof AgentChatCancelInputSchema>;
export const AgentChatCancelOutputSchema = z.object({ cancelled: z.boolean() });
export type AgentChatCancelOutput = z.output<typeof AgentChatCancelOutputSchema>;

export const AgentChatReconnectInputSchema = Contracts.AgentChatReconnectInputSchema;
export type AgentChatReconnectInput = z.input<typeof AgentChatReconnectInputSchema>;
export const AgentChatReconnectOutputSchema = Contracts.AgentChatReconnectOutputSchema;
export type AgentChatReconnectOutput = z.output<typeof AgentChatReconnectOutputSchema>;

export const AgentListSessionsInputSchema = z.undefined();
export type AgentListSessionsInput = z.input<typeof AgentListSessionsInputSchema>;
export const AgentListSessionsOutputSchema = z.array(Contracts.AgentSessionSchema);
export type AgentListSessionsOutput = z.output<typeof AgentListSessionsOutputSchema>;

export const AgentGetSessionInputSchema = Contracts.AgentSessionIdInputSchema;
export type AgentGetSessionInput = z.input<typeof AgentGetSessionInputSchema>;
export const AgentGetSessionOutputSchema = Contracts.AgentGetSessionOutputSchema.optional();
export type AgentGetSessionOutput = z.output<typeof AgentGetSessionOutputSchema>;

export const AgentUpdateSessionInputSchema = Contracts.AgentSessionUpdateInputSchema;
export type AgentUpdateSessionInput = z.input<typeof AgentUpdateSessionInputSchema>;
export const AgentUpdateSessionOutputSchema = Contracts.AgentSessionSchema;
export type AgentUpdateSessionOutput = z.output<typeof AgentUpdateSessionOutputSchema>;

export const AgentDeleteSessionInputSchema = Contracts.AgentSessionIdInputSchema;
export type AgentDeleteSessionInput = z.input<typeof AgentDeleteSessionInputSchema>;
export const AgentDeleteSessionOutputSchema = z.object({ deleted: z.boolean() });
export type AgentDeleteSessionOutput = z.output<typeof AgentDeleteSessionOutputSchema>;

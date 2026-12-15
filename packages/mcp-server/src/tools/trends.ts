import type { PersistNicheDraft, PersistOpportunityDraft } from '@product-scout/core';
import { newId } from '@product-scout/shared';
import { z } from 'zod';

import type { McpServices } from '../services.ts';
import { defineTool, type McpToolDefinition } from '../tool-registry.ts';
import {
  clampLimit,
  listingEvidenceIds,
  recordArtifact,
  resultSchema,
  unsupported,
  uniqueStrings,
} from './helpers.ts';

const analysisSchema = z.record(z.string(), z.unknown());

const evidenceReferenceSchema = z.object({
  evidenceId: z.string().min(1),
  fieldPath: z.string().optional(),
  confidence: z.number().optional(),
});

/**
 * Run markets when the research run is resolvable, otherwise an empty scope.
 * Discovery tools carry no market of their own, so an unresolved or
 * market-less run must leave keywords global rather than invent a market.
 */
function researchMarkets(services: McpServices, researchId: string): string[] {
  try {
    return [...services.runs.getContext(researchId).research.markets];
  } catch {
    // A missing or foreign run is reported by persistOpportunities itself.
    return [];
  }
}

export function trendTools(services: McpServices): McpToolDefinition[] {
  return [
    defineTool({
      name: 'search_trend_keywords',
      description:
        'Search external keyword-trend sources for a seed term. Returns unsupported when no trend provider is configured; no search volume is synthesized.',
      mutates: false,
      input: z.object({
        query: z.string().min(1),
        market: z.string().optional(),
        limit: z.number().int().positive().max(100).optional(),
        researchId: z.string().min(1).optional(),
      }),
      output: resultSchema({ keywords: z.array(analysisSchema) }),
      handler: async (input) => {
        const scope = {
          query: input.query,
          ...(input.market === undefined ? {} : { market: input.market }),
        };
        const search = services.trends?.searchKeywords;
        if (search === undefined) {
          const output = {
            ...unsupported([
              'keyword trend provider is not wired',
              'no keyword search-volume series was read or synthesized',
            ]),
            keywords: [],
          };
          await recordArtifact(
            services,
            input.researchId,
            'search_trend_keywords',
            'trend',
            scope,
            output,
          );
          return output;
        }
        const result = await search({
          query: input.query,
          ...(input.market === undefined ? {} : { market: input.market }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        });
        const keywords = result.data ?? [];
        const status =
          result.status === 'ok'
            ? ('ok' as const)
            : result.status === 'unavailable'
              ? ('unsupported' as const)
              : ('not_found' as const);
        const warnings = [...(result.warnings ?? [])];
        if (status !== 'ok' && warnings.length === 0) {
          warnings.push(
            status === 'unsupported'
              ? 'keyword trend provider is unavailable'
              : 'keyword trend provider failed to return results',
          );
        }
        const evidenceIds = uniqueStrings(
          keywords.flatMap((entry) =>
            entry.observations.map((observation) => observation.evidenceId),
          ),
        );
        const output = {
          status,
          warnings,
          evidenceIds,
          keywords,
        };
        await recordArtifact(
          services,
          input.researchId,
          'search_trend_keywords',
          'trend',
          scope,
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'get_keyword_trends',
      description:
        'Load persisted historical search-interest points for a keyword. Returns insufficient_data when no evidence-backed observations exist; never synthesizes trend points.',
      mutates: false,
      input: z.object({
        keyword: z.string().min(1),
        market: z.string().optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        researchId: z.string().min(1).optional(),
      }),
      output: resultSchema({
        keyword: analysisSchema.optional(),
        observations: z.array(analysisSchema),
        trendPoints: z.array(analysisSchema),
        sources: z.array(analysisSchema),
        directions: z.array(analysisSchema),
        consensus: analysisSchema,
      }),
      handler: async (input) => {
        const scope = {
          keyword: input.keyword,
          ...(input.market === undefined ? {} : { market: input.market }),
          ...(input.from === undefined ? {} : { from: input.from }),
          ...(input.to === undefined ? {} : { to: input.to }),
        };
        const trends = services.trends;
        if (trends === undefined) {
          const output = {
            ...unsupported([
              'keyword trend observation store is not exposed as an MCP application service',
              'no trend points were read or synthesized',
            ]),
            observations: [],
            trendPoints: [],
            sources: [],
            directions: [],
            consensus: {
              keywordId: 'unknown',
              keyword: input.keyword,
              direction: 'unknown' as const,
              agreement: 'insufficient_data' as const,
              sourceCount: 0,
              signals: [],
              warnings: [
                'keyword trend observation store is not exposed as an MCP application service',
              ],
              evidenceIds: [],
            },
          };
          await recordArtifact(
            services,
            input.researchId,
            'get_keyword_trends',
            'trend',
            scope,
            output,
          );
          return output;
        }
        const result = trends.getKeywordTrends({
          keyword: input.keyword,
          ...(input.market === undefined ? {} : { marketId: input.market }),
          ...(input.from === undefined ? {} : { from: input.from }),
          ...(input.to === undefined ? {} : { to: input.to }),
        });
        const observations = result.observations;
        const trendPoints = result.trendPoints;
        const hasData = observations.length > 0 || trendPoints.length > 0;
        const output = {
          status: hasData ? ('ok' as const) : ('insufficient_data' as const),
          warnings: hasData ? [] : ['no persisted trend observations for keyword'],
          evidenceIds: uniqueStrings([
            ...observations.map((row) => row.evidenceId),
            ...trendPoints.map((row) => row.evidenceId),
          ]),
          ...(result.keyword === undefined ? {} : { keyword: result.keyword }),
          observations,
          trendPoints,
          sources: result.sources,
          directions: result.directions,
          consensus: result.consensus,
        };
        await recordArtifact(
          services,
          input.researchId,
          'get_keyword_trends',
          'trend',
          scope,
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'analyze_seasonality',
      description:
        'Compute a monthly seasonality index from at least twelve months of persisted keyword observations. Returns insufficient_data when fewer months are observed; never fabricates a seasonal shape.',
      mutates: false,
      input: z.object({
        keyword: z.string().min(1),
        market: z.string().optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        sourceId: z.string().min(1).optional(),
        researchId: z.string().min(1).optional(),
      }),
      output: resultSchema({ result: analysisSchema.optional() }),
      handler: async (input) => {
        const scope = {
          keyword: input.keyword,
          ...(input.market === undefined ? {} : { market: input.market }),
          ...(input.from === undefined ? {} : { from: input.from }),
          ...(input.to === undefined ? {} : { to: input.to }),
          ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
        };
        const trends = services.trends;
        if (trends === undefined) {
          const output = unsupported([
            'seasonality needs a keyword observation series, but no trend service is wired',
            'no seasonal index was computed',
          ]);
          await recordArtifact(
            services,
            input.researchId,
            'analyze_seasonality',
            'trend',
            scope,
            output,
          );
          return output;
        }
        const report = trends.getSeasonality({
          keyword: input.keyword,
          ...(input.market === undefined ? {} : { marketId: input.market }),
          ...(input.from === undefined ? {} : { from: input.from }),
          ...(input.to === undefined ? {} : { to: input.to }),
          ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
        });
        const output =
          report.status === 'ok' && report.result !== undefined
            ? {
                status: 'ok' as const,
                warnings: [...report.warnings],
                evidenceIds: uniqueStrings([...report.evidenceIds, ...report.result.evidenceIds]),
                result: report.result,
              }
            : {
                status: 'insufficient_data' as const,
                warnings:
                  report.warnings.length > 0
                    ? [...report.warnings]
                    : ['seasonality unavailable: insufficient_months'],
                evidenceIds: uniqueStrings(report.evidenceIds),
              };
        await recordArtifact(
          services,
          input.researchId,
          'analyze_seasonality',
          'trend',
          scope,
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'discover_emerging_niches',
      description:
        'Cluster persisted listings by title similarity and surface candidate niches with their observed listing evidence. When an explicit market is provided, injects persisted keyword and trend observations for that market to classify trend direction; without a market scope trend direction stays unknown.',
      mutates: false,
      input: z.object({
        query: z.string().min(1),
        market: z.string().min(1).optional(),
        limit: z.number().int().positive().max(200).optional(),
        minClusterSize: z.number().int().min(2).max(20).optional(),
        researchId: z.string().min(1).optional(),
      }),
      output: resultSchema({
        niches: z.array(
          z.object({
            nicheId: z.string().min(1),
            nicheName: z.string(),
            keywords: z.array(z.string()),
            relatedProducts: z.array(z.string()),
            trendDirection: z.enum(['rising', 'stable', 'declining', 'unknown']),
            opportunityHypothesis: z.string(),
            confidence: z.number(),
            demandSignals: z.array(evidenceReferenceSchema),
          }),
        ),
        opportunityIds: z.array(z.string().min(1)).optional(),
      }),
      handler: async (input) => {
        const limit = clampLimit(input.limit, 100, 200);
        const listings = services.listings.search(input.query, limit);
        if (listings.length === 0) {
          return {
            status: 'not_found' as const,
            warnings: [`no persisted listings matched "${input.query}"`],
            evidenceIds: [],
            niches: [],
          };
        }
        const warnings: string[] = [];
        let keywordObservations: Array<{
          keyword: string;
          observedAt: string;
          value: number;
          evidenceId?: string;
        }> = [];
        let trendObservations: Array<{
          keyword: string;
          observedAt: string;
          value: number;
          evidenceId?: string;
        }> = [];
        if (input.market === undefined) {
          warnings.push('market_scope_required_for_trends');
        } else if (services.trends?.getDiscoveryInput === undefined) {
          warnings.push('keyword trend discovery input is not wired');
        } else {
          const discovered = services.trends.getDiscoveryInput({ marketId: input.market });
          warnings.push(...discovered.warnings);
          keywordObservations = discovered.keywordObservations.map((observation) => ({
            keyword: observation.keyword,
            observedAt: observation.observedAt,
            value: observation.value,
            ...(observation.evidenceId === undefined ? {} : { evidenceId: observation.evidenceId }),
          }));
          trendObservations = discovered.trendObservations.map((observation) => ({
            keyword: observation.keyword,
            observedAt: observation.observedAt,
            value: observation.value,
            ...(observation.evidenceId === undefined ? {} : { evidenceId: observation.evidenceId }),
          }));
          if (keywordObservations.length === 0 && trendObservations.length === 0) {
            warnings.push(`no trend observations available for market ${input.market}`);
          }
        }
        const discoveryInput = {
          listings: listings.map((listing) => {
            const evidenceId = services.observations.latestForListing(listing.id)?.evidenceId;
            return {
              id: listing.id,
              title: listing.title,
              ...(evidenceId === undefined ? {} : { evidenceId }),
            };
          }),
          keywordObservations,
          trendObservations,
          ...(input.minClusterSize === undefined
            ? {}
            : { options: { minClusterSize: input.minClusterSize } }),
        };
        const results = services.intelligence.discoverProductOpportunities(discoveryInput);
        const niches = results.map((result) => ({
          nicheId: result.nicheId,
          nicheName: result.nicheName,
          keywords: [...result.keywords],
          relatedProducts: [...result.relatedProducts],
          trendDirection: result.trendDirection,
          opportunityHypothesis: result.opportunityHypothesis,
          confidence: result.confidence,
          demandSignals: result.demandSignals.map((signal) => ({
            evidenceId: signal.evidenceId,
            ...(signal.fieldPath === undefined ? {} : { fieldPath: signal.fieldPath }),
            ...(signal.confidence === undefined ? {} : { confidence: signal.confidence }),
          })),
        }));
        const evidenceIds = uniqueStrings([
          ...niches.flatMap((niche) => niche.demandSignals.map((signal) => signal.evidenceId)),
          ...listings.flatMap((listing) => listingEvidenceIds(services, listing.id)),
        ]);
        if (evidenceIds.length === 0) {
          warnings.push('cluster results have no observation evidence');
        }
        const output = {
          status: niches.length > 0 ? ('ok' as const) : ('not_found' as const),
          warnings: uniqueStrings(warnings),
          evidenceIds,
          niches,
        };
        await recordArtifact(
          services,
          input.researchId,
          'discover_emerging_niches',
          'trend',
          {
            query: input.query,
            ...(input.market === undefined ? {} : { market: input.market }),
            ...(input.minClusterSize === undefined ? {} : { minClusterSize: input.minClusterSize }),
          },
          output,
        );
        if (input.researchId === undefined) {
          return output;
        }
        const drafts: PersistOpportunityDraft[] = niches.map((niche) => {
          const demandEvidence = uniqueStrings(
            niche.demandSignals.map((signal) => signal.evidenceId),
          );
          // confidence is not a dimension score: without a measured demand score only
          // the evidence links are recorded and the total score stays unset.
          return {
            id: newId(),
            nicheId: niche.nicheId,
            name: niche.nicheName,
            description: niche.opportunityHypothesis,
            status: 'candidate',
            confidence: niche.confidence,
            scores: [],
            evidence: demandEvidence.map((evidenceId) => ({
              evidenceId,
              dimension: 'demand' as const,
            })),
          };
        });
        if (drafts.length > 0) {
          // Markets come from the run when it has them; a run without market
          // context stores niche keywords globally instead of guessing.
          const marketIds = researchMarkets(services, input.researchId);
          const nicheDrafts: PersistNicheDraft[] = results.map((result) => ({
            id: result.nicheId,
            name: result.nicheName,
            marketIds: [...marketIds],
            keywords: [...result.keywords],
            listingIds: [...result.listingIds],
          }));
          services.runs.persistOpportunities(input.researchId, drafts, evidenceIds, nicheDrafts);
        }
        return { ...output, opportunityIds: drafts.map((draft) => draft.id) };
      },
    }),
  ];
}

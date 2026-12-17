import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  IdSchema,
  IsoDateSchema,
  ProductDecisionSchema,
  ProductMergeInputSchema,
  ProductSplitInputSchema,
  ProductStatusSchema,
  ProductUpdateCompetitorsInputSchema,
  ProductUpdateInputSchema,
  ProductUpdateKeywordsInputSchema,
  ProductUpdateOpportunitiesInputSchema,
} from '@openscout/contracts';
import { ProductsService } from '@openscout/core';
import { validationHook } from './validation.ts';
import { productSchemas } from '@openscout/api-schema';

const {
  IdParamsSchema,
  ProductIdParamsSchema,
  ProductListQuerySchema,
  ListMatchesQuerySchema,
  EvidenceQuerySchema,
  DemandQuerySchema,
  MarketQuerySchema,
  ListingQuerySchema,
  ReviewQuerySchema,
  ResolveMatchParamsSchema,
  ResolveMatchBodySchema,
  BackfillBodySchema,
  UpdateKeywordsBodySchema,
  UpdateCompetitorsBodySchema,
  UpdateOpportunitiesBodySchema,
  UpdateBodySchema,
  MergeParamsSchema,
  MergeBodySchema,
  SplitParamsSchema,
  SplitBodySchema,
  OpportunityPromoteParamsSchema,
} = productSchemas;

export const productRoutes = new Hono();

productRoutes.get(
  '/products',
  zValidator('query', ProductListQuerySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    return c.json(await service.list(c.req.valid('query')));
  },
);
productRoutes.get('/products/keyword-facets', async (c) => {
  const service = ProductsService.fromDatabase(c.get('db'));
  return c.json(await service.listKeywordFacets());
});
productRoutes.post(
  '/products/keywords/backfill',
  zValidator('json', BackfillBodySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    return c.json(await service.backfillKeywords(c.req.valid('json')));
  },
);
productRoutes.get(
  '/products/matches',
  zValidator('query', ListMatchesQuerySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    return c.json(await service.listMatches(c.req.valid('query')));
  },
);
productRoutes.post(
  '/products/matches/:matchId/resolve',
  zValidator('param', ResolveMatchParamsSchema, validationHook),
  zValidator('json', ResolveMatchBodySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { matchId } = c.req.valid('param');
    return c.json(await service.resolveMatch({ matchId, ...c.req.valid('json') }));
  },
);
productRoutes.get(
  '/products/:id',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    return c.json(await service.get(c.req.valid('param')));
  },
);
productRoutes.patch(
  '/products/:id',
  zValidator('param', IdParamsSchema, validationHook),
  zValidator('json', UpdateBodySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { id } = c.req.valid('param');
    return c.json(await service.update({ id, ...c.req.valid('json') }));
  },
);
productRoutes.delete(
  '/products/:id',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    return c.json(await service.delete(c.req.valid('param')));
  },
);
productRoutes.post(
  '/products/:id/archive',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    return c.json(await service.archive(c.req.valid('param')));
  },
);
productRoutes.post(
  '/products/:targetId/merge',
  zValidator('param', MergeParamsSchema, validationHook),
  zValidator('json', MergeBodySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { targetId } = c.req.valid('param');
    return c.json(await service.merge({ targetId, ...c.req.valid('json') }));
  },
);
productRoutes.post(
  '/products/:productId/split',
  zValidator('param', SplitParamsSchema, validationHook),
  zValidator('json', SplitBodySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { productId } = c.req.valid('param');
    return c.json(await service.split({ productId, ...c.req.valid('json') }));
  },
);
productRoutes.put(
  '/products/:productId/keywords',
  zValidator('param', ProductIdParamsSchema, validationHook),
  zValidator('json', UpdateKeywordsBodySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { productId } = c.req.valid('param');
    return c.json(await service.updateKeywords({ productId, ...c.req.valid('json') }));
  },
);
productRoutes.put(
  '/products/:productId/competitors',
  zValidator('param', ProductIdParamsSchema, validationHook),
  zValidator('json', UpdateCompetitorsBodySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { productId } = c.req.valid('param');
    return c.json(await service.updateCompetitors({ productId, ...c.req.valid('json') }));
  },
);
productRoutes.put(
  '/products/:productId/opportunities',
  zValidator('param', ProductIdParamsSchema, validationHook),
  zValidator('json', UpdateOpportunitiesBodySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { productId } = c.req.valid('param');
    return c.json(await service.updateOpportunities({ productId, ...c.req.valid('json') }));
  },
);
productRoutes.get(
  '/products/:productId/keyword-suggestions',
  zValidator('param', ProductIdParamsSchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { productId } = c.req.valid('param');
    return c.json(await service.suggestKeywords({ productId }));
  },
);
productRoutes.get(
  '/products/:productId/competitor-suggestions',
  zValidator('param', ProductIdParamsSchema, validationHook),
  zValidator('query', MarketQuerySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { productId } = c.req.valid('param');
    const { marketId } = c.req.valid('query');
    return c.json(await service.suggestCompetitors({ productId, marketId }));
  },
);
productRoutes.get(
  '/products/:productId/evidence',
  zValidator('param', ProductIdParamsSchema, validationHook),
  zValidator('query', EvidenceQuerySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { productId } = c.req.valid('param');
    const { limit } = c.req.valid('query');
    return c.json(
      await service.getEvidence({
        productId,
        ...(limit === undefined ? {} : { limit }),
      }),
    );
  },
);
productRoutes.get(
  '/products/:productId/analysis/demand',
  zValidator('param', ProductIdParamsSchema, validationHook),
  zValidator('query', DemandQuerySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { productId } = c.req.valid('param');
    const { marketId, periodStart, periodEnd } = c.req.valid('query');
    return c.json(
      await service.getDemandAnalysis({
        productId,
        marketId,
        period: { start: periodStart, end: periodEnd },
      }),
    );
  },
);
productRoutes.get(
  '/products/:productId/analysis/competition',
  zValidator('param', ProductIdParamsSchema, validationHook),
  zValidator('query', MarketQuerySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { productId } = c.req.valid('param');
    return c.json(
      await service.getCompetitionAnalysis({
        productId,
        marketId: c.req.valid('query').marketId,
      }),
    );
  },
);
productRoutes.get(
  '/products/:productId/analysis/customer',
  zValidator('param', ProductIdParamsSchema, validationHook),
  zValidator('query', MarketQuerySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { productId } = c.req.valid('param');
    return c.json(
      await service.getCustomerAnalysis({
        productId,
        marketId: c.req.valid('query').marketId,
      }),
    );
  },
);
productRoutes.get(
  '/products/:productId/entry-strategy',
  zValidator('param', ProductIdParamsSchema, validationHook),
  zValidator('query', MarketQuerySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { productId } = c.req.valid('param');
    return c.json(
      await service.getEntryStrategy({
        productId,
        marketId: c.req.valid('query').marketId,
      }),
    );
  },
);
productRoutes.get(
  '/products/:productId/review-summary',
  zValidator('param', ProductIdParamsSchema, validationHook),
  zValidator('query', ListingQuerySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { productId } = c.req.valid('param');
    const { listingId } = c.req.valid('query');
    return c.json(
      await service.getReviewSummary({
        productId,
        ...(listingId === undefined ? {} : { listingId }),
      }),
    );
  },
);
productRoutes.get(
  '/products/:productId/reviews',
  zValidator('param', ProductIdParamsSchema, validationHook),
  zValidator('query', ReviewQuerySchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { productId } = c.req.valid('param');
    return c.json(await service.getReviews({ productId, ...c.req.valid('query') }));
  },
);
productRoutes.post(
  '/opportunities/:opportunityId/promote',
  zValidator('param', OpportunityPromoteParamsSchema, validationHook),
  async (c) => {
    const service = ProductsService.fromDatabase(c.get('db'));
    const { opportunityId } = c.req.valid('param');
    return c.json(await service.promoteOpportunity({ opportunityId }));
  },
);

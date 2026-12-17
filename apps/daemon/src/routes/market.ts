import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { KeywordRepository, ListingRepository, ReviewRepository } from '@openscout/database';
import type { DatabaseClient } from '@openscout/database';
import { IdSchema } from '@openscout/contracts';
import { MarketService } from '@openscout/core';
import { validationHook } from './validation.ts';
import { marketSchemas } from '@openscout/api-schema';

const { MarketParamsSchema, MarketQuerySchema, KeywordIdsSchema, MarketTrendsQuerySchema } =
  marketSchemas;

function marketService(db: DatabaseClient): MarketService {
  return new MarketService({
    listings: new ListingRepository(db),
    reviews: new ReviewRepository(db),
    keywords: new KeywordRepository(db),
  });
}

export const marketRoutes = new Hono();

marketRoutes.get(
  '/markets/:marketId/overview',
  zValidator('param', MarketParamsSchema, validationHook),
  async (c) => {
    const service = marketService(c.get('db'));
    return c.json(await service.getOverview(c.req.valid('param')));
  },
);
marketRoutes.get(
  '/markets/:marketId/trends',
  zValidator('param', MarketParamsSchema, validationHook),
  zValidator('query', MarketTrendsQuerySchema, validationHook),
  async (c) => {
    const service = marketService(c.get('db'));
    const { marketId } = c.req.valid('param');
    const query = c.req.valid('query');
    return c.json(
      await service.getTrends({
        marketId,
        ...(query.keywordIds === undefined ? {} : { keywordIds: query.keywordIds }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
      }),
    );
  },
);
marketRoutes.get(
  '/markets/:marketId/competition',
  zValidator('param', MarketParamsSchema, validationHook),
  zValidator('query', MarketQuerySchema, validationHook),
  async (c) => {
    const service = marketService(c.get('db'));
    const { marketId } = c.req.valid('param');
    const { nicheId } = c.req.valid('query');
    return c.json(
      await service.getCompetition({
        marketId,
        ...(nicheId === undefined ? {} : { nicheId }),
      }),
    );
  },
);
marketRoutes.get(
  '/markets/:marketId/customer',
  zValidator('param', MarketParamsSchema, validationHook),
  zValidator('query', MarketQuerySchema, validationHook),
  async (c) => {
    const service = marketService(c.get('db'));
    const { marketId } = c.req.valid('param');
    const { nicheId } = c.req.valid('query');
    return c.json(
      await service.getCustomer({
        marketId,
        ...(nicheId === undefined ? {} : { nicheId }),
      }),
    );
  },
);

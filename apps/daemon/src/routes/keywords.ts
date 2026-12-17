import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

import { KeywordService } from '@openscout/core';
import {
  EvidenceRepository,
  KeywordMetricEstimateRepository,
  KeywordRepository,
  KeywordSerpRepository,
  ListingRepository,
  ProductLinkRepository,
  ProductRepository,
  type DatabaseClient,
} from '@openscout/database';
import { IdSchema, KeywordMetricImportRequestSchema } from '@openscout/contracts';
import { AppError } from '@openscout/shared';

import { validationHook } from './validation.ts';
import { keywordSchemas } from '@openscout/api-schema';

const { KeywordListQuerySchema, IdParamsSchema, ProductIdParamsSchema } = keywordSchemas;

function keywordService(db: DatabaseClient) {
  return new KeywordService({
    keywords: new KeywordRepository(db),
    serp: new KeywordSerpRepository(db),
    metrics: new KeywordMetricEstimateRepository(db),
    products: new ProductRepository(db),
    links: new ProductLinkRepository(db),
    listings: new ListingRepository(db),
    evidence: new EvidenceRepository(db),
  });
}

export const keywordRoutes = new Hono();

keywordRoutes.get('/keywords', zValidator('query', KeywordListQuerySchema, validationHook), (c) => {
  const service = keywordService(c.get('db'));
  return c.json(service.list(c.req.valid('query')));
});
keywordRoutes.post(
  '/keywords/import-metrics',
  zValidator('json', KeywordMetricImportRequestSchema, validationHook),
  (c) => {
    const service = keywordService(c.get('db'));
    return c.json(service.importMetrics(c.req.valid('json')));
  },
);
keywordRoutes.get('/keywords/:id', zValidator('param', IdParamsSchema, validationHook), (c) => {
  const service = keywordService(c.get('db'));
  const { id } = c.req.valid('param');
  const detail = service.get(id);
  if (detail === undefined) {
    throw new AppError('INVALID_INPUT', `KEYWORD_NOT_FOUND: keyword ${id} does not exist`, {
      context: { reason: 'not_found', keywordId: id },
    });
  }
  return c.json(detail);
});
keywordRoutes.get(
  '/products/:productId/keywords',
  zValidator('param', ProductIdParamsSchema, validationHook),
  (c) => {
    const service = keywordService(c.get('db'));
    const { productId } = c.req.valid('param');
    return c.json(service.getProductKeywords(productId));
  },
);
keywordRoutes.post(
  '/products/:productId/keywords/extract',
  zValidator('param', ProductIdParamsSchema, validationHook),
  (c) => {
    const service = keywordService(c.get('db'));
    const { productId } = c.req.valid('param');
    return c.json(service.extractProductKeywords(productId));
  },
);

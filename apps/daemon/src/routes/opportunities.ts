import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { OpportunityScoringService, OpportunitiesService } from '@openscout/core';
import {
  OpportunityRepository,
  OpportunityScoringRepository,
  ProductLinkRepository,
} from '@openscout/database';
import type { DatabaseClient } from '@openscout/database';
import { IdSchema } from '@openscout/contracts';
import { validationHook } from './validation.ts';
import { opportunitySchemas } from '@openscout/api-schema';

const { OpportunityListQuerySchema, IdParamsSchema } = opportunitySchemas;

function opportunityService(db: DatabaseClient): OpportunitiesService {
  const opportunities = new OpportunityRepository(db);
  const links = new ProductLinkRepository(db);
  const assessments = new OpportunityScoringRepository(db);
  return new OpportunitiesService({
    opportunities,
    links,
    scoring: new OpportunityScoringService({ assessments, opportunities, links }),
    assessments,
  });
}

export const opportunityRoutes = new Hono();

opportunityRoutes.get(
  '/opportunities',
  zValidator('query', OpportunityListQuerySchema, validationHook),
  async (c) => {
    const service = opportunityService(c.get('db'));
    return c.json(await service.list(c.req.valid('query')));
  },
);
opportunityRoutes.get(
  '/opportunities/:id',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = opportunityService(c.get('db'));
    return c.json(await service.get(c.req.valid('param')));
  },
);
opportunityRoutes.post(
  '/opportunities/:id/recompute-score',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = opportunityService(c.get('db'));
    return c.json(await service.recomputeScore(c.req.valid('param')));
  },
);

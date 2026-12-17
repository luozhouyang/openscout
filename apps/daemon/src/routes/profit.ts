import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  calculatePayback,
  calculateProfit,
  simulateProfit,
  OpportunityScoringService,
  ProfitService,
} from '@openscout/core';
import {
  OpportunityRepository,
  OpportunityScoringRepository,
  ProductLinkRepository,
  ProfitRepository,
} from '@openscout/database';
import type { DatabaseClient } from '@openscout/database';
import {
  IdSchema,
  ProfitCalculationInputSchema,
  ProfitPaybackInputSchema,
  ProfitSaveScenarioInputSchema,
  ProfitSimulationInputSchema,
} from '@openscout/contracts';
import { validationHook } from './validation.ts';
import { profitSchemas } from '@openscout/api-schema';

const { ScenarioListQuerySchema, IdParamsSchema } = profitSchemas;

function profitService(db: DatabaseClient): ProfitService {
  const opportunities = new OpportunityRepository(db);
  const links = new ProductLinkRepository(db);
  const assessments = new OpportunityScoringRepository(db);
  return new ProfitService({
    profitEngine: {
      calculateProfit,
      calculatePayback,
      simulateProfit,
    },
    profits: new ProfitRepository(db),
    scoring: new OpportunityScoringService({ assessments, opportunities, links }),
  });
}

export const profitRoutes = new Hono();

profitRoutes.post(
  '/profit/calculate',
  zValidator('json', ProfitCalculationInputSchema, validationHook),
  async (c) => {
    const service = profitService(c.get('db'));
    return c.json(await service.calculate(c.req.valid('json')));
  },
);
profitRoutes.post(
  '/profit/payback',
  zValidator('json', ProfitPaybackInputSchema, validationHook),
  async (c) => {
    const service = profitService(c.get('db'));
    return c.json(await service.calculatePayback(c.req.valid('json')));
  },
);
profitRoutes.post(
  '/profit/simulate',
  zValidator('json', ProfitSimulationInputSchema, validationHook),
  async (c) => {
    const service = profitService(c.get('db'));
    return c.json(await service.simulate(c.req.valid('json')));
  },
);
profitRoutes.get(
  '/profit/scenarios',
  zValidator('query', ScenarioListQuerySchema, validationHook),
  async (c) => {
    const service = profitService(c.get('db'));
    return c.json(await service.listScenarios(c.req.valid('query')));
  },
);
profitRoutes.post(
  '/profit/scenarios',
  zValidator('json', ProfitSaveScenarioInputSchema, validationHook),
  async (c) => {
    const service = profitService(c.get('db'));
    return c.json(await service.saveScenario(c.req.valid('json')), 201);
  },
);
profitRoutes.delete(
  '/profit/scenarios/:id',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = profitService(c.get('db'));
    return c.json(await service.deleteScenario(c.req.valid('param')));
  },
);

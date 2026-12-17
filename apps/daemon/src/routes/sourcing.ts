import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { ProfitRepository } from '@openscout/database';
import type { DatabaseClient } from '@openscout/database';
import { IdSchema, SupplierQuoteUpsertSchema, SupplierUpsertSchema } from '@openscout/contracts';
import { SourcingService } from '@openscout/core';

import { validationHook } from './validation.ts';
import { sourcingSchemas } from '@openscout/api-schema';

const {
  SupplierListQuerySchema,
  QuoteListQuerySchema,
  IdParamsSchema,
  SupplierBodySchema,
  QuoteBodySchema,
} = sourcingSchemas;

function sourcingService(db: DatabaseClient): SourcingService {
  return new SourcingService({ profits: new ProfitRepository(db) });
}

export const sourcingRoutes = new Hono();

sourcingRoutes.get(
  '/sourcing/suppliers',
  zValidator('query', SupplierListQuerySchema, validationHook),
  async (c) => {
    const service = sourcingService(c.get('db'));
    return c.json(await service.listSuppliers(c.req.valid('query')));
  },
);
sourcingRoutes.post(
  '/sourcing/suppliers',
  zValidator('json', SupplierBodySchema, validationHook),
  async (c) => {
    const service = sourcingService(c.get('db'));
    return c.json(await service.saveSupplier(c.req.valid('json')), 201);
  },
);
sourcingRoutes.put(
  '/sourcing/suppliers/:id',
  zValidator('param', IdParamsSchema, validationHook),
  zValidator('json', SupplierBodySchema, validationHook),
  async (c) => {
    const { id } = c.req.valid('param');
    const service = sourcingService(c.get('db'));
    return c.json(await service.saveSupplier({ id, ...c.req.valid('json') }));
  },
);
sourcingRoutes.delete(
  '/sourcing/suppliers/:id',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = sourcingService(c.get('db'));
    return c.json(await service.deleteSupplier(c.req.valid('param')));
  },
);
sourcingRoutes.get(
  '/sourcing/quotes',
  zValidator('query', QuoteListQuerySchema, validationHook),
  async (c) => {
    const service = sourcingService(c.get('db'));
    return c.json(await service.getQuotes(c.req.valid('query')));
  },
);
sourcingRoutes.post(
  '/sourcing/quotes',
  zValidator('json', QuoteBodySchema, validationHook),
  async (c) => {
    const service = sourcingService(c.get('db'));
    return c.json(await service.saveQuote(c.req.valid('json')), 201);
  },
);
sourcingRoutes.put(
  '/sourcing/quotes/:id',
  zValidator('param', IdParamsSchema, validationHook),
  zValidator('json', QuoteBodySchema, validationHook),
  async (c) => {
    const { id } = c.req.valid('param');
    const service = sourcingService(c.get('db'));
    return c.json(await service.saveQuote({ id, ...c.req.valid('json') }));
  },
);
sourcingRoutes.delete(
  '/sourcing/quotes/:id',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = sourcingService(c.get('db'));
    return c.json(await service.deleteQuote(c.req.valid('param')));
  },
);

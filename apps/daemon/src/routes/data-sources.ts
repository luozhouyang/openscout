import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

import { DataSourceUpsertSchema, IdSchema } from '@openscout/contracts';
import { PlatformRepository } from '@openscout/database';
import { AppError, newId } from '@openscout/shared';

import { validationHook } from './validation.ts';
import { dataSourceSchemas } from '@openscout/api-schema';

const { IdParamsSchema, DataSourceBodySchema } = dataSourceSchemas;

export const dataSourceRoutes = new Hono();

dataSourceRoutes.get('/data-sources', (c) => {
  const store = new PlatformRepository(c.get('db'));
  return c.json(store.listDataSources());
});

dataSourceRoutes.post(
  '/data-sources',
  zValidator('json', DataSourceBodySchema, validationHook),
  (c) => {
    const store = new PlatformRepository(c.get('db'));
    const input = c.req.valid('json');
    const name = input.name.trim();
    const sourceType = input.sourceType.trim();
    if (name === '') throw new AppError('INVALID_INPUT', 'Data source name is required');
    if (sourceType === '') throw new AppError('INVALID_INPUT', 'Data source type is required');
    return c.json(
      store.upsertDataSource({
        id: newId(),
        name,
        sourceType,
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        ...(input.config === undefined ? {} : { config: input.config }),
      }),
      201,
    );
  },
);

dataSourceRoutes.put(
  '/data-sources/:id',
  zValidator('param', IdParamsSchema, validationHook),
  zValidator('json', DataSourceBodySchema, validationHook),
  (c) => {
    const store = new PlatformRepository(c.get('db'));
    const { id } = c.req.valid('param');
    const input = c.req.valid('json');
    const name = input.name.trim();
    const sourceType = input.sourceType.trim();
    if (name === '') throw new AppError('INVALID_INPUT', 'Data source name is required');
    if (sourceType === '') throw new AppError('INVALID_INPUT', 'Data source type is required');
    return c.json(
      store.upsertDataSource({
        id,
        name,
        sourceType,
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        ...(input.config === undefined ? {} : { config: input.config }),
      }),
    );
  },
);

dataSourceRoutes.delete(
  '/data-sources/:id',
  zValidator('param', IdParamsSchema, validationHook),
  (c) => {
    const store = new PlatformRepository(c.get('db'));
    return c.json({ deleted: store.deleteDataSource(c.req.valid('param').id) });
  },
);

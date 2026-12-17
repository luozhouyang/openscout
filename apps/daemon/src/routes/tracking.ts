import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { IdSchema, TrackingUpdateSettingsInputSchema } from '@openscout/contracts';
import { getDaemonContext } from './context.ts';
import { validationHook } from './validation.ts';
import { trackingSchemas } from '@openscout/api-schema';

const { TrackingListQuerySchema, ProductParamsSchema, UpdateBodySchema } = trackingSchemas;

export const trackingRoutes = new Hono();

trackingRoutes.get(
  '/tracking',
  zValidator('query', TrackingListQuerySchema, validationHook),
  async (c) => {
    const tracking = getDaemonContext().container.core.tracking;
    return c.json(await tracking.list(c.req.valid('query')));
  },
);
trackingRoutes.patch(
  '/tracking/:productId',
  zValidator('param', ProductParamsSchema, validationHook),
  zValidator('json', UpdateBodySchema, validationHook),
  async (c) => {
    const tracking = getDaemonContext().container.core.tracking;
    const { productId } = c.req.valid('param');
    return c.json(await tracking.updateSettings({ productId, ...c.req.valid('json') }));
  },
);
trackingRoutes.post(
  '/tracking/:productId/refresh',
  zValidator('param', ProductParamsSchema, validationHook),
  async (c) => {
    const tracking = getDaemonContext().container.core.tracking;
    return c.json(await tracking.refresh(c.req.valid('param')));
  },
);

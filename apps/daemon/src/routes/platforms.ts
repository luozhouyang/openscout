import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

import { IdSchema, PlatformUpdateInputSchema } from '@openscout/contracts';
import { PlatformRepository } from '@openscout/database';
import { AppError } from '@openscout/shared';

import { validationHook } from './validation.ts';
import { platformSchemas } from '@openscout/api-schema';

const { PlatformParamsSchema, PlatformPatchSchema } = platformSchemas;

export const platformRoutes = new Hono();

platformRoutes.get('/platforms', async (c) => {
  const platforms = new PlatformRepository(c.get('db'));
  return c.json(await platforms.list());
});
platformRoutes.patch(
  '/platforms/:id',
  zValidator('param', PlatformParamsSchema, validationHook),
  zValidator('json', PlatformPatchSchema, validationHook),
  async (c) => {
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const platforms = new PlatformRepository(c.get('db'));
    if ('enabled' in body) {
      platforms.setEnabled(id, body.enabled);
      const platform = platforms.findById(id);
      if (platform === undefined) {
        throw new AppError('INVALID_INPUT', `platform not found: ${id}`, {
          context: { reason: 'not_found', id },
        });
      }
      return c.json(platform);
    }
    const platform = platforms.updateDisplayName(id, body.displayName);
    if (platform === undefined) {
      throw new AppError('INVALID_INPUT', `platform not found: ${id}`, {
        context: { reason: 'not_found', id },
      });
    }
    return c.json(platform);
  },
);

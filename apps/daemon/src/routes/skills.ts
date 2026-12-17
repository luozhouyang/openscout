import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { SkillsService } from '@openscout/core';
import { getDaemonContext } from './context.ts';
import { validationHook } from './validation.ts';
import { skillSchemas } from '@openscout/api-schema';

const { SkillIdParamsSchema, EnabledBodySchema, RootsBodySchema } = skillSchemas;

function skillsService(): SkillsService {
  const context = getDaemonContext();
  return new SkillsService({
    settings: context.skillSettings,
    catalog: context.skillCatalog,
  });
}

export const skillRoutes = new Hono();

skillRoutes.get('/skills', async (c) => {
  const service = skillsService();
  return c.json(await service.list());
});
skillRoutes.post('/skills/refresh', async (c) => {
  const service = skillsService();
  return c.json(await service.list());
});
skillRoutes.get('/skills/settings', async (c) => {
  const service = skillsService();
  return c.json(await service.getSettings());
});
skillRoutes.put(
  '/skills/settings/scan-global',
  zValidator('json', EnabledBodySchema, validationHook),
  async (c) => {
    const service = skillsService();
    await service.setScanGlobal(c.req.valid('json'));
    return c.body(null, 204);
  },
);
skillRoutes.put(
  '/skills/settings/roots',
  zValidator('json', RootsBodySchema, validationHook),
  async (c) => {
    const service = skillsService();
    await service.setRoots(c.req.valid('json'));
    return c.body(null, 204);
  },
);
skillRoutes.get(
  '/skills/:id',
  zValidator('param', SkillIdParamsSchema, validationHook),
  async (c) => {
    const service = skillsService();
    return c.json(await service.get(c.req.valid('param')));
  },
);
skillRoutes.patch(
  '/skills/:id',
  zValidator('param', SkillIdParamsSchema, validationHook),
  zValidator('json', EnabledBodySchema, validationHook),
  async (c) => {
    const service = skillsService();
    const { id } = c.req.valid('param');
    await service.setEnabled({ id, enabled: c.req.valid('json').enabled });
    return c.body(null, 204);
  },
);

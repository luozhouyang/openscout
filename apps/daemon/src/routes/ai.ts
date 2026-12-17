import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { AiChatInputSchema, AiProviderUpsertSchema, IdSchema } from '@openscout/contracts';
import { AiProvidersService } from '@openscout/core';
import { AppError } from '@openscout/shared';
import { getDaemonContext } from './context.ts';
import { validationHook } from './validation.ts';
import { aiSchemas } from '@openscout/api-schema';

const { CreateProviderBodySchema, ProviderParamsSchema } = aiSchemas;

function aiService(): AiProvidersService {
  const context = getDaemonContext();
  return new AiProvidersService({
    settings: context.aiProviderSettings,
    secretStore: context.secretStore,
    providerService: context.aiProviderService,
    onProviderSaved: () => {
      context.container.core.reviewAnalysis.retryPendingLlm();
    },
  });
}

export const aiRoutes = new Hono();

aiRoutes.get('/ai/providers', async (c) => {
  const service = aiService();
  return c.json(await service.listProviders());
});
aiRoutes.post(
  '/ai/providers',
  zValidator('json', CreateProviderBodySchema, validationHook),
  async (c) => {
    const service = aiService();
    return c.json(await service.saveProvider(c.req.valid('json')), 201);
  },
);
aiRoutes.put(
  '/ai/providers/:providerId',
  zValidator('param', ProviderParamsSchema, validationHook),
  zValidator('json', CreateProviderBodySchema, validationHook),
  async (c) => {
    const service = aiService();
    const { providerId } = c.req.valid('param');
    return c.json(await service.saveProvider({ id: providerId, ...c.req.valid('json') }));
  },
);
aiRoutes.delete(
  '/ai/providers/:providerId',
  zValidator('param', ProviderParamsSchema, validationHook),
  async (c) => {
    const service = aiService();
    return c.json(await service.deleteProvider(c.req.valid('param')));
  },
);
aiRoutes.post(
  '/ai/providers/:providerId/test',
  zValidator('param', ProviderParamsSchema, validationHook),
  async (c) => {
    const service = aiService();
    return c.json(await service.testProvider(c.req.valid('param')));
  },
);
aiRoutes.post('/ai/chat', zValidator('json', AiChatInputSchema, validationHook), () => {
  throw new AppError('NOT_IMPLEMENTED', 'ai.chat is not implemented yet');
});

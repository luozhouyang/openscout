import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { AppError } from '@openscout/shared';
import {
  IdSchema,
  ResearchPlanInputSchema,
  ResearchRetryInputSchema,
  ResearchRerunStepInputSchema,
  ResearchTaskInputSchema,
  ResearchUpdateInputSchema,
  TaskStatusSchema,
} from '@openscout/contracts';
import { ResearchOperationsService } from '@openscout/core';
import { getDaemonContext } from './context.ts';
import { validationHook } from './validation.ts';
import { researchSchemas } from '@openscout/api-schema';

const {
  ResearchListQuerySchema,
  IdParamsSchema,
  IdBodySchema,
  RetryBodySchema,
  UpdateBodySchema,
  RerunParamsSchema,
  SessionParamsSchema,
  ObjectiveBodySchema,
} = researchSchemas;

function researchService(): ResearchOperationsService {
  const context = getDaemonContext();
  return new ResearchOperationsService({
    research: context.container.core.researchService,
    runs: context.researchRuns as never,
    reportsDir: context.appPaths.reports,
  });
}

export const researchRoutes = new Hono();

researchRoutes.get(
  '/research',
  zValidator('query', ResearchListQuerySchema, validationHook),
  async (c) => {
    const service = researchService();
    return c.json(await service.list(c.req.valid('query')));
  },
);
researchRoutes.post(
  '/research',
  zValidator('json', ResearchTaskInputSchema, validationHook),
  async (c) => {
    const service = researchService();
    return c.json(await service.create(c.req.valid('json')), 201);
  },
);
researchRoutes.post(
  '/research/plan',
  zValidator('json', ResearchPlanInputSchema, validationHook),
  () => {
    throw new AppError('NOT_IMPLEMENTED', 'research.plan is not implemented yet');
  },
);
researchRoutes.post(
  '/research/collect-reviews',
  zValidator('json', IdBodySchema, validationHook),
  async (c) => {
    const service = researchService();
    return c.json(await service.collectReviews(c.req.valid('json')));
  },
);
researchRoutes.get(
  '/research/sessions/:sessionId/summary',
  zValidator('param', SessionParamsSchema, validationHook),
  async (c) => {
    const service = researchService();
    const { sessionId } = c.req.valid('param');
    return c.json(await service.getSummary({ sessionId }));
  },
);
researchRoutes.patch(
  '/research/sessions/:sessionId/objective',
  zValidator('param', SessionParamsSchema, validationHook),
  zValidator('json', ObjectiveBodySchema, validationHook),
  async (c) => {
    const service = researchService();
    const { sessionId } = c.req.valid('param');
    return c.json(
      await service.updateObjective({
        sessionId,
        objective: c.req.valid('json').objective,
      }),
    );
  },
);
researchRoutes.get(
  '/research/:id',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = researchService();
    return c.json(await service.get(c.req.valid('param')));
  },
);
researchRoutes.patch(
  '/research/:id',
  zValidator('param', IdParamsSchema, validationHook),
  zValidator('json', UpdateBodySchema, validationHook),
  async (c) => {
    const service = researchService();
    const { id } = c.req.valid('param');
    return c.json(await service.update({ id, ...c.req.valid('json') }));
  },
);
researchRoutes.delete(
  '/research/:id',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = researchService();
    return c.json(await service.delete(c.req.valid('param')));
  },
);
researchRoutes.post(
  '/research/:id/start',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = researchService();
    return c.json(await service.start(c.req.valid('param')));
  },
);
researchRoutes.post(
  '/research/:id/pause',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = researchService();
    return c.json(await service.pause(c.req.valid('param')));
  },
);
researchRoutes.post(
  '/research/:id/resume',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = researchService();
    return c.json(await service.resume(c.req.valid('param')));
  },
);
researchRoutes.post(
  '/research/:id/cancel',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = researchService();
    return c.json(await service.cancel(c.req.valid('param')));
  },
);
researchRoutes.post(
  '/research/:id/retry',
  zValidator('param', IdParamsSchema, validationHook),
  zValidator('json', RetryBodySchema, validationHook),
  async (c) => {
    const service = researchService();
    const { id } = c.req.valid('param');
    return c.json(await service.retry({ id, ...c.req.valid('json') }));
  },
);
researchRoutes.post(
  '/research/:taskId/steps/:stepId/rerun',
  zValidator('param', RerunParamsSchema, validationHook),
  async (c) => {
    const service = researchService();
    return c.json(await service.rerunStep(c.req.valid('param')));
  },
);

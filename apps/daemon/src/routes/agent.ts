import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

import {
  AgentChatStartInputSchema,
  AgentSessionUpdateInputSchema,
  IdSchema,
} from '@openscout/contracts';

import { getDaemonContext } from './context.ts';
import { validationHook } from './validation.ts';
import { agentSchemas } from '@openscout/api-schema';

const { SessionParamsSchema, StartBodySchema, UpdateBodySchema, RunParamsSchema } = agentSchemas;

export const agentRoutes = new Hono();

agentRoutes.get('/agent/sessions', async (c) =>
  c.json(await getDaemonContext().agentService.listSessions()),
);
agentRoutes.post(
  '/agent/sessions/:sessionId/messages',
  zValidator('param', SessionParamsSchema, validationHook),
  zValidator('json', StartBodySchema, validationHook),
  async (c) => {
    const context = getDaemonContext();
    const { sessionId } = c.req.valid('param');
    return c.json(
      await context.agentService.startChat(
        { sessionId, ...c.req.valid('json') },
        context.hub.createSender(),
      ),
    );
  },
);
agentRoutes.get(
  '/agent/sessions/:sessionId/active-run',
  zValidator('param', SessionParamsSchema, validationHook),
  (c) => c.json(getDaemonContext().agentService.reconnect(c.req.valid('param'))),
);
agentRoutes.post(
  '/agent/sessions/:sessionId/runs/:runId/cancel',
  zValidator('param', RunParamsSchema, validationHook),
  async (c) => c.json(await getDaemonContext().agentService.cancel(c.req.valid('param'))),
);
agentRoutes.get(
  '/agent/sessions/:sessionId',
  zValidator('param', SessionParamsSchema, validationHook),
  (c) => c.json(getDaemonContext().agentService.getSession(c.req.valid('param'))),
);
agentRoutes.patch(
  '/agent/sessions/:sessionId',
  zValidator('param', SessionParamsSchema, validationHook),
  zValidator('json', UpdateBodySchema, validationHook),
  (c) => {
    const { sessionId } = c.req.valid('param');
    return c.json(
      getDaemonContext().agentService.updateSession({
        sessionId,
        ...c.req.valid('json'),
      }),
    );
  },
);
agentRoutes.delete(
  '/agent/sessions/:sessionId',
  zValidator('param', SessionParamsSchema, validationHook),
  (c) => c.json(getDaemonContext().agentService.deleteSession(c.req.valid('param'))),
);

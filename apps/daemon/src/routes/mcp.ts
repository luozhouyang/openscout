import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { IdSchema, McpServerUpsertSchema } from '@openscout/contracts';
import { McpServersService } from '@openscout/core';
import { mcpClientPort } from '../services/mcp-client-port.ts';
import { getDaemonContext } from './context.ts';
import { validationHook } from './validation.ts';
import { mcpSchemas } from '@openscout/api-schema';

const {
  IdParamsSchema,
  ServerBodySchema,
  ImportBodySchema,
  ToolParamsSchema,
  ToolExposedBodySchema,
} = mcpSchemas;

function mcpService(): McpServersService {
  const context = getDaemonContext();
  return new McpServersService({
    store: context.mcpSettings,
    secretStore: context.secretStore,
    connection: context.mcpManager,
    client: mcpClientPort,
  });
}

export const mcpRoutes = new Hono();

mcpRoutes.get('/mcp/servers', async (c) => {
  const service = mcpService();
  return c.json(await service.listServers());
});
mcpRoutes.get('/mcp/servers/export', async (c) => {
  const service = mcpService();
  return c.json(await service.exportServers());
});
mcpRoutes.post(
  '/mcp/servers/import',
  zValidator('json', ImportBodySchema, validationHook),
  async (c) => {
    const service = mcpService();
    return c.json(await service.importServers(c.req.valid('json')), 201);
  },
);
mcpRoutes.post('/mcp/servers', zValidator('json', ServerBodySchema, validationHook), async (c) => {
  const service = mcpService();
  return c.json(await service.saveServer(c.req.valid('json')), 201);
});
mcpRoutes.put(
  '/mcp/servers/:id',
  zValidator('param', IdParamsSchema, validationHook),
  zValidator('json', ServerBodySchema, validationHook),
  async (c) => {
    const service = mcpService();
    const { id } = c.req.valid('param');
    return c.json(await service.saveServer({ id, ...c.req.valid('json') }));
  },
);
mcpRoutes.delete(
  '/mcp/servers/:id',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = mcpService();
    return c.json(await service.deleteServer(c.req.valid('param')));
  },
);
mcpRoutes.post(
  '/mcp/servers/:id/test',
  zValidator('param', IdParamsSchema, validationHook),
  async (c) => {
    const service = mcpService();
    return c.json(await service.testServer(c.req.valid('param')));
  },
);
mcpRoutes.get('/mcp/tools', async (c) => {
  const service = mcpService();
  return c.json(await service.listTools());
});
mcpRoutes.patch(
  '/mcp/servers/:serverId/tools/:toolName',
  zValidator('param', ToolParamsSchema, validationHook),
  zValidator('json', ToolExposedBodySchema, validationHook),
  async (c) => {
    const service = mcpService();
    const { serverId, toolName } = c.req.valid('param');
    await service.setToolExposed({
      serverId,
      toolName,
      exposed: c.req.valid('json').exposed,
    });
    return c.body(null, 204);
  },
);

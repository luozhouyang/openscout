import { createMiddleware } from 'hono/factory';

import { isAllowedOrigin } from '../../security/network.ts';

const REPORT_FILE_PATH = /^\/api\/reports\/[^/]+\/file$/u;

export function apiGuard(currentPort: () => number) {
  return createMiddleware(async (c, next) => {
    const origin = c.req.header('origin');
    if (origin !== undefined && !isAllowedOrigin(origin, currentPort())) {
      return c.text('Forbidden origin', 403);
    }
    const isReportFile = c.req.method === 'GET' && REPORT_FILE_PATH.test(c.req.path);
    if (!isReportFile && c.req.header('x-openscout-client') !== 'web') {
      return c.text('Missing X-OpenScout-Client header', 403);
    }
    await next();
  });
}

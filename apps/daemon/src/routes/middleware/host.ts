import { createMiddleware } from 'hono/factory';

import { isAllowedHost } from '../../security/network.ts';

export function hostGuard(currentPort: () => number) {
  return createMiddleware(async (c, next) => {
    if (!isAllowedHost(c.req.header('host'), currentPort())) {
      return c.text('Forbidden host', 403);
    }
    await next();
  });
}

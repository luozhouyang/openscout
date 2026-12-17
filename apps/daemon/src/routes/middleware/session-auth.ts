import { createMiddleware } from 'hono/factory';

import type { AccessControl } from '../../security/auth.ts';

const PUBLIC_PATHS = new Set(['/auth', '/health']);

export function sessionAuth(access: AccessControl) {
  return createMiddleware(async (c, next) => {
    if (PUBLIC_PATHS.has(c.req.path)) {
      return next();
    }
    if (!access.verifySessionCookie(c.req.header('cookie'))) {
      return c.text(
        'Unauthorized. Run "openscout status" to get the login URL for this daemon.',
        401,
      );
    }
    return next();
  });
}

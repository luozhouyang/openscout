import { createMiddleware } from 'hono/factory';

import { buildContentSecurityPolicy } from '../../security/csp-policy.ts';

export function securityHeaders(currentPort: () => number) {
  return createMiddleware(async (c, next) => {
    const port = currentPort();
    const csp = buildContentSecurityPolicy({
      connectOrigins: [`ws://127.0.0.1:${port}`, `ws://localhost:${port}`],
    });
    c.header('Content-Security-Policy', csp);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
    if (c.req.path.startsWith('/assets/')) {
      c.header('Cache-Control', 'public, max-age=31536000, immutable');
    } else {
      c.header('Cache-Control', 'no-store');
    }
    await next();
  });
}

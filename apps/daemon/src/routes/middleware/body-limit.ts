import { createMiddleware } from 'hono/factory';

export const MAX_API_BODY_BYTES = 16 * 1024 * 1024;

export function bodyLimit() {
  return createMiddleware(async (c, next) => {
    const contentLength = c.req.header('content-length');
    if (contentLength !== undefined) {
      const length = Number(contentLength);
      if (Number.isFinite(length) && length > MAX_API_BODY_BYTES) {
        return c.text('Request body too large', 413);
      }
    }
    await next();
  });
}

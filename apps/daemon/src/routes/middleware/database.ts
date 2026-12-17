import { createMiddleware } from 'hono/factory';

import { createDatabaseClient, type DatabaseClient } from '@openscout/database';

declare module 'hono' {
  interface ContextVariableMap {
    db: DatabaseClient;
  }
}

/**
 * Injects a request-scoped Drizzle client bound to the daemon's shared
 * better-sqlite3 connection. SQLite connections stay process-wide; the Drizzle
 * wrapper is cheap and scopes repository construction to each request.
 */
export function databaseContext(sqlite: Parameters<typeof createDatabaseClient>[0]) {
  return createMiddleware(async (c, next) => {
    c.set('db', createDatabaseClient(sqlite));
    await next();
  });
}

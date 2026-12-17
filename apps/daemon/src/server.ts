import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import { readFile } from 'node:fs/promises';

import { getRequestListener } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import type { Logger } from 'pino';
import { WebSocket, WebSocketServer } from 'ws';

import { CHANNEL_PATH } from '@openscout/contracts';

import { createAppPaths, type AppPaths } from './app-paths.ts';
import {
  APP_NAME,
  DAEMON_VERSION,
  DEFAULT_HOST,
  DEFAULT_PORT,
  defaultUserDataDir,
  defaultWebDir,
} from './config.ts';
import { EventHub } from './events.ts';
import { createLogger } from './logging/logger.ts';
import { setDaemonContext } from './routes/context.ts';
import { apiRoutes } from './routes/index.ts';
import { apiGuard } from './routes/middleware/api-guard.ts';
import { bodyLimit } from './routes/middleware/body-limit.ts';
import { databaseContext } from './routes/middleware/database.ts';
import { apiErrorHandler } from './routes/middleware/error-handler.ts';
import { hostGuard } from './routes/middleware/host.ts';
import { securityHeaders } from './routes/middleware/security-headers.ts';
import { sessionAuth } from './routes/middleware/session-auth.ts';
import { createDaemonRuntime, type DaemonRuntime } from './runtime.ts';
import { AccessControl } from './security/auth.ts';
import { isAllowedHost, isAllowedOrigin } from './security/network.ts';
import { FileKeySafeStorage } from './services/safe-storage.ts';
import type { SafeStorageLike } from './services/secret-store.ts';

const MAX_WS_PAYLOAD_BYTES = 4 * 1024 * 1024;
const PING_INTERVAL_MS = 20_000;

export interface StartDaemonServerOptions {
  host?: string | undefined;
  port?: number | undefined;
  dataDir?: string | undefined;
  webDir?: string | undefined;
  appVersion?: string | undefined;
  logger?: Logger | undefined;
  access?: AccessControl | undefined;
  safeStorage?: SafeStorageLike | undefined;
  httpServer?: HttpServer | undefined;
}

export interface DaemonServer {
  host: string;
  port: number;
  url: string;
  authUrl: string;
  dataDir: string;
  webDir: string;
  access: AccessControl;
  events: EventHub;
  runtime: DaemonRuntime;
  httpServer: HttpServer;
  app: Hono;
  stop(): Promise<void>;
}

export {
  allowedHosts,
  allowedOrigins,
  isAllowedHost,
  isAllowedOrigin,
} from './security/network.ts';

function rejectUpgrade(
  socket: import('node:stream').Duplex,
  status: number,
  message: string,
): void {
  socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

export async function startDaemonServer(
  options: StartDaemonServerOptions = {},
): Promise<DaemonServer> {
  const host = options.host ?? DEFAULT_HOST;
  const requestedPort = options.port ?? DEFAULT_PORT;
  const dataDir = options.dataDir ?? defaultUserDataDir();
  const webDir = options.webDir ?? defaultWebDir();
  const appVersion = options.appVersion ?? DAEMON_VERSION;
  const appPaths: AppPaths = createAppPaths(dataDir);
  const logger = options.logger ?? createLogger({ logsDir: appPaths.logs });
  const access = options.access ?? (await AccessControl.loadOrCreate(dataDir));
  const safeStorage = options.safeStorage ?? (await FileKeySafeStorage.loadOrCreate(dataDir));
  const hub = new EventHub();
  const ownsHttpServer = options.httpServer === undefined;
  const httpServer = options.httpServer ?? createServer();

  logger.info({ userData: appPaths.userData, host, port: requestedPort }, 'OpenScout starting');

  let actualPort = requestedPort;
  const currentPort = (): number => {
    const address = httpServer.address();
    return address !== null && typeof address === 'object' ? address.port : actualPort;
  };

  const runtime = await createDaemonRuntime({
    appPaths,
    httpServer,
    hub,
    logger,
    safeStorage,
    appVersion,
    channelPort: requestedPort,
  });

  setDaemonContext(runtime.context);

  const app = new Hono();
  app.onError(apiErrorHandler(logger));

  app.use('*', hostGuard(currentPort));
  app.use('*', securityHeaders(currentPort));
  app.use('*', sessionAuth(access));

  app.get('/auth', (c) => {
    const token = c.req.query('token');
    if (!access.verifyAccessToken(token)) {
      return c.text('Invalid or missing access token.', 401);
    }
    c.header('Set-Cookie', access.createSessionCookie());
    return c.redirect('/', 302);
  });

  app.get('/health', (c) => {
    const channelServer = runtime.container.channelServer;
    if (channelServer === undefined) {
      return c.json({ error: 'channel unavailable' }, 503);
    }
    const result = channelServer.healthResponse(c.req.header('origin'));
    if (result.status === 403) {
      return c.text('Forbidden origin', 403);
    }
    return c.json(result.body as Record<string, unknown>);
  });

  app.use(
    '/api/*',
    apiGuard(currentPort),
    bodyLimit(),
    databaseContext(runtime.container.core.database.sqlite),
  );
  app.route('/api', apiRoutes);

  // Static SPA assets and index fallback. Unknown /api paths must stay 404.
  app.get('*', serveStatic({ root: webDir }), async (c) => {
    if (c.req.path === '/api' || c.req.path.startsWith('/api/')) {
      return c.json({ error: 'not_found' }, 404);
    }
    try {
      const html = await readFile(`${webDir}/index.html`, 'utf8');
      return c.html(html);
    } catch {
      return c.text(
        'OpenScout Web UI build is missing. Run "pnpm --filter @openscout/web build" first.',
        503,
      );
    }
  });

  const requestListener = getRequestListener(app.fetch);
  httpServer.on('request', requestListener);

  // UI events WebSocket.
  const uiWss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
    perMessageDeflate: false,
  });
  const uiClients = new Set<WebSocket>();
  const uiAlive = new WeakMap<WebSocket, boolean>();

  uiWss.on('connection', (ws) => {
    uiClients.add(ws);
    uiAlive.set(ws, true);
    ws.on('pong', () => {
      uiAlive.set(ws, true);
    });
    ws.on('close', () => {
      uiClients.delete(ws);
      unsubscribe();
    });
    ws.on('error', () => undefined);
    const unsubscribe = hub.subscribe((event, payload) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.send(JSON.stringify({ type: 'event', event, payload }));
      } catch {
        // Drop malformed/large frames per client without affecting the hub.
      }
    });
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'ready' }));
    }
  });

  const pingTimer = setInterval(() => {
    for (const ws of uiClients) {
      if (uiAlive.get(ws) === false) {
        ws.terminate();
        uiClients.delete(ws);
        continue;
      }
      uiAlive.set(ws, false);
      try {
        ws.ping();
      } catch {
        // Socket closed between checks.
      }
    }
  }, PING_INTERVAL_MS);
  pingTimer.unref();

  const upgradeListener = (
    request: IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer,
  ): void => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (!isAllowedHost(request.headers.host, currentPort())) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    if (url.pathname === '/ws/ui') {
      if (!isAllowedOrigin(request.headers.origin, currentPort())) {
        rejectUpgrade(socket, 403, 'Forbidden');
        return;
      }
      if (!access.verifySessionCookie(request.headers.cookie)) {
        rejectUpgrade(socket, 401, 'Unauthorized');
        return;
      }
      uiWss.handleUpgrade(request, socket, head, (ws) => {
        uiWss.emit('connection', ws, request);
      });
      return;
    }
    if (url.pathname === CHANNEL_PATH) {
      const channelServer = runtime.container.channelServer;
      if (channelServer === undefined) {
        rejectUpgrade(socket, 503, 'Service Unavailable');
        return;
      }
      channelServer.handleUpgrade(request, socket, head);
      return;
    }
    rejectUpgrade(socket, 404, 'Not Found');
  };
  httpServer.on('upgrade', upgradeListener);

  await runtime.start();

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      httpServer.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      httpServer.off('error', onError);
      resolve();
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    if (ownsHttpServer) {
      httpServer.listen(requestedPort, host);
    } else if (httpServer.listening) {
      resolve();
    } else {
      httpServer.listen(requestedPort, host);
    }
  });

  const address = httpServer.address();
  actualPort = address !== null && typeof address === 'object' ? address.port : requestedPort;
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  const url = `http://${displayHost}:${actualPort}`;
  const authUrl = `${url}/auth?token=${access.token}`;

  logger.info({ url, port: actualPort }, 'OpenScout daemon listening');

  let stopped = false;
  return {
    host,
    port: actualPort,
    url,
    authUrl,
    dataDir,
    webDir,
    access,
    events: hub,
    runtime,
    httpServer,
    app,
    async stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(pingTimer);
      for (const ws of uiClients) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
      uiClients.clear();
      await new Promise<void>((resolve) => {
        uiWss.close(() => resolve());
      });
      await runtime.stop();
      setDaemonContext(undefined);
      httpServer.off('request', requestListener);
      httpServer.off('upgrade', upgradeListener);
      if (ownsHttpServer && httpServer.listening) {
        await new Promise<void>((resolve) => {
          httpServer.close(() => resolve());
        });
      }
    },
  };
}

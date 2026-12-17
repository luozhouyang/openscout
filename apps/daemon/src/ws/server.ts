import http from 'node:http';

import {
  CHANNEL_HEALTH_PATH,
  CHANNEL_PATH,
  CHANNEL_PROTOCOL_MIN_VERSION,
  CHANNEL_PROTOCOL_VERSION,
  CHANNEL_SERVICE_NAME,
  ChannelHealthSchema,
  ChannelHelloSchema,
  MessageEnvelopeSchema,
  type MessageEnvelope,
} from '@openscout/contracts';
import { AppError } from '@openscout/shared';
import { WebSocket, WebSocketServer } from 'ws';

import type { PairingManager } from '../channel/pairing.ts';

const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
const HELLO_TIMEOUT_MS = 5_000;
const PING_INTERVAL_MS = 20_000;
const EXTENSION_ORIGIN = /^chrome-extension:\/\/([a-p]{32})\/?$/u;

// Close codes for sockets the server rejects or tears down:
//   4000 Replaced         — a newer authenticated socket took over.
//   4001 AUTH_FAILED      — a missing/wrong token or an occupied pairing.
//   4002 Protocol/frame   — invalid frame or hello/protocol error (incl. timeout).
//   4003 PAIRING_DENIED   — approval refused or another approval is pending.
//   4004 Revoked          — the desktop revoked the pairing; terminal, and the
//                           client must not reconnect. Distinct from 4001 so a
//                           revoked close is never mistaken for a bad token.
//   4009 RATE_LIMITED     — too many pairing requests.

export interface ChannelServerOptions {
  pairing: PairingManager;
  onEnvelope: (envelope: MessageEnvelope) => void | Promise<void>;
  onDisconnect?: () => void;
  onStatusChanged?: () => void;
  onError?: (error: unknown) => void;
  appVersion: string;
  port?: number;
  /**
   * Existing HTTP server to share. When set, the channel server does not listen
   * on its own port and the owner must delegate /health and /ws requests via
   * `handleHttpRequest` and `handleUpgrade`.
   */
  attachTo?: http.Server;
  protocolVersion?: number;
  /** Lowest extension protocol accepted; defaults to the contract minimum. */
  minProtocolVersion?: number;
  /**
   * Capabilities this desktop build offers to the extension, echoed on
   * `channel.ready` and `channel.paired`. Omitted from the frames when empty,
   * so a build with no features keeps the previous wire shape.
   */
  features?: string[];
}

export interface ChannelStatus {
  connected: boolean;
  pending: boolean;
  port: number;
}

export interface ChannelServer {
  readonly port: number;
  readonly connectionCount: number;
  send(message: unknown): number;
  getStatus(): ChannelStatus;
  /**
   * Closes the authenticated socket, if any, and runs the disconnect hooks
   * synchronously. Returns whether a socket was closed.
   */
  disconnectActive(code?: number, reason?: string): boolean;
  /** Handles GET /health; returns false when the path is not a channel route. */
  handleHttpRequest(request: http.IncomingMessage, response: http.ServerResponse): boolean;
  /** Builds the /health response for an optional Origin header. */
  healthResponse(origin: string | undefined): { status: 200; body: unknown } | { status: 403 };
  /** Handles an HTTP upgrade for /ws (extension origin only). */
  handleUpgrade(
    request: http.IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer,
  ): void;
  close(): Promise<void>;
}

function extensionIdFromOrigin(origin: string | undefined): string | undefined {
  return origin === undefined ? undefined : EXTENSION_ORIGIN.exec(origin)?.[1];
}

export async function startChannelServer(options: ChannelServerOptions): Promise<ChannelServer> {
  const protocolVersion = options.protocolVersion ?? CHANNEL_PROTOCOL_VERSION;
  const minProtocolVersion = options.minProtocolVersion ?? CHANNEL_PROTOCOL_MIN_VERSION;
  const features = options.features ?? [];

  /**
   * Spread into `channel.ready` / `channel.paired`. An empty feature list adds
   * no fields at all, so older extensions see byte-identical frames.
   */
  function featureFields(): { features?: string[] } {
    return features.length > 0 ? { features } : {};
  }

  const reportError = (error: unknown): void => {
    options.onError?.(error);
  };

  let active: WebSocket | undefined;
  /** Runs the active socket's disconnect path once, without waiting for `close`. */
  let activeDisconnect: (() => void) | undefined;
  let closed = false;
  // Monotonic per-socket sequence, assigned at upgrade. It lets a socket that
  // finishes authentication late detect that a newer connection already
  // authenticated and must not clobber it.
  let connectionSequence = 0;
  let latestAuthenticatedSequence = 0;
  const alive = new WeakMap<WebSocket, boolean>();

  const attachedServer = options.attachTo;
  const httpServer = attachedServer ?? http.createServer();

  function healthResponse(
    origin: string | undefined,
  ): { status: 200; body: unknown } | { status: 403 } {
    if (origin !== undefined && extensionIdFromOrigin(origin) === undefined) {
      return { status: 403 };
    }
    return {
      status: 200,
      body: ChannelHealthSchema.parse({
        service: CHANNEL_SERVICE_NAME,
        protocolVersion,
        minProtocolVersion,
        appVersion: options.appVersion,
        auth: options.pairing.status().auth,
      }),
    };
  }

  function handleHttpRequest(
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ): boolean {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method !== 'GET' || url.pathname !== CHANNEL_HEALTH_PATH) {
      if (attachedServer === undefined) {
        response.writeHead(404);
        response.end();
      }
      return false;
    }

    const result = healthResponse(request.headers.origin);
    if (result.status === 403) {
      response.writeHead(403);
      response.end();
      return true;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(result.body));
    return true;
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD_BYTES,
    perMessageDeflate: false,
  });

  function handleUpgrade(
    request: http.IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer,
  ): void {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const extensionId = extensionIdFromOrigin(request.headers.origin);
    if (url.pathname !== CHANNEL_PATH || extensionId === undefined) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (websocket) => {
      const sequence = (connectionSequence += 1);
      handleConnection(websocket, extensionId, sequence);
    });
  }

  if (attachedServer === undefined) {
    httpServer.on('request', (request, response) => {
      handleHttpRequest(request, response);
    });
    httpServer.on('upgrade', handleUpgrade);
  }

  function safeSend(websocket: WebSocket, message: unknown): void {
    if (websocket.readyState !== WebSocket.OPEN) {
      return;
    }
    websocket.send(JSON.stringify(message));
  }

  function closeWithError(
    websocket: WebSocket,
    code: string,
    message: string,
    closeCode: number,
  ): void {
    safeSend(websocket, { type: 'channel.error', code, message });
    websocket.close(closeCode, code);
  }

  function handleConnection(websocket: WebSocket, extensionId: string, sequence: number): void {
    let authenticated = false;
    let disconnecting = false;
    let envelopeQueue: Promise<void> = Promise.resolve();
    const helloTimer = setTimeout(() => {
      closeWithError(websocket, 'PROTOCOL_MISMATCH', 'channel.hello timeout', 4002);
    }, HELLO_TIMEOUT_MS);
    helloTimer.unref();

    alive.set(websocket, true);
    websocket.on('pong', () => {
      alive.set(websocket, true);
    });

    const markAuthenticated = (): void => {
      // A socket that finishes authenticating after a newer one already
      // authenticated is stale: keep the newer connection and drop this one.
      if (sequence < latestAuthenticatedSequence) {
        websocket.close(4000, 'Replaced');
        return;
      }
      latestAuthenticatedSequence = sequence;
      if (active !== undefined && active !== websocket) {
        active.close(4000, 'Replaced');
      }
      active = websocket;
      activeDisconnect = handleFailure;
      authenticated = true;
      options.onStatusChanged?.();
    };

    const handleFailure = (): void => {
      if (disconnecting) {
        return;
      }
      disconnecting = true;
      if (active === websocket) {
        active = undefined;
        activeDisconnect = undefined;
        options.onDisconnect?.();
      }
      options.onStatusChanged?.();
    };

    websocket.on('message', (data, isBinary) => {
      if (isBinary) {
        websocket.close(1003, 'Text frames only');
        return;
      }

      let message: unknown;
      try {
        message = JSON.parse(data.toString());
      } catch {
        closeWithError(websocket, 'INVALID_MESSAGE', 'Frame is not JSON', 4002);
        return;
      }

      if (!authenticated) {
        const hello = ChannelHelloSchema.safeParse(message);
        if (!hello.success) {
          closeWithError(websocket, 'INVALID_MESSAGE', 'Invalid channel.hello', 4002);
          return;
        }
        if (
          hello.data.protocolVersion < minProtocolVersion ||
          hello.data.protocolVersion > protocolVersion
        ) {
          closeWithError(websocket, 'PROTOCOL_MISMATCH', 'Protocol version mismatch', 4002);
          return;
        }
        clearTimeout(helloTimer);
        void authenticate(
          websocket,
          extensionId,
          hello.data.extensionVersion,
          hello.data.token,
          hello.data.repair === true,
        ).then((ok) => {
          if (ok) {
            markAuthenticated();
          }
        }, reportError);
        return;
      }

      const envelope = MessageEnvelopeSchema.safeParse(message);
      if (!envelope.success) {
        reportError(
          new AppError('INVALID_DATA', 'Channel envelope failed validation', {
            cause: envelope.error,
          }),
        );
        return;
      }

      envelopeQueue = envelopeQueue
        .then(() => options.onEnvelope(envelope.data))
        .catch((error: unknown) => {
          reportError(error);
        });
    });

    async function authenticate(
      websocket: WebSocket,
      extensionId: string,
      extensionVersion: string,
      token: string | undefined,
      repair: boolean,
    ): Promise<boolean> {
      const result = await options.pairing.authenticate(extensionId, token);
      if (result.kind === 'ok') {
        safeSend(websocket, {
          type: 'channel.ready',
          protocolVersion,
          minProtocolVersion,
          ...featureFields(),
        });
        return true;
      }
      if (result.kind === 'unauthorized' && !repair) {
        closeWithError(websocket, 'AUTH_FAILED', 'Token rejected', 4001);
        return false;
      }
      // An `unauthorized` result with `repair: true` falls through to pairing:
      // the user explicitly asked to re-authorize this extension, so raise the
      // normal approval dialog and let approval overwrite the stale pairing
      // instead of dead-ending with AUTH_FAILED.
      // `occupied` means a different extension ID is asking to connect (for
      // example after loading a fresh unpacked build). Raise the normal pairing
      // dialog instead of dead-ending: the user must approve the replacement,
      // and `respondToPairing` makes the new extension the paired one.

      const begin = options.pairing.beginPairing(extensionId, extensionVersion);
      if (begin.kind === 'busy') {
        closeWithError(websocket, 'PAIRING_DENIED', 'Another approval is pending', 4003);
        return false;
      }
      if (begin.kind === 'rate-limited') {
        closeWithError(websocket, 'RATE_LIMITED', 'Too many pairing requests', 4009);
        return false;
      }

      safeSend(websocket, {
        type: 'channel.pairing',
        protocolVersion,
        requestId: begin.request.requestId,
      });
      const decision = await begin.decision;
      if (!decision.approved) {
        closeWithError(websocket, 'PAIRING_DENIED', 'Pairing was not approved', 4003);
        return false;
      }
      safeSend(websocket, {
        type: 'channel.paired',
        protocolVersion,
        minProtocolVersion,
        token: decision.token,
        ...featureFields(),
      });
      return true;
    }

    websocket.on('close', handleFailure);
    websocket.on('error', (error) => {
      reportError(error);
      handleFailure();
    });
  }

  const pingTimer = setInterval(() => {
    for (const websocket of wss.clients) {
      if (alive.get(websocket) === false) {
        websocket.terminate();
        continue;
      }
      alive.set(websocket, false);
      websocket.ping();
    }
  }, PING_INTERVAL_MS);
  pingTimer.unref();

  if (attachedServer === undefined) {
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
      httpServer.listen(options.port ?? 47831, '127.0.0.1');
    });
  }

  const currentPort = (): number => {
    const address = httpServer.address();
    return address !== null && typeof address === 'object' ? address.port : (options.port ?? 47831);
  };

  return {
    get port() {
      return currentPort();
    },
    get connectionCount() {
      return active === undefined ? 0 : 1;
    },
    send(message: unknown): number {
      if (active === undefined || active.readyState !== WebSocket.OPEN) {
        return 0;
      }
      active.send(JSON.stringify(message));
      return 1;
    },
    getStatus(): ChannelStatus {
      return {
        connected: active !== undefined,
        pending: options.pairing.pendingRequest !== undefined,
        port: currentPort(),
      };
    },
    disconnectActive(code = 4004, reason = 'Revoked'): boolean {
      const websocket = active;
      if (websocket === undefined) {
        return false;
      }
      // Signal revocation with an explicit frame so the extension forgets its
      // token and stops reconnecting instead of treating the close as a
      // transient transport drop and retrying the revoked token.
      safeSend(websocket, {
        type: 'channel.error',
        code: 'REVOKED',
        message: 'Authorization was revoked',
      });
      // Run the disconnect path first so the hooks fire once and synchronously,
      // then close the socket; the later `close` event is ignored because the
      // socket already marked itself as disconnecting.
      activeDisconnect?.();
      websocket.close(code, reason);
      return true;
    },
    handleHttpRequest,
    healthResponse,
    handleUpgrade,
    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      clearInterval(pingTimer);
      for (const websocket of wss.clients) {
        websocket.terminate();
      }
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
      if (attachedServer === undefined) {
        await new Promise<void>((resolve) => {
          httpServer.close(() => resolve());
        });
      }
    },
  };
}

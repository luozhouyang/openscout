import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import type { ReportWriterPort } from '@product-scout/core';
import {
  createCoreContainer,
  type CollectionTransport,
  type CoreContainer,
} from '@product-scout/core/container';
import { createExtensionCollectionGateway } from '@product-scout/connectors';
import {
  QUICK_ADD_FEATURE,
  QUICK_COLLECT_ACK_ENVELOPE_TYPE,
  QUICK_COLLECT_ENVELOPE_TYPE,
  SESSION_CAPTURE_FEATURE,
  SESSION_COLLECT_ACK_ENVELOPE_TYPE,
  SESSION_COLLECT_ENVELOPE_TYPE,
} from '@product-scout/contracts';
import type {
  CollectResultPayload,
  MessageEnvelope,
  SessionCollectAckPayload,
} from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';
import type { Logger } from 'pino';

import { createAppPaths, type AppPaths } from '../app-paths';
import { ExtensionGateway } from '../channel/gateway.ts';
import { PairingManager } from '../channel/pairing.ts';
import { createQuickHandler } from '../channel/quick-handler.ts';
import { startChannelServer, type ChannelServer } from '../channel/server.ts';
import { createSessionHandler } from '../channel/session-handler.ts';
import { ChannelStateStore } from '../channel/state-store.ts';

/**
 * Desktop composition root.
 *
 * Owns the resources whose lifetime is the application process: the SQLite
 * handle (through the core container), the browser channel WebSocket server
 * and the extension gateway. The IPC router is intentionally not imported
 * here; Task 1.2 registers handlers against this container.
 */

export interface DesktopContainerOptions {
  /** Defaults to `createAppPaths()`. */
  appPaths?: AppPaths;
  /** Defaults to `<userData>/database/product-intelligence.sqlite`. */
  databasePath?: string;
  /** Packaged builds pass `<resources>/drizzle`. */
  migrationsFolder?: string;
  runMigrations?: boolean;
  logger?: Logger;
  now?: () => Date;
  /** Persists finalized research documents (the desktop ReportService adapter). */
  reportWriter?: ReportWriterPort;
  /** Fixed production port; tests pass 0 for an ephemeral port. */
  channelPort?: number;
  appVersion?: string;
  /** Injected in tests; otherwise created from `<userData>/channel/state.json`. */
  pairing?: PairingManager;
  /** Notifies the main process so it can forward `extension.statusChanged`. */
  onStatusChanged?: () => void;
  /** Reveals/focuses the desktop window when the extension requests it. */
  onFocusRequested?: () => void;
  /**
   * Internal bridge used by `createDesktopContainer`: the gateway is created
   * before the server so the core transport can reference it. Not part of the
   * public shutdown contract.
   */
  onServerChanged?: (server: ChannelServer | undefined) => void;
}

export class DesktopContainer {
  readonly appPaths: AppPaths;
  readonly core: CoreContainer;
  readonly gateway: ExtensionGateway;
  readonly databasePath: string;
  readonly pairing: PairingManager;

  private readonly logger: Logger | undefined;
  private readonly onServerChanged: ((server: ChannelServer | undefined) => void) | undefined;
  private readonly channelPort: number;
  private readonly appVersion: string;
  private readonly onStatusChanged: (() => void) | undefined;
  private readonly quickHandler: ReturnType<typeof createQuickHandler>;
  private readonly sessionHandler: ReturnType<typeof createSessionHandler>;
  private readonly unsubscribeGateway: () => void;
  private server: ChannelServer | undefined;
  private startPromise: Promise<void> | undefined;
  private stopPromise: Promise<void> | undefined;
  /** True until the first authenticated envelope of a (re)connection. */
  private awaitingReconnect = true;

  constructor(
    appPaths: AppPaths,
    core: CoreContainer,
    gateway: ExtensionGateway,
    options: DesktopContainerOptions = {},
  ) {
    this.appPaths = appPaths;
    this.core = core;
    this.gateway = gateway;
    this.databasePath = options.databasePath ?? defaultDatabasePath(appPaths);
    this.logger = options.logger;
    this.onServerChanged = options.onServerChanged;
    this.channelPort = options.channelPort ?? 47831;
    this.appVersion = options.appVersion ?? '0.0.0';
    this.onStatusChanged = options.onStatusChanged;
    this.pairing =
      options.pairing ??
      new PairingManager({
        store: new ChannelStateStore(join(appPaths.userData, 'channel', 'state.json')),
      });
    // Created once so the quota window spans every quick-add envelope; a fresh
    // handler per envelope would reset the sliding window on each delivery.
    this.quickHandler = createQuickHandler({
      ingest: (payload) => this.core.collectionService.ingestQuickCollect(payload),
      sendAck: (payload) => {
        this.server?.send({
          id: randomUUID(),
          version: '1',
          type: QUICK_COLLECT_ACK_ENVELOPE_TYPE,
          timestamp: new Date().toISOString(),
          source: 'desktop',
          target: 'extension',
          correlationId: payload.quickId,
          payload: { ...payload },
        });
      },
    });
    // One handler per container so the session-batch quota window spans the
    // whole process rather than resetting on every envelope.
    this.sessionHandler = createSessionHandler({
      ingest: (payload) => this.core.collectionService.ingestSessionBatch(payload),
      sendAck: (payload: SessionCollectAckPayload) => {
        this.server?.send({
          id: randomUUID(),
          version: '1',
          type: SESSION_COLLECT_ACK_ENVELOPE_TYPE,
          timestamp: new Date().toISOString(),
          source: 'desktop',
          target: 'extension',
          correlationId: payload.sessionId,
          payload: { ...payload },
        });
      },
    });
    this.unsubscribeGateway = gateway.onEvent((event) => {
      if (event.type === 'task.completed') {
        this.core.collectionService.handleCompleted(event.taskId);
      } else if (event.type === 'task.failed') {
        this.core.collectionService.handleFailed(event.taskId, event.error);
      }
    });
  }

  get events() {
    return this.core.events;
  }

  get channelStatus() {
    return (
      this.server?.getStatus() ?? {
        connected: false,
        pending: this.pairing.pendingRequest !== undefined,
        port: this.channelPort,
      }
    );
  }

  /** Closes the authenticated socket, if any. Returns whether one was open. */
  disconnectChannel(code = 4004, reason = 'Revoked'): boolean {
    return this.server?.disconnectActive(code, reason) ?? false;
  }

  /**
   * Revokes the current pairing and immediately terminates the live
   * authenticated socket, so a revoked extension cannot keep exchanging
   * envelopes until the transport drops on its own.
   */
  async revokePairing(): Promise<boolean> {
    // Clear the pairing first so a reconnect racing the close cannot
    // re-authenticate with the just-revoked token, then terminate the socket.
    const revoked = await this.pairing.revoke();
    this.disconnectChannel(4004, 'Revoked');
    return revoked;
  }

  /**
   * Starts the browser channel server. Idempotent.
   */
  start(): Promise<void> {
    if (this.startPromise === undefined) {
      this.startPromise = this.startServer().catch((error: unknown) => {
        this.startPromise = undefined;
        throw error;
      });
    }
    return this.startPromise;
  }

  private async startServer(): Promise<void> {
    if (this.server !== undefined) {
      return;
    }

    await this.pairing.load();
    const server = await startChannelServer({
      pairing: this.pairing,
      port: this.channelPort,
      appVersion: this.appVersion,
      // Advertised to the extension so it can gate Quick Add and user-assisted
      // capture entry points.
      features: [QUICK_ADD_FEATURE, SESSION_CAPTURE_FEATURE],
      onEnvelope: (envelope) => this.handleEnvelope(envelope),
      onDisconnect: () => {
        this.awaitingReconnect = true;
        this.gateway.handleDisconnect();
      },
      onStatusChanged: () => {
        this.onStatusChanged?.();
      },
      onError: (error) => {
        this.logger?.error({ err: error }, 'browser channel error');
      },
    });

    this.server = server;
    this.onServerChanged?.(server);
    this.logger?.info({ port: server.port }, 'browser channel listening');

    const recovered = this.core.collectionService.recoverInterruptedTasks();
    if (recovered.length > 0) {
      this.logger?.info(
        { taskIds: recovered },
        'paused collection tasks interrupted by the previous process',
      );
    }
  }

  /**
   * Routes one authenticated extension envelope.
   *
   * Collection chunks feed the core collection service *before* the gateway
   * settles its pending promise, so a caller awaiting `gateway.sendTask` sees
   * the chunk already persisted. On ingestion failure the chunk is deliberately
   * not counted as delivered: a synthetic `task.failed` settles the gateway
   * with a retryable error and moves the research task out of `running`.
   */
  async handleEnvelope(envelope: MessageEnvelope): Promise<void> {
    if (envelope.source !== 'extension' || envelope.target !== 'desktop') {
      return;
    }

    if (this.awaitingReconnect) {
      this.awaitingReconnect = false;
      void this.core.collectionService.retryWaitingTasks().catch((error: unknown) => {
        this.logger?.error({ err: error }, 'failed to resume waiting collection tasks');
      });
    }

    try {
      if (envelope.type === QUICK_COLLECT_ENVELOPE_TYPE) {
        await this.quickHandler.handle(envelope);
        return;
      }

      if (envelope.type === SESSION_COLLECT_ENVELOPE_TYPE) {
        await this.sessionHandler.handle(envelope);
        return;
      }

      if (envelope.type === 'collect.result') {
        try {
          await this.core.collectionService.handleResult(envelope.payload as CollectResultPayload);
        } catch (error) {
          this.logger?.error(
            { err: error, taskId: readTaskId(envelope) },
            'collection chunk ingestion failed',
          );
          this.failIngestion(envelope, error);
          return;
        }

        this.gateway.handleEnvelope(envelope);
        return;
      }

      this.gateway.handleEnvelope(envelope);
    } catch (error) {
      this.logger?.error(
        { err: error, type: envelope.type },
        'failed to handle extension envelope',
      );
    }
  }

  /**
   * Converts an ingestion rejection into the same `task.failed` control event
   * the extension uses, so the gateway rejects `sendTask` with a retryable
   * error instead of quietly counting the chunk.
   */
  private failIngestion(envelope: MessageEnvelope, error: unknown): void {
    const taskId = readTaskId(envelope);
    if (taskId === undefined) {
      // Without an id we cannot target one pending task; reject every in-flight
      // task rather than leaving the gateway promise unresolved forever.
      this.logger?.warn(
        { envelopeId: envelope.id },
        'ingestion failed without a task id; rejecting all pending extension tasks',
      );
      this.gateway.handleDisconnect();
      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    this.gateway.handleEnvelope({
      ...envelope,
      id: `${envelope.id}:ingestion-failed`,
      type: 'task.failed',
      timestamp: new Date().toISOString(),
      payload: { taskId, error: `INGESTION_FAILED: ${message}` },
    });
  }

  /** Closes the socket server, rejects in-flight tasks and the database. */
  stop(): Promise<void> {
    if (this.stopPromise === undefined) {
      this.stopPromise = this.stopResources();
    }
    return this.stopPromise;
  }

  private async stopResources(): Promise<void> {
    this.unsubscribeGateway();

    const server = this.server;
    this.server = undefined;
    this.onServerChanged?.(undefined);
    if (server !== undefined) {
      try {
        await server.close();
      } catch (error) {
        this.logger?.warn({ err: error }, 'failed to close browser channel');
      }
    }

    this.gateway.dispose();
    // Let dispatch loops observe the rejected pending tasks before the SQLite
    // handle disappears.
    await this.core.collectionService.whenAllIdle().catch(() => undefined);
    this.core.events.clear();
    this.core.close();
  }
}

function defaultDatabasePath(appPaths: AppPaths): string {
  return join(appPaths.database, 'product-intelligence.sqlite');
}

/**
 * Writes one envelope to the channel server, failing fast when no authenticated
 * extension socket can accept it. `ChannelServer.send` reports `0` for that
 * case; turning it into a retryable `BROWSER_DISCONNECTED` lets the gateway
 * settle the dispatch immediately instead of waiting out the accept timeout.
 */
export function sendToChannel(server: ChannelServer | undefined, envelope: MessageEnvelope): void {
  if (server === undefined) {
    throw new AppError('BROWSER_DISCONNECTED', 'Browser channel server is not running', {
      retryable: true,
    });
  }
  if (server.send(envelope) === 0) {
    throw new AppError('BROWSER_DISCONNECTED', 'Browser extension is not connected', {
      retryable: true,
    });
  }
}

function readTaskId(envelope: MessageEnvelope): string | undefined {
  const payload = envelope.payload;
  if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
    const taskId = (payload as Record<string, unknown>)['taskId'];
    if (typeof taskId === 'string' && taskId.length > 0) {
      return taskId;
    }
  }
  return typeof envelope.correlationId === 'string' && envelope.correlationId.length > 0
    ? envelope.correlationId
    : undefined;
}

/**
 * Builds the desktop container. The gateway is created first so the core
 * collection service can dispatch through it; the server is started explicitly
 * after the Electron app is ready (see `main/index.ts`).
 */
export function createDesktopContainer(options: DesktopContainerOptions = {}): DesktopContainer {
  const appPaths = options.appPaths ?? createAppPaths();
  const databasePath = options.databasePath ?? defaultDatabasePath(appPaths);

  // The gateway is created before the server because the core transport and the
  // gateway's own send path must exist during container construction. The
  // holder lets the server be attached later without exposing mutable state.
  const holder: { server: ChannelServer | undefined } = { server: undefined };

  const gateway = new ExtensionGateway({
    send: (envelope) => sendToChannel(holder.server, envelope),
    ...(options.onFocusRequested === undefined
      ? {}
      : { onFocusRequested: options.onFocusRequested }),
  });

  const transport: CollectionTransport = {
    sendTask: (request) => gateway.sendTask(request),
    sendControl: (request) => gateway.sendControl(request),
  };

  // Marketplace connectors share the same task transport, so connector-driven
  // collection and research-driven collection go through one extension path.
  const marketplaceGateway = createExtensionCollectionGateway({
    sendTask: (request) =>
      gateway.sendTask({
        platform: request.platform,
        action: request.action,
        url: request.url,
        ...(request.query === undefined ? {} : { query: request.query }),
        ...(request.maxItems === undefined ? {} : { maxItems: request.maxItems }),
        ...(request.checkpoint === undefined ? {} : { checkpoint: request.checkpoint }),
      }),
  });

  const core = createCoreContainer({
    databasePath,
    runMigrations: options.runMigrations ?? true,
    ...(options.migrationsFolder === undefined
      ? {}
      : { migrationsFolder: options.migrationsFolder }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.reportWriter === undefined ? {} : { reportWriter: options.reportWriter }),
    transport,
    marketplaceGateway,
  });

  return new DesktopContainer(appPaths, core, gateway, {
    ...options,
    onServerChanged: (server) => {
      holder.server = server;
    },
  });
}

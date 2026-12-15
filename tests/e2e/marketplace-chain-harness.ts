import { chromium, type BrowserContext, type Response } from '@playwright/test';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import {
  CHANNEL_PORT,
  type CollectAction,
  type CollectResultPayload,
  type MessageEnvelope,
  type ResearchTask,
  type TaskStatus,
} from '@product-scout/contracts';
import { createDatabase, type DatabaseHandle } from '@product-scout/database';
import { AppError } from '@product-scout/shared';

import {
  ExtensionGateway,
  type CollectResult,
  type CollectTaskRequest,
} from '../../apps/desktop/src/main/channel/gateway.ts';
import {
  PairingManager,
  type PairingRequest,
} from '../../apps/desktop/src/main/channel/pairing.ts';
import {
  startChannelServer,
  type ChannelServer,
} from '../../apps/desktop/src/main/channel/server.ts';
import { ChannelStateStore } from '../../apps/desktop/src/main/channel/state-store.ts';
import {
  CollectionService,
  extensionTaskId,
  type CollectionTransport,
  type CollectionTransportRequest,
  type CollectionTransportResult,
} from '../../packages/core/src/services/collection-service.ts';
import {
  resolveMarketplaceFixtureRoute,
  routeMarketplaceRequest,
  startFixtureHttpsServer,
  startFixtureServer,
  type FixtureHttpsRequest,
  type FixtureHttpsServer,
  type FixturePage,
  type FixturePlatform,
  type FixtureRoute,
  type FixtureServer,
} from './fixtures-server.ts';

/**
 * Real marketplace collection chain harness.
 *
 * This assembles the production pieces the desktop app uses for collection:
 *
 *   Chromium + built MV3 extension -> channel server -> ExtensionGateway
 *     -> CollectionService -> data pipeline -> file SQLite
 *
 * It deliberately does not launch Electron. Page extraction still happens in
 * the real extension background (task dispatch, tabs, content scripts), and
 * desktop ingestion still goes through the real channel envelope routing.
 *
 * The harness is only available when the extension is built, a Playwright
 * Chromium binary is installed and the production channel port is free. The
 * specs convert `MarketplaceChainUnavailableError` into a skip with the returned
 * hint, mirroring `channel-connection.spec.ts`.
 */

const PROJECT_ROOT = process.cwd();
const EXTENSION_DIR = resolve(PROJECT_ROOT, 'apps/extension/dist/chrome-mv3');
const CONNECTION_TIMEOUT_MS = 45_000;
const TASK_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 100;
const MAX_CAPTURED_DOCUMENTS = 6;
const MARKETPLACE_HOSTS = ['www.etsy.com', 'etsy.com', 'www.temu.com', 'temu.com'] as const;
const openssl = promisify(execFile);

const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'completed',
  'partial',
  'failed',
  'cancelled',
]);

export class MarketplaceChainUnavailableError extends Error {
  constructor(
    readonly reason: string,
    readonly hint: string,
  ) {
    super(`${reason} ${hint}`);
    this.name = 'MarketplaceChainUnavailableError';
  }
}

export interface MarketplaceChainHarnessOptions {
  /**
   * Serve captured marketplace HTML instead of reaching the live sites. Live
   * smoke passes `false` and stays opt-in at the spec level.
   */
  fixtureRouting: boolean;
  /** Defaults to the production loopback port the extension CSP allows. */
  port?: number;
  /**
   * Built MV3 extension directory. Tests that run beside a live desktop may
   * copy the build and point its channel port at an isolated harness port.
   */
  extensionDir?: string;
  /**
   * Optional persistent Chromium profile directory. Live authenticated runs
   * pass a copy of a signed-in browser profile so sessions stay out of the
   * repository and are never shared with a running desktop Chrome instance.
   */
  profileDir?: string;
  /** Optional browser channel (for example `chrome` for a real Chrome build). */
  channel?: string;
}

export interface SearchTaskOptions {
  /**
   * Record cap. The content runtime truncates the first page to this many
   * records and the dispatcher stops once it is reached.
   */
  maxItems?: number;
  /**
   * Per-task page cap forwarded to the extension dispatcher. Use this (not a
   * one-record `maxItems`) when the test needs one complete page.
   */
  maxPages?: number;
  timeoutMs?: number;
}

export interface TaskLimitOverrides {
  maxItems?: number;
  maxPages?: number;
}

/**
 * Applies per-task limits to the gateway request.
 *
 * `CollectionService` owns the research task and does not expose these
 * extension-only limits, so the harness maps them by platform-scoped extension
 * task id. Exported so the mapping itself can be asserted without a browser.
 */
export function withTaskLimits(
  request: CollectTaskRequest,
  limits: TaskLimitOverrides | undefined,
): CollectTaskRequest {
  if (limits === undefined) {
    return request;
  }
  return {
    ...request,
    ...(limits.maxItems === undefined ? {} : { maxItems: limits.maxItems }),
    ...(limits.maxPages === undefined ? {} : { maxPages: limits.maxPages }),
  };
}

export interface PageTaskOptions {
  maxItems?: number;
}

export interface ReviewTaskOptions extends PageTaskOptions {
  maxPages?: number;
  timeoutMs?: number;
}

export interface SearchTaskRun {
  taskId: string;
  /** Platform-scoped extension task id: `<researchTaskId>::<platform>`. */
  extensionTaskId: string;
  status: TaskStatus;
  /** Records the gateway received from the extension for every chunk. */
  records: unknown[];
  warnings: string[];
  chunkCount: number;
  error?: string;
}

export interface PageTaskError {
  code?: string;
  extensionErrorCode?: string;
  retryable?: boolean;
  message: string;
}

export type PageTaskRun =
  | {
      ok: true;
      taskId: string;
      records: unknown[];
      warnings: string[];
      chunkCount: number;
      nextCheckpoint?: string;
    }
  | {
      ok: false;
      taskId: string;
      records: [];
      warnings: [];
      chunkCount: 0;
      error: PageTaskError;
    };

export interface DbListingRow {
  platformId: string;
  externalId: string;
  title: string;
  url: string;
  price: number | null;
  currency: string | null;
  sellerId: string | null;
  imageUrls: string[];
}

export interface DbReviewRow {
  externalId: string;
  listingId: string;
  platformId: string;
  listingExternalId: string;
  rating: number;
  content: string;
}

export interface DbSellerRow {
  platformId: string;
  externalId: string;
  name: string | null;
  country: string | null;
  shopUrl: string | null;
  metadata: Record<string, unknown>;
}

export interface DbChunkRow {
  taskId: string;
  pageIndex: number;
  chunkIndex: number;
  processedAt: string | null;
  /** Raw collect.result envelope payload retained for audit/replay. */
  payload: string;
}

export interface DbSnapshot {
  listings: DbListingRow[];
  reviews: DbReviewRow[];
  sellers: DbSellerRow[];
  chunks: DbChunkRow[];
}

export interface CapturedPage {
  url: string;
  status?: number;
  html: string;
}

export interface MarketplaceChainHarness {
  readonly port: number;
  readonly dbPath: string;
  readonly rootDir: string;
  readonly fixtures: FixtureServer;
  /** Drives a search through CollectionService.createTask/start. */
  runSearchTask(
    platform: FixturePlatform,
    goal: string,
    options?: SearchTaskOptions,
  ): Promise<SearchTaskRun>;
  /**
   * Drives a `mode: reviews` research task through CollectionService.
   *
   * This is the path the product Reviews card uses: the task is created and
   * started in the background with the bounded review budget, so the test sees
   * the same priority, checkpoint and ingestion behaviour as the app.
   */
  runReviewsTask(
    platform: FixturePlatform,
    listingUrl: string,
    options?: ReviewTaskOptions,
  ): Promise<SearchTaskRun>;
  /** Drives detail/reviews through the real ExtensionGateway.sendTask path. */
  runPageTask(
    platform: FixturePlatform,
    action: CollectAction,
    url: string,
    options?: PageTaskOptions,
  ): Promise<PageTaskRun>;
  readDb(): DbSnapshot;
  /** Closes and reopens the SQLite file; proves rows are durable on disk. */
  reopenDb(): Promise<DbSnapshot>;
  /** Replays the last captured chunk through the production ingestion path. */
  replayChunk(extensionTask: string): Promise<void>;
  fixturePage(platform: FixturePlatform, name: string): Promise<FixturePage>;
  /** Serve a failure page (captcha/forbidden) for one otherwise-valid URL. */
  routeFixture(url: string, platform: FixturePlatform, name: string): void;
  /** HTML captured from document responses, for live-smoke failure artifacts. */
  capturedPages(): Promise<CapturedPage[]>;
  /** Fixture pages actually served by the local HTTPS origin, in order. */
  servedFixtures(): readonly FixtureHttpsRequest[];
  /**
   * Clears the extension's captcha/cooldown pause for a platform via the same
   * internal message the options UI uses. Lets one spec exercise captcha and
   * forbidden pages independently without a user-driven recovery step.
   */
  clearPacing(platform: FixturePlatform): Promise<void>;
  /** Last envelope/channel error observed by the harness, if any. */
  lastChannelError(): string | undefined;
  close(): Promise<void>;
}

interface RawListingRow {
  platform_id: string;
  external_id: string;
  title: string;
  url: string;
  price: number | null;
  currency: string | null;
  seller_id: string | null;
  image_urls_json: string;
}

interface RawReviewRow {
  external_id: string;
  listing_id: string;
  platform_id: string;
  listing_external_id: string;
  rating: number;
  content: string;
}

interface RawSellerRow {
  platform: string;
  external_id: string;
  name: string | null;
  country: string | null;
  shop_url: string | null;
  metadata_json: string;
}

interface RawChunkRow {
  task_id: string;
  page_index: number;
  chunk_index: number;
  processed_at: string | null;
  payload: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, milliseconds);
  });
}

function chromiumAvailable(): boolean {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

function isUnavailableLaunchError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /ENOENT|Executable doesn't exist|not found|Missing X server|cannot open display|missing dependencies|browser was not found/i.test(
    message,
  );
}

/** Probes the loopback port without keeping it bound. */
function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const probe = net.createServer();
    probe.once('error', () => {
      resolvePromise(false);
    });
    probe.once('listening', () => {
      probe.close(() => resolvePromise(true));
    });
    probe.listen(port, '127.0.0.1');
  });
}

function describeError(error: unknown): PageTaskError {
  if (error instanceof AppError) {
    const extensionErrorCode = isRecord(error.context)
      ? error.context['extensionErrorCode']
      : undefined;
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      ...(typeof extensionErrorCode === 'string' ? { extensionErrorCode } : {}),
    };
  }
  return {
    message: error instanceof Error ? error.message : String(error),
    ...(error instanceof Error && error.name !== 'Error' ? { code: error.name } : {}),
  };
}

function readTaskId(envelope: MessageEnvelope): string | undefined {
  if (isRecord(envelope.payload)) {
    const taskId = envelope.payload['taskId'];
    if (typeof taskId === 'string' && taskId.length > 0) {
      return taskId;
    }
  }
  return typeof envelope.correlationId === 'string' && envelope.correlationId.length > 0
    ? envelope.correlationId
    : undefined;
}

function parseStringArray(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string')
      : [];
  } catch {
    return [];
  }
}

function parseJsonObject(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

class Harness implements MarketplaceChainHarness {
  readonly port: number;
  readonly dbPath: string;
  readonly fixtures: FixtureServer;

  private database: DatabaseHandle;
  private collection: CollectionService;
  private readonly gateway: ExtensionGateway;
  readonly rootDir: string;
  private readonly fixtureRouting: boolean;
  private readonly extensionDir: string;
  private readonly profileDir: string | undefined;
  private readonly channel: string | undefined;
  private readonly capturedEnvelopes = new Map<string, MessageEnvelope[]>();
  private readonly gatewayResults = new Map<string, CollectResult>();
  private readonly searchLimits = new Map<string, TaskLimitOverrides>();
  private readonly fixtureOverrides = new Map<string, FixtureRoute>();
  private readonly routeServed: FixtureHttpsRequest[] = [];
  private readonly documentCaptures = new Map<string, CapturedPage>();
  private server: ChannelServer | undefined;
  private httpsFixtures: FixtureHttpsServer | undefined;
  private context: BrowserContext | undefined;
  private extensionId: string | undefined;
  private channelError: unknown;
  private pageTaskSequence = 0;
  private replaySequence = 0;
  private closed = false;

  constructor(options: MarketplaceChainHarnessOptions, rootDir: string, fixtures: FixtureServer) {
    this.rootDir = rootDir;
    this.fixtures = fixtures;
    this.port = options.port ?? CHANNEL_PORT;
    this.fixtureRouting = options.fixtureRouting;
    this.extensionDir = options.extensionDir ?? EXTENSION_DIR;
    this.profileDir = options.profileDir;
    this.channel = options.channel;
    this.dbPath = join(rootDir, 'marketplace.sqlite');

    // Production migration path: omit `migrationsFolder` so the database
    // package resolves its own default exactly as the desktop build does.
    this.database = createDatabase({ path: this.dbPath, runMigrations: true });

    this.gateway = new ExtensionGateway({
      send: (envelope) => this.sendToExtension(envelope),
    });
    this.collection = this.createCollection();

    this.gateway.onEventType('task.completed', (event) => {
      this.collection.handleCompleted(event.taskId);
    });
    this.gateway.onEventType('task.failed', (event) => {
      if (event.type === 'task.failed') {
        this.collection.handleFailed(event.taskId, event.error);
      }
    });
  }

  async start(): Promise<void> {
    if (this.fixtureRouting) {
      const certificate = await this.createTlsCertificate();
      this.httpsFixtures = await startFixtureHttpsServer({
        cert: certificate.cert,
        key: certificate.key,
        resolve: (url) => this.resolveFixtureRoute(url),
      });
    }

    const pairing = new PairingManager({
      store: new ChannelStateStore(join(this.rootDir, 'channel', 'state.json')),
    });
    await pairing.load();
    pairing.on('pairingRequest', (request: PairingRequest) => {
      void pairing.respondToPairing(request.requestId, true);
    });

    try {
      this.server = await startChannelServer({
        port: this.port,
        pairing,
        appVersion: '0.1.0',
        onEnvelope: (envelope) => this.routeEnvelope(envelope),
        onDisconnect: () => {
          this.gateway.handleDisconnect();
        },
        onError: (error) => {
          this.channelError = error;
        },
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
        throw new MarketplaceChainUnavailableError(
          `Port ${this.port} is already in use.`,
          'Quit the desktop app (or any other channel E2E) before running this spec.',
        );
      }
      throw error;
    }

    await this.launchBrowser();
    await this.waitForExtensionConnection();
  }

  private async launchBrowser(): Promise<void> {
    const args = [
      `--disable-extensions-except=${this.extensionDir}`,
      `--load-extension=${this.extensionDir}`,
      '--no-first-run',
      '--no-default-browser-check',
    ];
    if (this.httpsFixtures !== undefined) {
      const httpsPort = this.httpsFixtures.port;
      const rules = MARKETPLACE_HOSTS.map((host) => `MAP ${host} 127.0.0.1:${httpsPort}`).join(
        ', ',
      );
      args.push(`--host-resolver-rules=${rules}`);
    }

    let context: BrowserContext;
    try {
      context = await chromium.launchPersistentContext(
        this.profileDir ?? join(this.rootDir, 'profile'),
        {
          headless: false,
          ignoreHTTPSErrors: this.httpsFixtures !== undefined,
          ...(this.channel === undefined ? {} : { channel: this.channel }),
          args,
        },
      );
    } catch (error) {
      if (isUnavailableLaunchError(error)) {
        throw new MarketplaceChainUnavailableError(
          `Chromium could not launch in this environment: ${
            error instanceof Error ? error.message : String(error)
          }`,
          'Install Playwright Chromium or run this spec on a machine with a display.',
        );
      }
      throw error;
    }
    this.context = context;

    if (this.fixtureRouting) {
      await context.route(/^https?:\/\//, async (route) => {
        const url = new URL(route.request().url());
        const fixture = this.resolveFixtureRoute(url);
        if (fixture !== undefined) {
          this.routeServed.push({
            url: url.href,
            host: url.hostname,
            path: url.pathname,
            platform: fixture.platform,
            name: fixture.name,
            servedAt: new Date().toISOString(),
          });
        }
        await routeMarketplaceRequest(route, context, this.fixtures, () => fixture);
      });
    } else {
      context.on('response', (response) => {
        void this.captureDocument(response);
      });
    }

    try {
      const worker =
        context.serviceWorkers()[0] ??
        (await context.waitForEvent('serviceworker', { timeout: 20_000 }));
      this.extensionId = new URL(worker.url()).host;
    } catch {
      // The connection wait below produces a clearer diagnostic when the
      // extension build or worker failed to start.
    }
  }

  private resolveFixtureRoute(url: URL): FixtureRoute | undefined {
    return this.fixtureOverrides.get(url.href) ?? resolveMarketplaceFixtureRoute(url);
  }

  /**
   * Creates a short-lived self-signed certificate for the real marketplace
   * hostnames. It is only trusted through Chromium's `ignoreHTTPSErrors`, so it
   * is never added to a system trust store.
   */
  private async createTlsCertificate(): Promise<{ cert: string; key: string }> {
    const certPath = join(this.rootDir, 'fixture-cert.pem');
    const keyPath = join(this.rootDir, 'fixture-key.pem');
    try {
      await openssl(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          keyPath,
          '-out',
          certPath,
          '-days',
          '2',
          '-subj',
          '/CN=www.etsy.com',
          '-addext',
          'subjectAltName=DNS:www.etsy.com,DNS:etsy.com,DNS:www.temu.com,DNS:temu.com,DNS:localhost,IP:127.0.0.1',
        ],
        { timeout: 30_000 },
      );
      return {
        cert: await readFile(certPath, 'utf8'),
        key: await readFile(keyPath, 'utf8'),
      };
    } catch (error) {
      throw new MarketplaceChainUnavailableError(
        `Could not generate the local TLS fixture certificate: ${
          error instanceof Error ? error.message : String(error)
        }`,
        'Install OpenSSL so the harness can map the marketplace HTTPS hosts to captured fixtures.',
      );
    }
  }

  private async waitForExtensionConnection(): Promise<void> {
    const deadline = Date.now() + CONNECTION_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (this.server?.getStatus().connected === true) {
        return;
      }
      await sleep(POLL_INTERVAL_MS);
    }

    const detail =
      this.channelError === undefined
        ? ''
        : ` Last channel error: ${describeError(this.channelError).message}`;
    throw new Error(
      `The extension did not connect to the channel on port ${this.port} within ${CONNECTION_TIMEOUT_MS}ms. ` +
        `Ensure the build is current (pnpm --filter @product-scout/extension build).${detail}`,
    );
  }

  private createCollection(): CollectionService {
    const transport: CollectionTransport = {
      sendTask: (request) => this.dispatchTask(request),
    };
    return new CollectionService({ database: this.database, transport });
  }

  private async dispatchTask(
    request: CollectionTransportRequest,
  ): Promise<CollectionTransportResult> {
    const limits = this.searchLimits.get(request.taskId ?? '');
    const result = await this.gateway.sendTask(withTaskLimits({ ...request }, limits));
    this.gatewayResults.set(request.taskId ?? result.taskId, result);
    return { taskId: result.taskId, chunkCount: result.chunkCount };
  }

  private sendToExtension(envelope: MessageEnvelope): void {
    if (this.server === undefined || this.server.send(envelope) === 0) {
      throw new AppError('BROWSER_DISCONNECTED', 'Browser extension is not connected', {
        retryable: true,
      });
    }
  }

  /**
   * Mirrors apps/desktop/src/main/services/container.ts:
   * - collect.result is ingested before the gateway settles the chunk;
   * - task terminal events flow to CollectionService through gateway events;
   * - every other envelope goes straight to the gateway.
   */
  private async routeEnvelope(
    envelope: MessageEnvelope,
    options: { capture?: boolean; throwOnError?: boolean } = {},
  ): Promise<void> {
    if (envelope.source !== 'extension' || envelope.target !== 'desktop') {
      return;
    }

    const capture = options.capture ?? true;
    try {
      if (envelope.type === 'collect.result') {
        const payload = envelope.payload as CollectResultPayload;
        if (capture) {
          const envelopes = this.capturedEnvelopes.get(payload.taskId) ?? [];
          envelopes.push(envelope);
          this.capturedEnvelopes.set(payload.taskId, envelopes);
        }

        try {
          await this.collection.handleResult(payload);
        } catch (error) {
          this.failIngestion(envelope, error);
          if (options.throwOnError === true) {
            throw new Error(
              `Ingestion failed for ${payload.taskId}:${payload.pageIndex ?? 0}:${payload.chunkIndex ?? 0}: ${
                error instanceof Error ? error.message : String(error)
              }`,
              { cause: error },
            );
          }
          return;
        }

        this.gateway.handleEnvelope(envelope);
        return;
      }

      this.gateway.handleEnvelope(envelope);
    } catch (error) {
      // The channel server reports handler failures; keep the last one for the
      // connection diagnostic instead of swallowing it silently in tests.
      this.channelError = error;
      if (options.throwOnError === true) {
        throw error;
      }
    }
  }

  /** Converts an ingestion rejection into the extension's task.failed event. */
  private failIngestion(envelope: MessageEnvelope, error: unknown): void {
    const taskId = readTaskId(envelope);
    if (taskId === undefined) {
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

  async runSearchTask(
    platform: FixturePlatform,
    goal: string,
    options: SearchTaskOptions = {},
  ): Promise<SearchTaskRun> {
    const task = await this.collection.createTask({ goal, platforms: [platform] });
    const scopedTaskId = extensionTaskId(task.id, platform);
    if (options.maxItems !== undefined || options.maxPages !== undefined) {
      this.searchLimits.set(scopedTaskId, {
        ...(options.maxItems === undefined ? {} : { maxItems: options.maxItems }),
        ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
      });
    }

    await this.collection.start(task.id);
    const settled = await this.waitForTerminalTask(task.id, options.timeoutMs ?? TASK_TIMEOUT_MS);
    await this.collection.whenIdle(task.id);

    const gatewayResult = this.gatewayResults.get(scopedTaskId);
    const failedStep = this.collection.steps(task.id).find((step) => step.status === 'failed');
    return {
      taskId: task.id,
      extensionTaskId: scopedTaskId,
      status: settled.status,
      records: gatewayResult?.records ?? [],
      warnings: gatewayResult?.warnings ?? [],
      chunkCount: gatewayResult?.chunkCount ?? 0,
      ...(failedStep?.error === undefined ? {} : { error: failedStep.error }),
    };
  }

  async runReviewsTask(
    platform: FixturePlatform,
    listingUrl: string,
    options: ReviewTaskOptions = {},
  ): Promise<SearchTaskRun> {
    const task = await this.collection.createTask({
      goal: `Reviews for ${platform}`,
      platforms: [platform],
      mode: 'reviews',
      url: listingUrl,
    });
    const scopedTaskId = extensionTaskId(task.id, platform);
    if (options.maxItems !== undefined || options.maxPages !== undefined) {
      this.searchLimits.set(scopedTaskId, {
        ...(options.maxItems === undefined ? {} : { maxItems: options.maxItems }),
        ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
      });
    }

    await this.collection.start(task.id);
    const settled = await this.waitForTerminalTask(task.id, options.timeoutMs ?? TASK_TIMEOUT_MS);
    await this.collection.whenIdle(task.id);

    const gatewayResult = this.gatewayResults.get(scopedTaskId);
    const failedStep = this.collection.steps(task.id).find((step) => step.status === 'failed');
    return {
      taskId: task.id,
      extensionTaskId: scopedTaskId,
      status: settled.status,
      records: gatewayResult?.records ?? [],
      warnings: gatewayResult?.warnings ?? [],
      chunkCount: gatewayResult?.chunkCount ?? 0,
      ...(failedStep?.error === undefined ? {} : { error: failedStep.error }),
    };
  }

  async runPageTask(
    platform: FixturePlatform,
    action: CollectAction,
    url: string,
    options: PageTaskOptions = {},
  ): Promise<PageTaskRun> {
    this.pageTaskSequence += 1;
    const taskId = `lane-e-page-${platform}-${action}-${this.pageTaskSequence}`;

    try {
      const result = await this.gateway.sendTask({
        taskId,
        platform,
        action,
        url,
        ...(options.maxItems === undefined ? {} : { maxItems: options.maxItems }),
      });
      this.gatewayResults.set(taskId, result);
      return {
        ok: true,
        taskId,
        records: result.records,
        warnings: result.warnings,
        chunkCount: result.chunkCount,
        ...(result.nextCheckpoint === undefined ? {} : { nextCheckpoint: result.nextCheckpoint }),
      };
    } catch (error) {
      return {
        ok: false,
        taskId,
        records: [],
        warnings: [],
        chunkCount: 0,
        error: describeError(error),
      };
    }
  }

  private async waitForTerminalTask(taskId: string, timeoutMs: number): Promise<ResearchTask> {
    const deadline = Date.now() + timeoutMs;
    let latest = this.collection.status(taskId);
    while (Date.now() < deadline) {
      latest = this.collection.status(taskId);
      if (latest !== undefined && TERMINAL_TASK_STATUSES.has(latest.status)) {
        return latest;
      }
      await sleep(POLL_INTERVAL_MS);
    }

    throw new Error(
      `Research task ${taskId} did not settle within ${timeoutMs}ms (last status: ${
        latest?.status ?? 'missing'
      })`,
    );
  }

  readDb(): DbSnapshot {
    const sqlite = this.database.sqlite;
    const listings = sqlite
      .prepare(
        `SELECT platform_id, external_id, title, url, price, currency, seller_id, image_urls_json
           FROM platform_listings
          ORDER BY platform_id, external_id`,
      )
      .all() as RawListingRow[];
    const reviews = sqlite
      .prepare(
        `SELECT r.external_id,
                r.listing_id,
                l.platform_id,
                l.external_id AS listing_external_id,
                r.rating,
                r.content
           FROM reviews AS r
           JOIN platform_listings AS l ON l.id = r.listing_id
          ORDER BY l.platform_id, l.external_id, r.external_id`,
      )
      .all() as RawReviewRow[];
    const sellers = sqlite
      .prepare(
        `SELECT platform, external_id, name, country, shop_url, metadata_json
           FROM sellers
          ORDER BY platform, external_id`,
      )
      .all() as RawSellerRow[];
    const chunks = sqlite
      .prepare(
        `SELECT task_id, page_index, chunk_index, processed_at, payload
           FROM collection_result_chunks
          ORDER BY task_id, page_index, chunk_index`,
      )
      .all() as RawChunkRow[];

    return {
      listings: listings.map((row) => ({
        platformId: row.platform_id,
        externalId: row.external_id,
        title: row.title,
        url: row.url,
        price: row.price,
        currency: row.currency,
        sellerId: row.seller_id,
        imageUrls: parseStringArray(row.image_urls_json),
      })),
      reviews: reviews.map((row) => ({
        externalId: row.external_id,
        listingId: row.listing_id,
        platformId: row.platform_id,
        listingExternalId: row.listing_external_id,
        rating: row.rating,
        content: row.content,
      })),
      sellers: sellers.map((row) => ({
        platformId: row.platform,
        externalId: row.external_id,
        name: row.name,
        country: row.country,
        shopUrl: row.shop_url,
        metadata: parseJsonObject(row.metadata_json),
      })),
      chunks: chunks.map((row) => ({
        taskId: row.task_id,
        pageIndex: row.page_index,
        chunkIndex: row.chunk_index,
        processedAt: row.processed_at,
        payload: row.payload,
      })),
    };
  }

  async reopenDb(): Promise<DbSnapshot> {
    await this.collection.whenAllIdle();
    if (this.database.sqlite.open) {
      this.database.close();
    }
    this.database = createDatabase({ path: this.dbPath, runMigrations: false });
    // Rebind ingestion so a replay after reopen uses the new handle. The
    // gateway and its event listeners stay alive for the harness lifetime.
    this.collection = this.createCollection();
    return this.readDb();
  }

  async replayChunk(extensionTask: string): Promise<void> {
    const envelopes = this.capturedEnvelopes.get(extensionTask);
    const original = envelopes?.at(-1);
    if (original === undefined) {
      throw new Error(`No captured collect.result chunk exists for task ${extensionTask}`);
    }

    const previousChannelError = this.channelError;
    this.replaySequence += 1;
    try {
      await this.routeEnvelope(
        { ...original, id: `${original.id}:replay-${this.replaySequence}` },
        { capture: false, throwOnError: true },
      );
    } catch (error) {
      throw new Error(
        `Replay of ${extensionTask} failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }

    if (this.channelError !== previousChannelError) {
      throw new Error(
        `Replay of ${extensionTask} changed the channel error: ${
          this.lastChannelError() ?? 'unknown'
        }`,
      );
    }
  }

  fixturePage(platform: FixturePlatform, name: string): Promise<FixturePage> {
    return this.fixtures.page(platform, name);
  }

  routeFixture(url: string, platform: FixturePlatform, name: string): void {
    this.fixtureOverrides.set(new URL(url).href, { platform, name });
  }

  servedFixtures(): readonly FixtureHttpsRequest[] {
    return [...(this.httpsFixtures?.requests() ?? []), ...this.routeServed];
  }

  async clearPacing(platform: FixturePlatform): Promise<void> {
    const context = this.context;
    const extensionId = this.extensionId;
    if (context === undefined || extensionId === undefined) {
      throw new Error('Cannot clear pacing before the extension is connected');
    }

    const page = await context.newPage();
    try {
      await page.goto(`chrome-extension://${extensionId}/popup.html`, {
        waitUntil: 'domcontentloaded',
      });
      const response = await page.evaluate(async (targetPlatform) => {
        const chromeApi = (
          globalThis as unknown as {
            chrome?: {
              runtime?: {
                sendMessage(message: unknown): Promise<{ ok?: boolean; error?: string }>;
              };
            };
          }
        ).chrome;
        if (chromeApi?.runtime === undefined) {
          return { ok: false, error: 'chrome.runtime is unavailable' } as const;
        }
        return chromeApi.runtime.sendMessage({
          type: 'pi.internal',
          action: 'pacing.clear',
          platform: targetPlatform,
        });
      }, platform);
      if (response?.ok !== true) {
        throw new Error(
          `Failed to clear pacing for ${platform}: ${response?.error ?? 'unknown error'}`,
        );
      }
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  lastChannelError(): string | undefined {
    return this.channelError === undefined ? undefined : describeError(this.channelError).message;
  }

  private async captureDocument(response: Response): Promise<void> {
    const url = response.url();
    if (!/^https?:\/\/(?:www\.)?(?:etsy|temu)\.com\//i.test(url)) {
      return;
    }
    if (response.request().resourceType() !== 'document') {
      return;
    }

    try {
      const html = await response.text();
      if (this.documentCaptures.size >= MAX_CAPTURED_DOCUMENTS) {
        const oldest = this.documentCaptures.keys().next().value;
        if (oldest !== undefined) {
          this.documentCaptures.delete(oldest);
        }
      }
      this.documentCaptures.set(url, { url, status: response.status(), html });
    } catch {
      // Redirects and aborted navigations may not expose a body; the artifact
      // JSON still records the URL and the failure.
    }
  }

  async capturedPages(): Promise<CapturedPage[]> {
    const pages = new Map<string, CapturedPage>();
    for (const capture of this.documentCaptures.values()) {
      pages.set(capture.url, capture);
    }

    const context = this.context;
    if (context !== undefined) {
      for (const page of context.pages()) {
        try {
          const html = await page.content();
          if (html.length > 0) {
            pages.set(page.url(), { url: page.url(), html });
          }
        } catch {
          // The page may have been closed by the extension after the task.
        }
      }
    }

    return [...pages.values()];
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;

    const context = this.context;
    this.context = undefined;
    await context?.close().catch(() => undefined);

    // Reject in-flight gateway tasks before waiting for dispatch loops, so a
    // failed test cannot hang shutdown on the accept timeout.
    this.gateway.dispose();
    await this.collection.whenAllIdle().catch(() => undefined);

    const server = this.server;
    this.server = undefined;
    await server?.close().catch(() => undefined);

    if (this.database.sqlite.open) {
      try {
        this.database.close();
      } catch {
        // The database may already be closed by a failed reopen.
      }
    }

    await this.httpsFixtures?.close().catch(() => undefined);
    await this.fixtures.close().catch(() => undefined);
    await rm(this.rootDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function assertPrerequisites(port: number, extensionDir: string): Promise<void> {
  if (!existsSync(join(extensionDir, 'manifest.json'))) {
    throw new MarketplaceChainUnavailableError(
      'Extension build is missing.',
      'Run `pnpm --filter @product-scout/extension build` first.',
    );
  }
  if (!chromiumAvailable()) {
    throw new MarketplaceChainUnavailableError(
      'Playwright Chromium is not installed.',
      'Install the Playwright browser used by the other E2E specs first.',
    );
  }
  if (!(await isPortFree(port))) {
    throw new MarketplaceChainUnavailableError(
      `Port ${port} is already in use.`,
      'Quit the desktop app (or any other channel E2E) before running this spec.',
    );
  }
}

export async function startMarketplaceChainHarness(
  options: MarketplaceChainHarnessOptions,
): Promise<MarketplaceChainHarness> {
  await assertPrerequisites(options.port ?? CHANNEL_PORT, options.extensionDir ?? EXTENSION_DIR);

  const rootDir = await mkdtemp(join(tmpdir(), 'pi-marketplace-chain-'));
  let fixtures: FixtureServer | undefined;
  let harness: Harness | undefined;

  try {
    fixtures = await startFixtureServer();
    harness = new Harness(options, rootDir, fixtures);
    await harness.start();
    return harness;
  } catch (error) {
    if (harness !== undefined) {
      await harness.close().catch(() => undefined);
    } else {
      await fixtures?.close().catch(() => undefined);
    }
    await rm(rootDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

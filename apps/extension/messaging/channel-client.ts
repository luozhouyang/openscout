import {
  BusinessEnvelopeSchema,
  CHANNEL_HEALTH_PATH,
  CHANNEL_PATH,
  CHANNEL_PORT,
  CHANNEL_PROTOCOL_MIN_VERSION,
  CHANNEL_PROTOCOL_VERSION,
  CHANNEL_SERVICE_NAME,
  ChannelControlSchema,
  ChannelHealthSchema,
  MessageEnvelopeSchema,
  supportsCheckpointSyncV1,
  supportsResultBatchV2,
  supportsTaskExecutionV2,
  type BusinessEnvelope,
  type ChannelHealth,
  type MessageEnvelope,
} from '@openscout/contracts';
import { browser } from 'wxt/browser';

export type ConnectionStatus =
  | 'connected'
  | 'connecting'
  | 'desktop-offline'
  | 'pairing'
  | 'unauthorized'
  | 'disconnected';

export interface ChannelClientStatus {
  status: ConnectionStatus;
  lastError?: string;
  lastErrorCode?: string;
  features?: string[];
  featuresSeen?: boolean;
}

export interface ChannelConnectOptions {
  /**
   * Asks the desktop to replace the stored pairing instead of rejecting a
   * stale token. One-shot: it is attached to the next `channel.hello` and
   * cleared by the next final decision.
   */
  repair?: boolean;
}

export interface ChannelSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
}

export interface ChannelTokenStore {
  read(): Promise<string | undefined>;
  write(token: string): Promise<void>;
  clear(): Promise<void>;
}

export interface ChannelClientOptions {
  port?: number;
  /** First reconnect delay; doubled per failed attempt. */
  baseReconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  tokenStore?: ChannelTokenStore;
  createSocket?: (url: string) => ChannelSocketLike;
  fetchHealth?: (port: number) => Promise<unknown>;
  extensionVersion?: string;
}

export type EnvelopeListener = (envelope: MessageEnvelope) => void;
export type ExecutionEnvelopeListener = (envelope: BusinessEnvelope) => void;
export type StatusListener = (status: ChannelClientStatus) => void;

type OutgoingEnvelope = MessageEnvelope | BusinessEnvelope;

function isBusinessEnvelope(envelope: OutgoingEnvelope): envelope is BusinessEnvelope {
  return (
    typeof envelope === 'object' &&
    envelope !== null &&
    'protocolVersion' in envelope &&
    envelope.protocolVersion === 2
  );
}

function isBusinessFrame(parsed: unknown): boolean {
  return (
    typeof parsed === 'object' &&
    parsed !== null &&
    !Array.isArray(parsed) &&
    'protocolVersion' in parsed &&
    parsed.protocolVersion === 2
  );
}

const DEFAULT_BASE_RECONNECT_DELAY_MS = 1_000;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 30_000;
const MAX_OUTBOX_SIZE = 200;
/** Desktop close codes (see the server's close-code table). */
const AUTH_FAILED_CLOSE_CODE = 4001;
const PAIRING_DENIED_CLOSE_CODE = 4003;
const REVOKED_CLOSE_CODE = 4004;
const RATE_LIMITED_CLOSE_CODE = 4009;

function defaultTokenStore(): ChannelTokenStore {
  return {
    async read() {
      const stored = await browser.storage.local.get('channel.token');
      const token = stored['channel.token'];
      return typeof token === 'string' ? token : undefined;
    },
    async write(token) {
      await browser.storage.local.set({ 'channel.token': token });
    },
    async clear() {
      await browser.storage.local.remove('channel.token');
    },
  };
}

function defaultCreateSocket(url: string): ChannelSocketLike {
  return new WebSocket(url) as ChannelSocketLike;
}

async function defaultFetchHealth(port: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    const response = await fetch(`http://127.0.0.1:${port}${CHANNEL_HEALTH_PATH}`, {
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Health check failed with ${response.status}`);
    }
    return (await response.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

function defaultExtensionVersion(): string {
  const maybeBrowser = browser as typeof browser | undefined;
  return maybeBrowser?.runtime?.getManifest?.().version ?? '0.0.0';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCodeOf(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) {
    return undefined;
  }
  const value = (payload as Record<string, unknown>)['errorCode'];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Owns the extension's local websocket connection to the desktop app.
 *
 * - The desktop is discovered through its loopback health endpoint before the
 *   socket is opened; a failed check reports `desktop-offline` and retries.
 * - The pairing token is kept in `storage.local` only and is cached for the
 *   duration of a connection so `channel.hello` is sent synchronously on open.
 * - Readiness is handshake-driven: only `channel.ready` / `channel.paired`
 *   mark the channel ready. A socket that merely stays open does not (the
 *   desktop keeps the socket open while unauthenticated during pairing), so
 *   queued envelopes are never flushed over an unauthenticated socket.
 * - Messages sent before the channel is ready are queued and replayed once the
 *   desktop acknowledges readiness.
 * - `connect({ repair: true })` remembers a one-shot re-authorization intent
 *   and attaches it to the next `channel.hello`. The intent survives an
 *   offline desktop so a scheduled reconnect still asks the desktop to show
 *   its Allow dialog.
 * - Reconnect delay grows exponentially and is reset on readiness, so a
 *   desktop that accepts and immediately closes cannot spin at 1s forever.
 * - `disconnect()` is a clean shutdown: it stops reconnection timers and
 *   detaches listeners, unlike a transport-level disconnect.
 */
export class ChannelClient {
  private readonly port: number;
  private readonly baseReconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly tokenStore: ChannelTokenStore;
  private readonly createSocket: (url: string) => ChannelSocketLike;
  private readonly fetchHealth: (port: number) => Promise<unknown>;
  private readonly extensionVersion: string;
  private readonly envelopeListeners = new Set<EnvelopeListener>();
  private readonly executionEnvelopeListeners = new Set<ExecutionEnvelopeListener>();
  private readonly statusListeners = new Set<StatusListener>();
  private readonly outbox: OutgoingEnvelope[] = [];
  private socket: ChannelSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private pendingTokenWrites = 0;
  private token: string | undefined;
  private ready = false;
  /** A one-shot re-authorization request survives failed attempts. */
  private repairRequested = false;
  /** Whether the last hello actually carried `repair`; per-socket state. */
  private sentRepair = false;
  private stopped = true;
  private currentStatus: ChannelClientStatus = { status: 'disconnected' };

  constructor(options: ChannelClientOptions = {}) {
    this.port = options.port ?? CHANNEL_PORT;
    this.baseReconnectDelayMs = options.baseReconnectDelayMs ?? DEFAULT_BASE_RECONNECT_DELAY_MS;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS;
    this.tokenStore = options.tokenStore ?? defaultTokenStore();
    this.createSocket = options.createSocket ?? defaultCreateSocket;
    this.fetchHealth = options.fetchHealth ?? defaultFetchHealth;
    this.extensionVersion = options.extensionVersion ?? defaultExtensionVersion();
  }

  get status(): ChannelClientStatus {
    return this.currentStatus;
  }

  get connected(): boolean {
    return this.socket !== null;
  }

  get isReady(): boolean {
    return this.ready;
  }

  async connect(options: ChannelConnectOptions = {}): Promise<void> {
    this.stopped = false;
    if (options.repair === true) {
      // One-shot intent: keep it across a failed health check/socket attempt
      // so the scheduled reconnect still sends `repair` to the desktop.
      this.repairRequested = true;
    }
    if (this.socket !== null) {
      return;
    }

    this.setStatus({ status: 'connecting' });

    let health: ChannelHealth;
    try {
      const parsed = ChannelHealthSchema.safeParse(await this.fetchHealth(this.port));
      if (!parsed.success || parsed.data.service !== CHANNEL_SERVICE_NAME) {
        throw new Error('The desktop channel health response is not recognized');
      }
      const desktopMin = parsed.data.minProtocolVersion ?? parsed.data.protocolVersion;
      const desktopMax = parsed.data.protocolVersion;
      if (CHANNEL_PROTOCOL_MIN_VERSION > desktopMax || CHANNEL_PROTOCOL_VERSION < desktopMin) {
        throw new Error(
          `Channel protocol mismatch: desktop ${desktopMin}-${desktopMax}, extension ${CHANNEL_PROTOCOL_MIN_VERSION}-${CHANNEL_PROTOCOL_VERSION}`,
        );
      }
      health = parsed.data;
    } catch (error) {
      this.setStatus({ status: 'desktop-offline', lastError: errorMessage(error) });
      this.scheduleReconnect();
      return;
    }

    if (this.stopped) {
      return;
    }

    // Read the token before opening the socket so the hello frame can be sent
    // synchronously inside `onopen`. Skip the read while a write/clear is in
    // flight: a stale read would clobber a freshly cached token.
    if (this.pendingTokenWrites === 0) {
      try {
        this.token = await this.tokenStore.read();
      } catch (error) {
        this.token = undefined;
        this.setStatus({
          status: 'connecting',
          lastError: `Could not read the channel token: ${errorMessage(error)}`,
        });
      }
    }

    if (this.stopped) {
      return;
    }

    let socket: ChannelSocketLike;
    try {
      socket = this.createSocket(`ws://127.0.0.1:${this.port}${CHANNEL_PATH}`);
    } catch (error) {
      this.setStatus({ status: 'desktop-offline', lastError: errorMessage(error) });
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;
    this.ready = false;
    this.setStatus({ status: 'connecting' });

    socket.onopen = () => {
      this.sendHello();
    };
    socket.onmessage = (event) => {
      void this.handleMessage(event.data);
    };
    socket.onclose = (event) => {
      this.handleClose(event.code);
    };
    socket.onerror = () => {
      this.setStatus({ status: 'disconnected', lastError: 'Channel connection error' });
      this.dropSocket();
      this.scheduleReconnect();
    };

    // Kept for diagnostics: `health.auth` tells the UI whether to expect a
    // pairing dialog before the first envelope.
    if (health.auth === 'unpaired') {
      this.setStatus({ status: 'connecting' });
    }
  }

  /** Sends a v1 or v2 envelope, queueing it until the channel is ready. */
  send(envelope: OutgoingEnvelope): void {
    let outgoing: OutgoingEnvelope = envelope;
    if (isBusinessEnvelope(envelope)) {
      const parsed = BusinessEnvelopeSchema.safeParse(envelope);
      if (!parsed.success) {
        this.setStatus({
          status: this.currentStatus.status,
          lastError: 'Dropped an outbound v2 envelope with an invalid shape',
        });
        return;
      }
      outgoing = parsed.data;
    }
    if (this.socket !== null && this.ready) {
      if (isBusinessEnvelope(outgoing) && !this.supportsV2Message(outgoing.messageType)) {
        this.setStatus({
          status: this.currentStatus.status,
          lastError: 'Dropped an outbound v2 envelope without a negotiated feature',
        });
        return;
      }
      try {
        this.socket.send(JSON.stringify(outgoing));
        return;
      } catch (error) {
        this.setStatus({ status: 'disconnected', lastError: errorMessage(error) });
        this.dropSocket();
        this.scheduleReconnect();
      }
    }

    this.enqueue(outgoing);
    if (this.socket === null && this.stopped) {
      void this.connect();
    }
  }

  onEnvelope(listener: EnvelopeListener): () => void {
    this.envelopeListeners.add(listener);
    return () => {
      this.envelopeListeners.delete(listener);
    };
  }

  /** Subscribes to validated v2 BusinessEnvelope frames from the desktop. */
  onExecutionEnvelope(listener: ExecutionEnvelopeListener): () => void {
    this.executionEnvelopeListeners.add(listener);
    return () => {
      this.executionEnvelopeListeners.delete(listener);
    };
  }

  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  /** Clean shutdown used when the extension suspends or tests tear down. */
  disconnect(): void {
    this.stopped = true;
    this.ready = false;
    this.clearRepair();
    this.clearReconnectTimer();
    this.dropSocket();
    this.envelopeListeners.clear();
    this.executionEnvelopeListeners.clear();
    this.statusListeners.clear();
    this.reconnectAttempts = 0;
    this.setStatus({ status: 'disconnected' });
  }

  private sendHello(): void {
    if (this.socket === null) {
      return;
    }
    const token = this.token;
    const repair = this.repairRequested;
    this.sentRepair = repair;
    this.socket.send(
      JSON.stringify({
        type: 'channel.hello',
        protocolVersion: CHANNEL_PROTOCOL_VERSION,
        extensionVersion: this.extensionVersion,
        ...(repair ? { repair: true } : {}),
        ...(token === undefined ? {} : { token }),
      }),
    );
  }

  private async handleMessage(raw: unknown): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(raw));
    } catch {
      this.setStatus({ status: this.currentStatus.status, lastError: 'Dropped a non-JSON frame' });
      return;
    }

    const control = ChannelControlSchema.safeParse(parsed);
    if (control.success) {
      switch (control.data.type) {
        case 'channel.paired':
          await this.persistToken(control.data.token);
          this.markReady(control.data.features);
          return;
        case 'channel.ready':
          this.markReady(control.data.features);
          return;
        case 'channel.pairing':
          // Keep a pending repair request: if the socket drops while the user
          // is deciding, the retry should ask the desktop to show the Allow
          // dialog again rather than silently dead-ending.
          this.setStatus({ status: 'pairing' });
          return;
        case 'channel.error':
          if (control.data.code === 'AUTH_FAILED') {
            if (this.repairRequested && !this.sentRepair) {
              // The hello was already on the wire when the repair request
              // arrived, so the desktop saw a normal handshake. Retry once
              // immediately with the intent still active.
              this.dropSocket();
              await this.connect();
              return;
            }
            // A rejected token is terminal until the user re-pairs: clear it,
            // report `unauthorized`, and stop reconnecting so we do not retry a
            // known-bad token. A repair that the desktop still answered with
            // AUTH_FAILED means it predates the repair handshake; forget the
            // token and let the user trigger another repair explicitly.
            this.clearRepair();
            await this.forgetToken();
            this.setStatus({ status: 'unauthorized', lastError: control.data.message });
            this.dropSocket();
            return;
          }
          if (control.data.code === 'REVOKED') {
            // A revoked authorization is terminal: forget the token, report
            // `unauthorized`, and do not reconnect (which would otherwise
            // re-pair ~1s later and re-open the desktop's pairing dialog).
            this.clearRepair();
            await this.forgetToken();
            this.setStatus({ status: 'unauthorized', lastError: control.data.message });
            this.dropSocket();
            return;
          }
          if (control.data.code === 'PAIRING_DENIED' || control.data.code === 'RATE_LIMITED') {
            // The desktop made a final decision (refused this approval, or is
            // rate limiting pairing). Retrying would loop the Allow dialog:
            // clear the repair intent, stop reconnecting, and surface it.
            this.clearRepair();
            this.setStatus({ status: 'unauthorized', lastError: control.data.message });
            this.dropSocket();
            return;
          }
          this.setStatus({ status: 'disconnected', lastError: control.data.message });
          this.dropSocket();
          this.scheduleReconnect();
          return;
        case 'channel.hello':
          return;
      }
    }

    if (isBusinessFrame(parsed)) {
      const business = BusinessEnvelopeSchema.safeParse(parsed);
      if (!business.success) {
        this.setStatus({
          status: this.currentStatus.status,
          lastError: 'Dropped an inbound v2 message with an invalid envelope',
        });
        return;
      }
      if (!this.ready) {
        this.setStatus({
          status: this.currentStatus.status,
          lastError: 'Dropped an envelope before the channel was ready',
        });
        return;
      }
      if (!this.supportsV2Message(business.data.messageType)) {
        this.setStatus({
          status: this.currentStatus.status,
          lastError: 'Dropped an inbound v2 message without a negotiated feature',
        });
        return;
      }
      for (const listener of this.executionEnvelopeListeners) {
        try {
          listener(business.data);
        } catch (error) {
          console.error('[channel-client] execution envelope listener failed', error);
        }
      }
      return;
    }

    const envelope = MessageEnvelopeSchema.safeParse(parsed);
    if (!envelope.success) {
      this.setStatus({
        status: this.currentStatus.status,
        lastError: 'Dropped an inbound message with an invalid envelope',
      });
      return;
    }

    if (!this.ready) {
      this.setStatus({
        status: this.currentStatus.status,
        lastError: 'Dropped an envelope before the channel was ready',
      });
      return;
    }

    if (envelope.data.type === 'task.failed') {
      const errorCode = errorCodeOf(envelope.data.payload);
      if (errorCode !== undefined) {
        this.setStatus({ status: this.currentStatus.status, lastErrorCode: errorCode });
      }
    }
    for (const listener of this.envelopeListeners) {
      try {
        listener(envelope.data as MessageEnvelope);
      } catch (error) {
        console.error('[channel-client] envelope listener failed', error);
      }
    }
  }

  /**
   * Caches the token synchronously so a reconnect can send it immediately, then
   * persists it. The write is awaited so the token is durable before the
   * channel is treated as paired.
   */
  private async persistToken(token: string): Promise<void> {
    this.token = token;
    this.pendingTokenWrites += 1;
    try {
      await this.tokenStore.write(token);
    } catch (error) {
      this.setStatus({
        status: this.currentStatus.status,
        lastError: `Could not store the channel token: ${errorMessage(error)}`,
      });
    } finally {
      this.pendingTokenWrites -= 1;
    }
  }

  /** Drops a pending repair request so the next hello is a normal one. */
  private clearRepair(): void {
    this.repairRequested = false;
    this.sentRepair = false;
  }

  private async forgetToken(): Promise<void> {
    this.token = undefined;
    this.pendingTokenWrites += 1;
    try {
      await this.tokenStore.clear();
    } catch (error) {
      this.setStatus({
        status: this.currentStatus.status,
        lastError: `Could not clear the channel token: ${errorMessage(error)}`,
      });
    } finally {
      this.pendingTokenWrites -= 1;
    }
  }

  private markReady(features?: string[]): void {
    // Pairing/ready is the successful end of an authorization handshake, so a
    // pending repair request must not leak into a future connection.
    this.clearRepair();
    if (this.stopped || this.socket === null) {
      return;
    }
    this.ready = true;
    this.reconnectAttempts = 0;
    this.setStatus({
      status: 'connected',
      features: features ?? [],
      featuresSeen: true,
    });
    this.flushOutbox();
  }

  private supportsV2Message(messageType: string): boolean {
    if (this.currentStatus.featuresSeen !== true) {
      return false;
    }
    const features = this.currentStatus.features;
    if (messageType.startsWith('result.batch')) {
      return supportsResultBatchV2(features);
    }
    if (messageType === 'execution.checkpoint') {
      return supportsCheckpointSyncV1(features);
    }
    return supportsTaskExecutionV2(features);
  }

  private enqueue(envelope: OutgoingEnvelope): void {
    this.outbox.push(envelope);
    if (this.outbox.length > MAX_OUTBOX_SIZE) {
      this.outbox.shift();
      this.setStatus({
        status: this.currentStatus.status,
        lastError: `Outbox exceeded ${MAX_OUTBOX_SIZE} messages; dropped the oldest`,
      });
    }
  }

  private flushOutbox(): void {
    if (this.socket === null || !this.ready) {
      return;
    }

    while (this.outbox.length > 0) {
      const envelope = this.outbox.shift();
      if (envelope === undefined) {
        return;
      }
      if (isBusinessEnvelope(envelope) && !this.supportsV2Message(envelope.messageType)) {
        this.setStatus({
          status: this.currentStatus.status,
          lastError: 'Dropped an outbound v2 envelope without a negotiated feature',
        });
        continue;
      }
      try {
        this.socket.send(JSON.stringify(envelope));
      } catch (error) {
        this.outbox.unshift(envelope);
        this.setStatus({ status: 'disconnected', lastError: errorMessage(error) });
        this.dropSocket();
        this.scheduleReconnect();
        return;
      }
    }
  }

  private handleClose(code: number): void {
    this.dropSocket();
    if (this.stopped) {
      return;
    }

    if (code === AUTH_FAILED_CLOSE_CODE) {
      // Defensive: a 4001 without an error frame is the same terminal auth
      // rejection. Forget the bad token, stop reconnecting, and clear repair
      // so a later explicit retry starts from a normal hello.
      this.clearRepair();
      void this.forgetToken();
      this.setStatus({
        status: 'unauthorized',
        lastError: 'Desktop rejected the channel authorization (4001)',
      });
      return;
    }

    if (code === PAIRING_DENIED_CLOSE_CODE) {
      // The desktop refused the approval; retrying would re-open its dialog.
      this.clearRepair();
      this.setStatus({
        status: 'unauthorized',
        lastError: 'Desktop denied the pairing request (4003)',
      });
      return;
    }

    if (code === RATE_LIMITED_CLOSE_CODE) {
      // A rate-limited pairing is terminal for this attempt; do not hammer the
      // desktop with reconnects (each would request another approval).
      this.clearRepair();
      this.setStatus({
        status: 'unauthorized',
        lastError: 'Desktop rate limited pairing (4009)',
      });
      return;
    }

    if (code === REVOKED_CLOSE_CODE) {
      // The desktop revoked the pairing and closed the socket with 4004. Treat
      // it like a REVOKED error frame: forget the token, report `unauthorized`,
      // and do not reconnect, so the desktop does not re-open its pairing
      // dialog a second later.
      this.clearRepair();
      void this.forgetToken();
      this.setStatus({
        status: 'unauthorized',
        lastError: 'Desktop channel revoked (4004)',
      });
      return;
    }

    this.setStatus({
      status: 'disconnected',
      lastError: `Desktop channel closed (${code})`,
    });
    this.scheduleReconnect();
  }

  private dropSocket(): void {
    this.ready = false;
    this.sentRepair = false;

    const socket = this.socket;
    this.socket = null;
    if (socket === null) {
      return;
    }
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close();
    } catch {
      // The socket is already gone.
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) {
      return;
    }

    const delay = Math.min(
      this.baseReconnectDelayMs * 2 ** this.reconnectAttempts,
      this.maxReconnectDelayMs,
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private setStatus(status: ChannelClientStatus): void {
    const lastErrorCode = status.lastErrorCode ?? this.currentStatus.lastErrorCode;
    const features = status.features ?? this.currentStatus.features;
    const featuresSeen = status.featuresSeen ?? this.currentStatus.featuresSeen;
    this.currentStatus = {
      ...status,
      ...(lastErrorCode === undefined ? {} : { lastErrorCode }),
      ...(features === undefined ? {} : { features }),
      ...(featuresSeen === undefined ? {} : { featuresSeen }),
    };
    for (const listener of this.statusListeners) {
      try {
        listener(this.currentStatus);
      } catch (error) {
        console.error('[channel-client] status listener failed', error);
      }
    }
  }
}

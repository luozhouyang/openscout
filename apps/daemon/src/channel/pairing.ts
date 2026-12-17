import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

import type { ChannelState, ChannelStateStore } from './state-store.ts';
import { channelTokensMatch, createChannelToken } from './token.ts';

const DEFAULT_PAIRING_TIMEOUT_MS = 60_000;
const RATE_LIMIT_WINDOW_MS = 10 * 60_000;
const RATE_LIMIT_MAX_ATTEMPTS = 3;

export interface PairingRequest {
  requestId: string;
  extensionId: string;
  extensionVersion: string;
  requestedAt: string;
}

export type AuthResult =
  | { kind: 'ok' }
  | { kind: 'unpaired' }
  | { kind: 'unauthorized' }
  | { kind: 'occupied'; extensionId: string };

export type PairingDecision =
  | { approved: true; token: string }
  | { approved: false; reason: 'denied' | 'timeout' };

export type BeginPairingResult =
  | { kind: 'pending'; request: PairingRequest; decision: Promise<PairingDecision> }
  | { kind: 'busy' }
  | { kind: 'rate-limited' };

export interface PairingManagerOptions {
  store: ChannelStateStore;
  now?: () => Date;
  createId?: () => string;
  createToken?: () => string;
  pendingTimeoutMs?: number;
}

interface PendingApproval {
  request: PairingRequest;
  resolve: (decision: PairingDecision) => void;
  timer: NodeJS.Timeout;
}

export class PairingManager extends EventEmitter {
  private readonly store: ChannelStateStore;
  private readonly now: () => Date;
  private readonly createId: () => string;
  private readonly createToken: () => string;
  private readonly pendingTimeoutMs: number;
  private state: ChannelState | undefined;
  private pending: PendingApproval | undefined;
  private readonly attempts = new Map<string, number[]>();

  constructor(options: PairingManagerOptions) {
    super();
    this.store = options.store;
    this.now = options.now ?? (() => new Date());
    this.createId = options.createId ?? (() => randomUUID());
    this.createToken = options.createToken ?? createChannelToken;
    this.pendingTimeoutMs = options.pendingTimeoutMs ?? DEFAULT_PAIRING_TIMEOUT_MS;
  }

  async load(): Promise<void> {
    this.state = await this.store.read();
  }

  get pendingRequest(): PairingRequest | undefined {
    return this.pending?.request;
  }

  status(): {
    auth: 'paired' | 'unpaired';
    extensionId?: string;
    extensionVersion?: string;
    lastSeenAt?: string;
  } {
    const state = this.state;
    if (state?.extensionId === undefined || state.token === undefined) {
      return { auth: 'unpaired' };
    }
    return {
      auth: 'paired',
      extensionId: state.extensionId,
      ...(state.extensionVersion === undefined ? {} : { extensionVersion: state.extensionVersion }),
      ...(state.lastSeenAt === undefined ? {} : { lastSeenAt: state.lastSeenAt }),
    };
  }

  async authenticate(extensionId: string, token?: string): Promise<AuthResult> {
    const state = this.state ?? (await this.store.read());
    this.state = state;

    if (state.extensionId === undefined || state.token === undefined) {
      return { kind: 'unpaired' };
    }
    if (state.extensionId !== extensionId) {
      return { kind: 'occupied', extensionId: state.extensionId };
    }
    if (token === undefined || !channelTokensMatch(state.token, token)) {
      return { kind: 'unauthorized' };
    }

    state.lastSeenAt = this.now().toISOString();
    await this.store.write(state);
    this.emit('statusChanged');
    return { kind: 'ok' };
  }

  beginPairing(extensionId: string, extensionVersion: string): BeginPairingResult {
    if (this.pending !== undefined) {
      return { kind: 'busy' };
    }
    if (!this.allowAttempt(extensionId)) {
      return { kind: 'rate-limited' };
    }

    const request: PairingRequest = {
      requestId: this.createId(),
      extensionId,
      extensionVersion,
      requestedAt: this.now().toISOString(),
    };

    const decision = new Promise<PairingDecision>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending?.request.requestId !== request.requestId) {
          return;
        }
        this.pending = undefined;
        resolve({ approved: false, reason: 'timeout' });
        this.emit('statusChanged');
      }, this.pendingTimeoutMs);
      timer.unref();
      this.pending = { request, resolve, timer };
    });

    this.emit('pairingRequest', request);
    return { kind: 'pending', request, decision };
  }

  async respondToPairing(requestId: string, approve: boolean): Promise<boolean> {
    if (this.pending === undefined || this.pending.request.requestId !== requestId) {
      return false;
    }

    const pending = this.pending;
    this.pending = undefined;
    clearTimeout(pending.timer);

    if (!approve) {
      pending.resolve({ approved: false, reason: 'denied' });
      this.emit('statusChanged');
      return true;
    }

    const token = this.createToken();
    const now = this.now().toISOString();
    const state: ChannelState = {
      version: 1,
      legacyCleanupVersion: this.state?.legacyCleanupVersion ?? 0,
      extensionId: pending.request.extensionId,
      extensionVersion: pending.request.extensionVersion,
      token,
      pairedAt: now,
      lastSeenAt: now,
    };
    await this.store.write(state);
    this.state = state;
    pending.resolve({ approved: true, token });
    this.emit('statusChanged');
    return true;
  }

  async revoke(): Promise<boolean> {
    const hadPairing = this.state?.extensionId !== undefined;
    if (this.pending !== undefined) {
      const pending = this.pending;
      this.pending = undefined;
      clearTimeout(pending.timer);
      pending.resolve({ approved: false, reason: 'denied' });
    }

    const next: ChannelState = {
      version: 1,
      legacyCleanupVersion: this.state?.legacyCleanupVersion ?? 0,
    };
    await this.store.write(next);
    this.state = next;
    this.emit('statusChanged');
    return hadPairing;
  }

  private allowAttempt(extensionId: string): boolean {
    const cutoff = this.now().getTime() - RATE_LIMIT_WINDOW_MS;
    const recent = (this.attempts.get(extensionId) ?? []).filter((time) => time > cutoff);
    if (recent.length >= RATE_LIMIT_MAX_ATTEMPTS) {
      this.attempts.set(extensionId, recent);
      return false;
    }
    recent.push(this.now().getTime());
    this.attempts.set(extensionId, recent);
    return true;
  }
}

import { randomUUID } from 'node:crypto';

import { createLanguageModel, type AiModelConfig } from '@openscout/agent-runtime';
import type { AiProvider, AiProviderKind, AiTestProviderResult } from '@openscout/contracts';
import { AppError, REDACTED } from '@openscout/shared';
import type { LanguageModel } from 'ai';
import { generateText } from 'ai';

/**
 * Provider resolution service (architecture §13.1, §16.1).
 *
 * The main process is the only place that holds decrypted API keys. This
 * service reads provider metadata from an injected settings port, decrypts the
 * selected provider's key through an injected secret store, and returns an
 * `AiModelConfig` for the agent runtime. It never reads environment variables
 * and never logs or serializes a key.
 */

export type { AiModelConfig };

/**
 * Read-only view of the persisted provider settings owned by another service.
 *
 * Task 7 must adapt `AiProviderSettingsStore`: it exposes `list()`/`get()`
 * (not `listProviders()`/`getProvider()`) and always returns
 * `hasApiKey: false`, so pass `toProviderSettingsPort(settingsStore,
 * secretStore)` from `ai-provider-settings.ts` as this port to enrich it.
 */
export interface AiProviderSettingsPort {
  listProviders(): AiProvider[] | Promise<AiProvider[]>;
  getProvider?(id: string): AiProvider | undefined | Promise<AiProvider | undefined>;
}

/** Narrow secret-store port; the concrete store owns encryption at rest. */
export interface SecretStorePort {
  get(secretId: string): Promise<string | undefined> | string | undefined;
}

export interface AiProviderServiceOptions {
  settings: AiProviderSettingsPort;
  secretStore: SecretStorePort;
  /** Defaults to the agent-runtime `createLanguageModel` factory. */
  createModel?: (config: AiModelConfig) => LanguageModel;
  /** Defaults to a short `generateText` round trip. */
  generateTest?: (model: LanguageModel) => Promise<string>;
  /** Injectable clock for latency measurements. Defaults to `Date.now`. */
  now?: () => number;
  /** Client identity sent to gateways that require one. Defaults to the app name. */
  userAgent?: string;
}

/** Providers that always require an API key. Ollama does not. */
const REQUIRES_API_KEY: ReadonlySet<AiProviderKind> = new Set([
  'openai',
  'anthropic',
  'opencode',
  'openai_compatible',
]);

const DEFAULT_USER_AGENT = 'openscout';

/** Matches common bearer-token shaped secrets (`sk-...`, `sk-proj-...`). */
const API_KEY_TOKEN_PATTERN = /\bsk-[A-Za-z0-9][A-Za-z0-9_-]{2,}/g;

const MAX_ERROR_LENGTH = 280;

/**
 * Literal replacement is only safe for secrets long enough not to collide with
 * ordinary words; shorter keys fall back to the token pattern alone.
 */
const MIN_LITERAL_SECRET_LENGTH = 8;

type ModelFactory = (config: AiModelConfig) => LanguageModel;

export class AiProviderService {
  private readonly settings: AiProviderSettingsPort;
  private readonly secretStore: SecretStorePort;
  private readonly createModelOverride: ModelFactory | undefined;
  private readonly generateTest: (model: LanguageModel) => Promise<string>;
  private readonly now: () => number;
  private readonly userAgent: string;

  constructor(options: AiProviderServiceOptions) {
    this.settings = options.settings;
    this.secretStore = options.secretStore;
    this.createModelOverride = options.createModel;
    this.generateTest = options.generateTest ?? defaultGenerateTest;
    this.now = options.now ?? (() => Date.now());
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  }

  /**
   * Resolves the first enabled provider, decrypting its key if one is needed.
   * `sessionId` scopes providers that route per conversation (OpenCode).
   * Throws `INVALID_INPUT` when nothing is configured or the key is missing.
   */
  async resolveDefault(sessionId?: string): Promise<AiModelConfig> {
    const providers = await this.settings.listProviders();
    const selected = providers.find((provider) => provider.enabled);
    if (selected === undefined) {
      throw new AppError('INVALID_INPUT', 'No enabled AI provider is configured');
    }
    return this.toModelConfig(selected, sessionId);
  }

  /**
   * Resolves any provider by id regardless of its enabled flag. Used by the
   * settings "test connection" action, which must work on disabled drafts.
   */
  async resolveProvider(providerId: string, sessionId?: string): Promise<AiModelConfig> {
    const provider = await this.findProvider(providerId);
    if (provider === undefined) {
      throw new AppError('INVALID_INPUT', `AI provider "${providerId}" is not configured`);
    }
    return this.toModelConfig(provider, sessionId);
  }

  /**
   * Resolves the provider a chat run should use. An omitted id falls back to
   * the first enabled provider; an explicit id must name an enabled provider,
   * since a disabled one cannot run. The enabled check happens before the key
   * is decrypted.
   */
  async resolveChatProvider(providerId?: string, sessionId?: string): Promise<AiModelConfig> {
    if (providerId === undefined) {
      return this.resolveDefault(sessionId);
    }

    const provider = await this.findProvider(providerId);
    if (provider === undefined) {
      throw new AppError('INVALID_INPUT', `AI provider "${providerId}" is not configured`);
    }
    if (provider.enabled !== true) {
      throw new AppError('INVALID_INPUT', `AI provider "${providerId}" is disabled`);
    }
    return this.toModelConfig(provider, sessionId);
  }

  /**
   * Decrypts every configured provider key for stream redaction.
   *
   * A provider-listing failure propagates so the caller can keep its previous
   * snapshot. Individual secret failures are dropped: one corrupt or
   * undecryptable entry must not disable redaction for the other providers.
   * Values and errors are never logged.
   */
  async listConfiguredSecrets(): Promise<string[]> {
    const providers = await this.settings.listProviders();
    const results = await Promise.allSettled(
      providers.map((provider) => this.secretStore.get(provider.id)),
    );
    const secrets: string[] = [];
    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      const value = result.value?.trim();
      if (value !== undefined && value.length > 0) {
        secrets.push(value);
      }
    }
    return secrets;
  }

  /**
   * Performs a minimal round trip to verify credentials and reachability.
   * Provider failures are reported, not thrown, and error text is redacted
   * before it crosses the IPC boundary.
   */
  async testProvider(providerId: string): Promise<AiTestProviderResult> {
    let config: AiModelConfig;
    try {
      // A connection test has no conversation, but OpenCode Go still requires a
      // session id on text requests; a one-off id satisfies routing without
      // leaking into any real conversation.
      config = await this.resolveProvider(providerId, randomUUID());
    } catch (error) {
      return { ok: false, error: redactProviderError(error, []) };
    }

    const startedAt = this.now();
    try {
      const model = this.buildModel(config);
      await this.generateTest(model);
      return { ok: true, latencyMs: this.latencySince(startedAt) };
    } catch (error) {
      return {
        ok: false,
        latencyMs: this.latencySince(startedAt),
        error: redactProviderError(error, config.apiKey === undefined ? [] : [config.apiKey]),
      };
    }
  }

  private async findProvider(providerId: string): Promise<AiProvider | undefined> {
    if (this.settings.getProvider !== undefined) {
      // A port that returns the wrong provider would otherwise bypass id checks.
      const provider = await this.settings.getProvider(providerId);
      if (provider !== undefined && provider.id === providerId) {
        return provider;
      }
    }
    const providers = await this.settings.listProviders();
    return providers.find((provider) => provider.id === providerId);
  }

  private async toModelConfig(provider: AiProvider, sessionId?: string): Promise<AiModelConfig> {
    const baseUrl = provider.baseUrl?.trim();
    if (provider.kind === 'openai_compatible' && (baseUrl === undefined || baseUrl.length === 0)) {
      throw new AppError('INVALID_INPUT', `AI provider "${provider.name}" requires a base URL`, {
        context: { providerId: provider.id, kind: provider.kind },
      });
    }

    const needsKey = provider.hasApiKey || REQUIRES_API_KEY.has(provider.kind);
    let apiKey: string | undefined;
    if (needsKey) {
      let stored: string | undefined;
      try {
        stored = await this.secretStore.get(provider.id);
      } catch {
        // Never propagate secret-store output (or a cause) across the boundary.
        throw new AppError('INTERNAL_ERROR', 'Unable to read stored credentials', {
          context: { providerId: provider.id },
        });
      }
      apiKey = stored?.trim();
      if (apiKey === undefined || apiKey.length === 0) {
        // Deliberately does not include the secret or any secret-store output.
        throw new AppError(
          'INVALID_INPUT',
          `AI provider "${provider.name}" has no API key configured`,
          {
            context: { providerId: provider.id, kind: provider.kind },
          },
        );
      }
    }

    return {
      providerId: provider.id,
      kind: provider.kind,
      model: provider.model,
      ...(apiKey === undefined ? {} : { apiKey }),
      ...(baseUrl === undefined || baseUrl.length === 0 ? {} : { baseUrl }),
      // Only the OpenCode gateway routes per conversation and needs a client
      // identity; passing these to other providers would leak into their
      // request headers without a reason.
      ...(provider.kind === 'opencode' && sessionId !== undefined ? { sessionId } : {}),
      ...(provider.kind === 'opencode' ? { userAgent: this.userAgent } : {}),
    };
  }

  private buildModel(config: AiModelConfig): LanguageModel {
    return this.createModelOverride?.(config) ?? createLanguageModel(config);
  }

  private latencySince(startedAt: number): number {
    return Math.max(0, Math.round(this.now() - startedAt));
  }
}

async function defaultGenerateTest(model: LanguageModel): Promise<string> {
  const result = await generateText({
    model,
    prompt: 'Reply with ok',
    maxOutputTokens: 8,
  });
  return result.text;
}

/**
 * Redacts a provider error before it leaves the process.
 *
 * The configured key and anything shaped like `sk-...` are replaced with
 * `[REDACTED]`; the message is truncated so a raw provider payload cannot
 * flood the IPC response. Never include request headers or the key here.
 */
function redactProviderError(error: unknown, secrets: readonly string[]): string {
  let message = error instanceof Error ? error.message : String(error);

  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= MIN_LITERAL_SECRET_LENGTH) {
      message = message.split(trimmed).join(REDACTED);
    }
  }
  message = message.replace(API_KEY_TOKEN_PATTERN, REDACTED);

  const normalized = message.replace(/\s+/g, ' ').trim();
  if (normalized.length === 0) {
    return 'AI provider request failed';
  }
  return normalized.length > MAX_ERROR_LENGTH
    ? `${normalized.slice(0, MAX_ERROR_LENGTH)}…`
    : normalized;
}

import {
  AiProviderUpsertSchema,
  type AiProvider,
  type AiProviderIdInput,
  type AiProviderUpsert,
  type AiTestProviderInput,
  type AiTestProviderResult,
} from '@product-scout/contracts';
import { AppError, newId } from '@product-scout/shared';

/**
 * `ai.listProviders` / `ai.saveProvider` / `ai.testProvider` IPC handlers.
 *
 * Keys never cross this boundary: `saveProvider` takes an optional plaintext
 * `apiKey` from the renderer, writes it straight to the encrypted secret store
 * and returns metadata only. `listProviders` reports `hasApiKey` as a boolean.
 *
 * Registration is intentionally not performed here (Task 7 owns the router).
 * Wire it with:
 *
 *   const ai = createAiProvidersIpcHandlers({ settings, secretStore, providerService });
 *   'ai.listProviders': fromMap(ai.listProviders)
 */

/** Callable surface Task 7 can register against the `ai.*` channels. */
export interface AiProvidersIpcHandlers {
  listProviders(): Promise<AiProvider[]>;
  saveProvider(input: AiProviderUpsert): Promise<AiProvider>;
  deleteProvider(input: AiProviderIdInput): Promise<{ deleted: boolean }>;
  testProvider(input: AiTestProviderInput): Promise<AiTestProviderResult>;
}

/** The metadata store surface these handlers need. */
export interface AiProviderSettingsPort {
  list(): Promise<AiProvider[]>;
  get(id: string): Promise<AiProvider | undefined>;
  save(input: AiProviderUpsert): Promise<AiProvider>;
  delete(id: string): Promise<boolean>;
}

/** The encrypted secret surface these handlers need. */
export interface AiProviderSecretPort {
  has(key: string): Promise<boolean>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** The provider test surface these handlers need. */
export interface AiProviderTestPort {
  testProvider(providerId: string): Promise<AiTestProviderResult>;
}

export interface AiProvidersIpcDependencies {
  settings: AiProviderSettingsPort;
  secretStore: AiProviderSecretPort;
  providerService: AiProviderTestPort;
  /** Defaults to `crypto.randomUUID`; used when a new provider has no id. */
  createId?: (() => string) | undefined;
  /** Best-effort notification after a provider is saved (e.g. retry LLM jobs). */
  onProviderSaved?: ((provider: AiProvider) => void) | undefined;
}

function nonEmptySecret(value: string | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  return value.trim().length === 0 ? undefined : value;
}

function invalidProviderInput(): AppError {
  // Never embed the input or a Zod issue list: it may contain the plaintext key.
  return new AppError('INVALID_INPUT', 'Invalid AI provider settings');
}

/**
 * Mirrors the store's normalization so schema-invalid input (for example a
 * whitespace-only name) is rejected before the secret is written.
 */
function parseProviderInput(input: AiProviderUpsert, id: string) {
  let baseUrl: string | undefined;
  if (typeof input.baseUrl === 'string') {
    const trimmed = input.baseUrl.trim();
    baseUrl = trimmed.length === 0 ? undefined : trimmed;
  }
  return AiProviderUpsertSchema.safeParse({
    ...input,
    id,
    name: input.name.trim(),
    model: input.model.trim(),
    baseUrl,
  });
}

export function createAiProvidersIpcHandlers(
  dependencies: AiProvidersIpcDependencies,
): AiProvidersIpcHandlers {
  const { settings, secretStore, providerService } = dependencies;
  const createId = dependencies.createId ?? newId;

  return {
    async listProviders(): Promise<AiProvider[]> {
      const providers = await settings.list();
      return Promise.all(
        providers.map(async (provider) => ({
          ...provider,
          hasApiKey: await secretStore.has(provider.id),
        })),
      );
    },

    async saveProvider(input: AiProviderUpsert): Promise<AiProvider> {
      const id = input.id ?? createId();

      // Validate before touching the secret store: an invalid save must not
      // leave an unreferenced ciphertext behind.
      const parsed = parseProviderInput(input, id);
      if (!parsed.success) {
        throw invalidProviderInput();
      }
      const { apiKey: rawApiKey, ...metadata } = parsed.data;
      const apiKey = nonEmptySecret(rawApiKey);

      // Write the secret first so the UI never claims a key that failed to
      // encrypt. Track whether the provider is new so a failed metadata write
      // can roll the ciphertext back.
      let existed = false;
      if (apiKey !== undefined) {
        existed = (await settings.get(id)) !== undefined;
        await secretStore.set(id, apiKey);
      }

      let saved: AiProvider;
      try {
        saved = await settings.save(metadata);
      } catch (error) {
        if (apiKey !== undefined && !existed) {
          // Best effort: the metadata write failed, so this row does not exist.
          await secretStore.delete(id).catch(() => undefined);
        }
        throw error;
      }

      const result = {
        ...saved,
        hasApiKey: await secretStore.has(id),
      };
      try {
        dependencies.onProviderSaved?.(result);
      } catch {
        // Notification failures must not roll back a saved provider.
      }
      return result;
    },

    /**
     * Deletes metadata and the encrypted secret; idempotent for unknown ids.
     *
     * The secret delete is unconditional: a previous attempt may have removed
     * the metadata but failed to delete the ciphertext, which would otherwise
     * leave an orphaned secret with no metadata pointing at it. The metadata
     * result is returned exactly as reported by the store.
     */
    async deleteProvider(input: AiProviderIdInput): Promise<{ deleted: boolean }> {
      const deleted = await settings.delete(input.providerId);
      await secretStore.delete(input.providerId);
      return { deleted };
    },

    async testProvider(input: AiTestProviderInput): Promise<AiTestProviderResult> {
      return providerService.testProvider(input.providerId);
    },
  };
}

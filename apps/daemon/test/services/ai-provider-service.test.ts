import type { AiProvider } from '@openscout/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AiProviderService, type AiModelConfig } from '../../src/services/ai-provider-service.ts';

function provider(overrides: Partial<AiProvider> & Pick<AiProvider, 'id'>): AiProvider {
  return {
    name: overrides.id,
    kind: 'openai',
    model: 'gpt-5.2',
    enabled: true,
    hasApiKey: true,
    ...overrides,
  };
}

describe('AiProviderService', () => {
  it('resolves the enabled provider and injects its decrypted key', async () => {
    const secretStore = { get: vi.fn(async () => 'sk-test') };
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1', name: 'OpenAI' })],
      },
      secretStore,
      createModel: (config) => {
        expect(config.apiKey).toBe('sk-test');
        return {} as never;
      },
      generateTest: async () => 'ok',
    });

    await expect(service.resolveDefault()).resolves.toMatchObject({
      providerId: 'p1',
      kind: 'openai',
      model: 'gpt-5.2',
      apiKey: 'sk-test',
    });
    expect(secretStore.get).toHaveBeenCalledWith('p1');
  });

  it('picks the first enabled provider and skips disabled ones', async () => {
    const secretStore = { get: vi.fn(async () => 'sk-second') };
    const service = new AiProviderService({
      settings: {
        listProviders: () => [
          provider({ id: 'disabled', enabled: false }),
          provider({ id: 'enabled', baseUrl: 'https://api.example.com/v1', model: 'gpt-5.2-mini' }),
        ],
      },
      secretStore,
      createModel: () => ({}) as never,
    });

    await expect(service.resolveDefault()).resolves.toEqual({
      providerId: 'enabled',
      kind: 'openai',
      model: 'gpt-5.2-mini',
      apiKey: 'sk-second',
      baseUrl: 'https://api.example.com/v1',
    });
    expect(secretStore.get).toHaveBeenCalledTimes(1);
    expect(secretStore.get).toHaveBeenCalledWith('enabled');
  });

  it('throws INVALID_INPUT when no provider is enabled', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1', enabled: false })],
      },
      secretStore: { get: vi.fn() },
    });

    await expect(service.resolveDefault()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'No enabled AI provider is configured',
    });
  });

  it('throws INVALID_INPUT when a required key is missing from the secret store', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1', kind: 'anthropic' })],
      },
      secretStore: { get: vi.fn(async () => undefined) },
      createModel: () => ({}) as never,
    });

    await expect(service.resolveDefault()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('API key'),
    });
  });

  it('does not require or read a key for ollama', async () => {
    const secretStore = { get: vi.fn(async () => 'sk-ignored') };
    const service = new AiProviderService({
      settings: {
        listProviders: () => [
          provider({ id: 'local', kind: 'ollama', model: 'llama3', hasApiKey: false }),
        ],
      },
      secretStore,
      createModel: () => ({}) as never,
    });

    await expect(service.resolveDefault()).resolves.toEqual({
      providerId: 'local',
      kind: 'ollama',
      model: 'llama3',
    });
    expect(secretStore.get).not.toHaveBeenCalled();
  });

  it('resolves a disabled provider by id for testing', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1', enabled: false })],
      },
      secretStore: { get: vi.fn(async () => 'sk-test') },
      createModel: () => ({}) as never,
    });

    await expect(service.resolveProvider('p1')).resolves.toMatchObject({ providerId: 'p1' });
  });

  it('reports latency for a successful provider test', async () => {
    let clock = 1000;
    const seen: AiModelConfig[] = [];
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1' })],
      },
      secretStore: { get: vi.fn(async () => 'sk-test') },
      createModel: (config) => {
        seen.push(config);
        return {} as never;
      },
      generateTest: async () => 'ok',
      now: () => (clock += 25),
    });

    await expect(service.testProvider('p1')).resolves.toEqual({ ok: true, latencyMs: 25 });
    expect(seen).toHaveLength(1);
  });

  it('returns a redacted error when the provider test fails', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1' })],
      },
      secretStore: { get: vi.fn(async () => 'sk-test') },
      createModel: () => ({}) as never,
      generateTest: async () => {
        throw new Error('401 unauthorized: sk-test and sk-leaked-token are invalid');
      },
      now: () => 0,
    });

    const result = await service.testProvider('p1');

    expect(result.ok).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.error).not.toContain('sk-test');
    expect(result.error).not.toContain('sk-leaked-token');
    expect(result.error).toContain('[REDACTED]');
  });

  it('redacts an arbitrary configured key that is not sk-shaped', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1' })],
      },
      secretStore: { get: vi.fn(async () => 'plain-secret-key') },
      createModel: () => ({}) as never,
      generateTest: async () => {
        throw new Error('401 unauthorized: plain-secret-key is invalid');
      },
      now: () => 0,
    });

    const result = await service.testProvider('p1');

    expect(result.ok).toBe(false);
    expect(result.error).not.toContain('plain-secret-key');
    expect(result.error).toContain('[REDACTED]');
  });

  it('truncates a long provider error message', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1' })],
      },
      secretStore: { get: vi.fn(async () => 'sk-test') },
      createModel: () => ({}) as never,
      generateTest: async () => {
        throw new Error('x'.repeat(500));
      },
      now: () => 0,
    });

    const result = await service.testProvider('p1');

    expect(result.ok).toBe(false);
    expect(result.error).toHaveLength(281);
    expect(result.error?.endsWith('…')).toBe(true);
  });

  it('does not literal-replace configured keys shorter than 8 characters', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1' })],
      },
      secretStore: { get: vi.fn(async () => 'abc') },
      createModel: () => ({}) as never,
      generateTest: async () => {
        throw new Error('invalid provider "acme" returned abc');
      },
      now: () => 0,
    });

    const result = await service.testProvider('p1');

    expect(result.error).toBe('invalid provider "acme" returned abc');
  });

  it('lists only readable configured secrets when one secret fails', async () => {
    const secretStore = {
      get: vi.fn(async (id: string) => {
        if (id === 'corrupt') {
          throw new Error('plain-secret-key');
        }
        if (id === 'blank') {
          return '   ';
        }
        return id === 'good' ? '  good-secret-key  ' : undefined;
      }),
    };
    const service = new AiProviderService({
      settings: {
        listProviders: () => [
          provider({ id: 'corrupt' }),
          provider({ id: 'blank' }),
          provider({ id: 'good' }),
          provider({ id: 'missing', hasApiKey: false }),
        ],
      },
      secretStore,
    });

    await expect(service.listConfiguredSecrets()).resolves.toEqual(['good-secret-key']);
  });

  it('sanitizes a secret-store read failure in resolveDefault', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1' })],
      },
      secretStore: {
        get: vi.fn(async () => {
          throw new Error('plain-secret-key');
        }),
      },
      createModel: () => ({}) as never,
    });

    const error = await service.resolveDefault().catch((thrown: unknown) => thrown);

    expect(error).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Unable to read stored credentials',
    });
    expect(JSON.stringify(error)).not.toContain('plain-secret-key');
  });

  it('sanitizes a secret-store read failure in testProvider', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1' })],
      },
      secretStore: {
        get: vi.fn(async () => {
          throw new Error('plain-secret-key');
        }),
      },
      createModel: () => ({}) as never,
    });

    const result = await service.testProvider('p1');

    expect(result).toEqual({ ok: false, error: 'Unable to read stored credentials' });
    expect(JSON.stringify(result)).not.toContain('plain-secret-key');
  });

  it('requires a base URL for an openai_compatible provider', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [
          provider({ id: 'compat', name: 'Local', kind: 'openai_compatible', model: 'm' }),
        ],
      },
      secretStore: { get: vi.fn(async () => 'sk-test') },
      createModel: () => ({}) as never,
    });

    await expect(service.resolveDefault()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'AI provider "Local" requires a base URL',
    });
  });

  it('ignores a getProvider result whose id does not match', async () => {
    const getProvider = vi.fn(() => provider({ id: 'someone-else', name: 'Wrong' }));
    const service = new AiProviderService({
      settings: {
        getProvider,
        listProviders: () => [provider({ id: 'p1', name: 'Right' })],
      },
      secretStore: { get: vi.fn(async () => 'sk-test') },
      createModel: () => ({}) as never,
    });

    await expect(service.resolveProvider('p1')).resolves.toMatchObject({ providerId: 'p1' });
    expect(getProvider).toHaveBeenCalledWith('p1');
  });

  it('returns ok:false instead of throwing for an unknown provider', async () => {
    const service = new AiProviderService({
      settings: { listProviders: () => [] },
      secretStore: { get: vi.fn() },
    });

    await expect(service.testProvider('missing')).resolves.toEqual({
      ok: false,
      error: 'AI provider "missing" is not configured',
    });
  });

  it('requires an API key for opencode', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [
          provider({ id: 'oc', kind: 'opencode', model: 'kimi-k3', hasApiKey: false }),
        ],
      },
      secretStore: { get: vi.fn(async () => undefined) },
      createModel: () => ({}) as never,
    });

    await expect(service.resolveDefault()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('API key'),
    });
  });

  it('scopes the opencode session to the conversation', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [
          provider({ id: 'oc', kind: 'opencode', model: 'kimi-k3', hasApiKey: true }),
        ],
      },
      secretStore: { get: vi.fn(async () => 'sk-test') },
      createModel: () => ({}) as never,
    });

    await expect(service.resolveDefault('conversation-1')).resolves.toMatchObject({
      sessionId: 'conversation-1',
      userAgent: 'openscout',
    });
    await expect(service.resolveDefault('conversation-2')).resolves.toMatchObject({
      sessionId: 'conversation-2',
    });
  });

  it('gives an opencode connection test its own one-off session', async () => {
    const sessionIds: string[] = [];
    const service = new AiProviderService({
      settings: {
        listProviders: () => [
          provider({ id: 'oc', kind: 'opencode', model: 'kimi-k3', hasApiKey: true }),
        ],
      },
      secretStore: { get: vi.fn(async () => 'sk-test') },
      createModel: (config) => {
        sessionIds.push(config.sessionId ?? '');
        return {} as never;
      },
      generateTest: async () => 'ok',
    });

    await expect(service.testProvider('oc')).resolves.toMatchObject({ ok: true });
    await service.testProvider('oc');

    expect(sessionIds[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(sessionIds[1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(sessionIds[1]).not.toBe(sessionIds[0]);
  });

  it('resolves an enabled provider for chat', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1', name: 'OpenAI' })],
      },
      secretStore: { get: vi.fn(async () => 'sk-test') },
      createModel: () => ({}) as never,
    });

    await expect(service.resolveChatProvider('p1')).resolves.toMatchObject({
      providerId: 'p1',
      apiKey: 'sk-test',
    });
  });

  it('rejects a disabled provider for chat without decrypting its key', async () => {
    const secretStore = { get: vi.fn(async () => 'sk-test') };
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1', enabled: false })],
      },
      secretStore,
      createModel: () => ({}) as never,
    });

    await expect(service.resolveChatProvider('p1')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'AI provider "p1" is disabled',
    });
    expect(secretStore.get).not.toHaveBeenCalled();
  });

  it('falls back to the default provider when chat has no selection', async () => {
    const service = new AiProviderService({
      settings: {
        listProviders: () => [provider({ id: 'p1' })],
      },
      secretStore: { get: vi.fn(async () => 'sk-test') },
      createModel: () => ({}) as never,
    });

    await expect(service.resolveChatProvider(undefined)).resolves.toMatchObject({
      providerId: 'p1',
    });
  });
});

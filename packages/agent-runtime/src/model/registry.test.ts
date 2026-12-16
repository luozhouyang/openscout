import { describe, expect, it } from 'vitest';

import { createLanguageModel } from './registry.ts';

interface InspectableModel {
  config: {
    url(input: { path: string; modelId: string }): string;
    headers(): Promise<Record<string, string>>;
  };
}

function inspect(model: unknown): InspectableModel {
  return model as InspectableModel;
}

async function headersFor(sessionId: string | undefined): Promise<Record<string, string>> {
  const model = createLanguageModel({
    providerId: 'oc',
    kind: 'opencode',
    model: 'kimi-k3',
    apiKey: 'test',
    ...(sessionId === undefined ? {} : { sessionId }),
  });
  return inspect(model).config.headers();
}

describe('createLanguageModel', () => {
  it('rejects a hosted provider without an API key', () => {
    expect(() =>
      createLanguageModel({ providerId: 'p1', kind: 'openai', model: 'gpt-5.2' }),
    ).toThrowError(/API key/);
  });

  it('rejects openai_compatible without a base URL', () => {
    expect(() =>
      createLanguageModel({
        providerId: 'compat',
        kind: 'openai_compatible',
        model: 'local-model',
        apiKey: 'test',
      }),
    ).toThrowError(/base URL/);
  });

  it('builds an ollama model without an API key', () => {
    const model = createLanguageModel({
      providerId: 'local',
      kind: 'ollama',
      model: 'qwen3',
      baseUrl: 'http://127.0.0.1:11434/api',
    });
    expect(model).toBeDefined();
  });

  it('defaults an opencode model to the Go gateway', () => {
    const model = createLanguageModel({
      providerId: 'oc',
      kind: 'opencode',
      model: 'kimi-k3',
      apiKey: 'test',
    });

    expect(inspect(model).config.url({ path: '/chat/completions', modelId: 'kimi-k3' })).toBe(
      'https://opencode.ai/inference/go/openai/v1/chat/completions',
    );
  });

  it('honors an explicit opencode base URL for pay-as-you-go', () => {
    const model = createLanguageModel({
      providerId: 'oc',
      kind: 'opencode',
      model: 'kimi-k3',
      apiKey: 'test',
      baseUrl: 'https://opencode.ai/inference/openai/v1',
    });

    expect(inspect(model).config.url({ path: '/chat/completions', modelId: 'kimi-k3' })).toBe(
      'https://opencode.ai/inference/openai/v1/chat/completions',
    );
  });

  it('normalizes an opencode plan root from the docs to the chat base', () => {
    const model = createLanguageModel({
      providerId: 'oc',
      kind: 'opencode',
      model: 'kimi-k3',
      apiKey: 'test',
      baseUrl: 'https://opencode.ai/inference/go',
    });

    expect(inspect(model).config.url({ path: '/chat/completions', modelId: 'kimi-k3' })).toBe(
      'https://opencode.ai/inference/go/openai/v1/chat/completions',
    );
  });

  it('derives a stable opencode session header from the conversation id', async () => {
    const first = await headersFor('conversation-1');
    const repeated = await headersFor('conversation-1');
    const other = await headersFor('conversation-2');

    expect(first['x-opencode-session']).toMatch(/^ses_[0-9a-f]{32}$/);
    expect(repeated['x-opencode-session']).toBe(first['x-opencode-session']);
    expect(other['x-opencode-session']).not.toBe(first['x-opencode-session']);
  });

  it('generates a one-off opencode session when no conversation is supplied', async () => {
    const first = await headersFor(undefined);
    const second = await headersFor(undefined);

    expect(first['x-opencode-session']).toMatch(/^ses_[0-9a-f]{32}$/);
    expect(second['x-opencode-session']).not.toBe(first['x-opencode-session']);
  });

  it('identifies the application in the opencode user agent', async () => {
    const headers = await headersFor('conversation-1');

    expect(headers['user-agent']).toMatch(/^openscout/);
  });
});

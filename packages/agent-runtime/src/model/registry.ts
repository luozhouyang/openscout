import { createHash, randomUUID } from 'node:crypto';

import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { createOllama } from 'ollama-ai-provider-v2';

import type { AiModelConfig } from './provider-config.ts';

/**
 * OpenCode Go serves every Go text model through the OpenAI-compatible
 * gateway. Pay-as-you-go users override this with
 * `https://opencode.ai/inference/openai/v1`.
 */
export const OPENCODE_DEFAULT_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';

/** Client identity the gateway expects instead of a generic SDK name. */
export const OPENCODE_DEFAULT_USER_AGENT = 'openscout';

function requireValue(value: string | undefined, field: string): string {
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`${field} is required; the caller must supply it (no environment lookup)`);
  }
  return value;
}

/**
 * OpenCode Go requires a stable `x-opencode-session` per conversation so it can
 * route and reuse the prompt cache. Deriving it from the chat session keeps it
 * identical across every run of that conversation without persisting a second
 * id; a one-off id covers the connection test, which has no conversation.
 */
function opencodeSessionId(sessionId: string | undefined): string {
  const scope = sessionId?.trim();
  if (scope === undefined || scope.length === 0) {
    return `ses_${randomUUID().replaceAll('-', '')}`;
  }
  return `ses_${createHash('sha256').update(scope).digest('hex').slice(0, 32)}`;
}

/**
 * The docs list the plan root (`https://opencode.ai/inference[/go]`) while the
 * AI SDK needs the OpenAI-compatible base. Accept both forms so pasting either
 * one works.
 */
export function resolveOpenCodeBaseUrl(baseUrl: string | undefined): string {
  const trimmed = baseUrl?.trim();
  if (trimmed === undefined || trimmed.length === 0) {
    return OPENCODE_DEFAULT_BASE_URL;
  }
  const withoutTrailingSlash = trimmed.replace(/\/+$/, '');
  if (/^https:\/\/opencode\.ai\/inference(\/go)?$/.test(withoutTrailingSlash)) {
    return `${withoutTrailingSlash}/openai/v1`;
  }
  return withoutTrailingSlash;
}

export function createLanguageModel(config: AiModelConfig): LanguageModel {
  switch (config.kind) {
    case 'openai':
      return createOpenAI({
        apiKey: requireValue(config.apiKey, 'API key'),
        ...(config.baseUrl === undefined ? {} : { baseURL: config.baseUrl }),
        ...(config.headers === undefined ? {} : { headers: config.headers }),
      })(config.model);

    case 'anthropic':
      return createAnthropic({
        apiKey: requireValue(config.apiKey, 'API key'),
        ...(config.baseUrl === undefined ? {} : { baseURL: config.baseUrl }),
        ...(config.headers === undefined ? {} : { headers: config.headers }),
      })(config.model);

    case 'opencode':
      return createOpenAICompatible({
        name: 'opencode',
        apiKey: requireValue(config.apiKey, 'API key'),
        baseURL: resolveOpenCodeBaseUrl(config.baseUrl),
        headers: {
          ...config.headers,
          // The gateway requires this header on text requests. Set it after
          // `config.headers` so a caller cannot accidentally drop it.
          'x-opencode-session': opencodeSessionId(config.sessionId),
          'user-agent':
            config.userAgent === undefined || config.userAgent.trim().length === 0
              ? OPENCODE_DEFAULT_USER_AGENT
              : config.userAgent.trim(),
        },
      })(config.model);

    case 'openai_compatible':
      return createOpenAICompatible({
        name: config.providerId,
        apiKey: requireValue(config.apiKey, 'API key'),
        baseURL: requireValue(config.baseUrl, 'base URL'),
        ...(config.headers === undefined ? {} : { headers: config.headers }),
      })(config.model);

    case 'ollama':
      return createOllama({
        baseURL: config.baseUrl ?? 'http://127.0.0.1:11434/api',
        ...(config.headers === undefined ? {} : { headers: config.headers }),
      })(config.model);
  }
}

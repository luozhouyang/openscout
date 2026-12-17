import {
  DEFAULT_REASONING_EFFORT,
  ReasoningEffortSchema,
  type ReasoningEffort,
} from '@openscout/contracts';

export interface ChatPreferences {
  providerId?: string;
  reasoning?: ReasoningEffort;
}

export const DEFAULT_CHAT_PREFERENCES: ChatPreferences = {
  reasoning: DEFAULT_REASONING_EFFORT,
};

const KEY_PREFIX = 'agent.chat.prefs.';

function storageKey(sessionId: string): string {
  return `${KEY_PREFIX}${sessionId}`;
}

/**
 * Reads per-session chat preferences; malformed or missing data is ignored.
 * Every branch returns a copy of the defaults so a caller that mutates the
 * result cannot corrupt the shared constant.
 */
export function loadChatPreferences(sessionId: string): ChatPreferences {
  try {
    const raw = window.localStorage.getItem(storageKey(sessionId));
    if (raw === null) {
      return { ...DEFAULT_CHAT_PREFERENCES };
    }
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object') {
      return { ...DEFAULT_CHAT_PREFERENCES };
    }
    const record = parsed as Record<string, unknown>;
    const providerId =
      typeof record.providerId === 'string' && record.providerId.length > 0
        ? record.providerId
        : undefined;
    const reasoning = ReasoningEffortSchema.safeParse(record.reasoning);
    return {
      ...(providerId === undefined ? {} : { providerId }),
      reasoning: reasoning.success ? reasoning.data : DEFAULT_REASONING_EFFORT,
    };
  } catch {
    return { ...DEFAULT_CHAT_PREFERENCES };
  }
}

/** Persists best-effort; storage failures never block a send. */
export function saveChatPreferences(sessionId: string, preferences: ChatPreferences): void {
  try {
    window.localStorage.setItem(storageKey(sessionId), JSON.stringify(preferences));
  } catch {
    // Hardened contexts may disable storage; the in-memory selection still applies.
  }
}

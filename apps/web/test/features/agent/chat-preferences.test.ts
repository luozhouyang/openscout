import { beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_CHAT_PREFERENCES,
  loadChatPreferences,
  saveChatPreferences,
} from '../../../src/features/agent/chat-preferences';

describe('chat preferences', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('returns the default when nothing is stored', () => {
    expect(loadChatPreferences('s1')).toEqual(DEFAULT_CHAT_PREFERENCES);
  });

  it('round-trips a provider and reasoning level', () => {
    saveChatPreferences('s1', { providerId: 'p1', reasoning: 'high' });
    expect(loadChatPreferences('s1')).toEqual({ providerId: 'p1', reasoning: 'high' });
  });

  it('ignores malformed storage', () => {
    window.localStorage.setItem('agent.chat.prefs.s1', '{not json');
    expect(loadChatPreferences('s1')).toEqual(DEFAULT_CHAT_PREFERENCES);
  });
});

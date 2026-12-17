import type { AiProvider, ReasoningEffort } from '@openscout/contracts';
import { resolveReasoningEffort } from '@openscout/contracts';
import {
  PromptInput,
  PromptInputSubmit,
  PromptInputTextarea,
} from '@openscout/ui/ai-elements/prompt-input';
import { useEffect, useMemo, useRef, useState } from 'react';

import { loadChatPreferences, saveChatPreferences } from '../agent/chat-preferences';
import { ModelSelector } from '../agent/model-selector';
import { useT } from '../../i18n';

export interface ComposerSelection {
  providerId?: string;
  reasoning?: ReasoningEffort;
}

export type ComposerStatus = 'ready' | 'submitted' | 'streaming' | 'error';

export interface ComposerSuggestion {
  text: string;
  nonce: number;
}

export interface ComposerProps {
  /** Draft/preference storage key: a session id, or `new` for the empty state. */
  draftKey: string;
  providers?: AiProvider[] | undefined;
  status?: ComposerStatus;
  queued?: boolean;
  /** Blocks sending (waiting approval, no provider) while keeping the draft. */
  disabled?: boolean;
  /** Replaces the idle hint, e.g. with the approval-pending reason. */
  hint?: string | undefined;
  /**
   * Sends one message. Returning a promise keeps the submitted state until it
   * settles; the draft is cleared only when it resolves true.
   */
  onSend: (text: string, selection: ComposerSelection) => void | Promise<boolean>;
  onStop?: (() => void) | undefined;
  suggestion?: ComposerSuggestion | null;
  onSuggestionConsumed?: (() => void) | undefined;
}

function draftStorageKey(draftKey: string): string {
  return `research.draft.${draftKey}`;
}

function readDraft(draftKey: string): string {
  try {
    return window.localStorage.getItem(draftStorageKey(draftKey)) ?? '';
  } catch {
    return '';
  }
}

function writeDraft(draftKey: string, value: string): void {
  try {
    const key = draftStorageKey(draftKey);
    if (value === '') {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Drafts are best effort; a full or disabled store never blocks typing.
  }
}

/**
 * Conversation composer for a new research question.
 *
 * Enter sends, Shift+Enter inserts a newline, and an in-progress IME
 * composition never triggers a send. The draft and the model choice persist per
 * draft key, so switching sessions does not lose text.
 */
export function Composer({
  draftKey,
  providers,
  status = 'ready',
  queued = false,
  disabled = false,
  hint,
  onSend,
  onStop,
  suggestion = null,
  onSuggestionConsumed,
}: ComposerProps) {
  const t = useT();
  const [input, setInput] = useState(() => readDraft(draftKey));
  const [preferences, setPreferences] = useState(() => loadChatPreferences(draftKey));
  const [activeKey, setActiveKey] = useState(draftKey);
  const [sending, setSending] = useState(false);
  const composingRef = useRef(false);

  if (activeKey !== draftKey) {
    setActiveKey(draftKey);
    setInput(readDraft(draftKey));
    setSending(false);
    setPreferences(loadChatPreferences(draftKey));
  }

  useEffect(() => {
    writeDraft(draftKey, input);
  }, [draftKey, input]);

  useEffect(() => {
    saveChatPreferences(draftKey, preferences);
  }, [draftKey, preferences]);

  useEffect(() => {
    if (suggestion === null) {
      return;
    }
    setInput(suggestion.text);
    onSuggestionConsumed?.();
  }, [suggestion, onSuggestionConsumed]);

  const enabledProviders = useMemo(
    () => (providers ?? []).filter((provider) => provider.enabled),
    [providers],
  );
  const selectedProvider =
    enabledProviders.find((provider) => provider.id === preferences.providerId) ??
    enabledProviders[0];
  const reasoning =
    selectedProvider === undefined
      ? undefined
      : resolveReasoningEffort(selectedProvider.kind, preferences.reasoning);
  const selection: ComposerSelection = {
    ...(selectedProvider === undefined ? {} : { providerId: selectedProvider.id }),
    ...(reasoning === undefined ? {} : { reasoning }),
  };

  // A pending send is shown as "submitted" until the transport answers.
  const displayStatus: ComposerStatus = sending ? 'submitted' : status;
  const busy = displayStatus === 'submitted' || displayStatus === 'streaming';
  const noProvider = providers !== undefined && enabledProviders.length === 0;
  const canSend = input.trim() !== '' && !busy && !noProvider && !disabled;

  const submit = (): void => {
    if (!canSend) {
      return;
    }

    const text = input.trim();
    const result = onSend(text, selection);
    if (!(result instanceof Promise)) {
      setInput('');
      return;
    }

    // Keep the draft visible while the message is in flight and clear it only
    // once the send succeeded; a rejected send leaves it untouched.
    setSending(true);
    void result
      .then((sent) => {
        if (sent) {
          setInput('');
        }
      })
      .catch(() => {
        // The caller surfaces the failure; the draft is the user's to retry.
      })
      .finally(() => {
        setSending(false);
      });
  };

  return (
    <div className="flex flex-col gap-2">
      <PromptInput
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <PromptInputTextarea
          aria-label={t('research.composer.aria')}
          placeholder={t('research.composer.placeholder')}
          value={input}
          disabled={disabled}
          onChange={(event) => {
            setInput(event.target.value);
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey) {
              return;
            }
            const native = event.nativeEvent as KeyboardEvent;
            if (composingRef.current || native.isComposing || native.keyCode === 229) {
              return;
            }
            event.preventDefault();
            submit();
          }}
        />

        <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-2">
          <p role="status" className="text-xs text-muted-foreground">
            {busy
              ? t(
                  displayStatus === 'submitted'
                    ? 'agent.chat.status.thinking'
                    : 'agent.chat.status.responding',
                )
              : (hint ?? (queued ? t('research.composer.queued') : t('research.composer.hint')))}
          </p>
          <div className="flex items-center gap-2">
            {providers === undefined ? null : (
              <ModelSelector
                providers={providers}
                providerId={selectedProvider?.id}
                reasoning={preferences.reasoning}
                onProviderChange={(providerId) => {
                  setPreferences((current) => ({ ...current, providerId }));
                }}
                onReasoningChange={(next) => {
                  setPreferences((current) => ({ ...current, reasoning: next }));
                }}
              />
            )}
            <PromptInputSubmit
              status={displayStatus}
              {...(onStop === undefined ? {} : { onStop })}
              disabled={!busy && !canSend}
              aria-label={busy ? t('research.composer.stop') : t('research.composer.send')}
            />
          </div>
        </div>
      </PromptInput>

      {noProvider ? (
        <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <span>{t('research.composer.noProvider')}</span>
          <a className="underline underline-offset-4" href="#/settings/ai-providers">
            {t('research.composer.openSettings')}
          </a>
        </p>
      ) : null}
    </div>
  );
}

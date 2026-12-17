import { Suggestion } from '@openscout/ui/ai-elements/prompt-input';

import { useT } from '../../i18n';

const SUGGESTION_KEYS = [
  'research.empty.suggestions.1',
  'research.empty.suggestions.2',
  'research.empty.suggestions.3',
  'research.empty.suggestions.4',
] as const;

export interface ResearchEmptyStateProps {
  /** Fills the composer with the chosen starter prompt; it never sends. */
  onPick: (prompt: string) => void;
}

/** Empty conversation state: one heading and the four §8.8 starter prompts. */
export function ResearchEmptyState({ onPick }: ResearchEmptyStateProps) {
  const t = useT();
  return (
    <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6 px-4 py-10">
      <div className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold tracking-tight text-foreground">
          {t('research.empty.title')}
        </h2>
        <p className="max-w-xl text-sm leading-6 text-muted-foreground">
          {t('research.empty.description')}
        </p>
      </div>
      <div
        className="flex flex-col items-start gap-2"
        role="group"
        aria-label={t('research.empty.suggestions.aria')}
      >
        {SUGGESTION_KEYS.map((key) => {
          const prompt = t(key);
          return (
            <Suggestion
              key={key}
              onClick={() => {
                onPick(prompt);
              }}
            >
              {prompt}
            </Suggestion>
          );
        })}
      </div>
    </div>
  );
}

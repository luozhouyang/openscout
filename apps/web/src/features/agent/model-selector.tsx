import type { AiProvider, ReasoningEffort } from '@openscout/contracts';
import { reasoningLevelsForProvider, resolveReasoningEffort } from '@openscout/contracts';
import { Button } from '@openscout/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@openscout/ui/components/dropdown-menu';

import { useT } from '../../i18n/hooks';

export interface ModelSelectorProps {
  providers: AiProvider[];
  providerId?: string | undefined;
  reasoning?: ReasoningEffort | undefined;
  onProviderChange: (providerId: string) => void;
  onReasoningChange: (reasoning: ReasoningEffort) => void;
}

/** Composer-footer picker: provider (= model) and, when supported, effort. */
export function ModelSelector({
  providers,
  providerId,
  reasoning,
  onProviderChange,
  onReasoningChange,
}: ModelSelectorProps) {
  const t = useT();
  const enabled = providers.filter((provider) => provider.enabled);
  const selected = enabled.find((provider) => provider.id === providerId) ?? enabled[0];

  if (selected === undefined) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>{t('agent.model.none')}</span>
        <a className="underline underline-offset-4" href="#/settings/ai-providers">
          {t('agent.model.openSettings')}
        </a>
      </div>
    );
  }

  const levels = reasoningLevelsForProvider(selected.kind);
  const effective = resolveReasoningEffort(selected.kind, reasoning);

  return (
    <div className="flex items-center gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button type="button" variant="ghost" size="sm">
              {selected.name} · {selected.model}
            </Button>
          }
        />
        <DropdownMenuContent align="start">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t('agent.model.title')}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={selected.id}
              onValueChange={(value) => {
                onProviderChange(value);
              }}
            >
              {enabled.map((provider) => (
                <DropdownMenuRadioItem key={provider.id} value={provider.id}>
                  {provider.name} · {provider.model}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      {levels.length === 0 ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button type="button" variant="ghost" size="sm">
                {effective === undefined
                  ? t('agent.model.effortDefault')
                  : t(`agent.model.effort.${effective}`)}
              </Button>
            }
          />
          <DropdownMenuContent align="start">
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t('agent.model.effortTitle')}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={effective ?? ''}
                onValueChange={(value) => {
                  onReasoningChange(value as ReasoningEffort);
                }}
              >
                {levels.map((level) => (
                  <DropdownMenuRadioItem key={level} value={level}>
                    {t(`agent.model.effort.${level}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

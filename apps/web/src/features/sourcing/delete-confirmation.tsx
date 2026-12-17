import { Button } from '@openscout/ui/components/button';
import { useState } from 'react';

import { useT } from '../../i18n';

export interface DeleteConfirmationProps {
  /** Accessible name for the initial delete button. */
  ariaLabel: string;
  /** Localized question shown once the delete button is pressed. */
  prompt: string;
  onConfirm: () => void;
  disabled?: boolean;
}

/**
 * Two-step delete control. The destructive call only runs after the user
 * explicitly confirms, and the confirmation stays in place until then.
 */
export function DeleteConfirmation({
  ariaLabel,
  prompt,
  onConfirm,
  disabled = false,
}: DeleteConfirmationProps) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <Button
        variant="outline"
        size="sm"
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setConfirming(true)}
      >
        {t('sourcing.actions.delete')}
      </Button>
    );
  }

  return (
    <span role="group" aria-label={prompt} className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground">{prompt}</span>
      <Button variant="destructive" size="sm" disabled={disabled} onClick={onConfirm}>
        {t('sourcing.actions.confirmDelete')}
      </Button>
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => setConfirming(false)}>
        {t('sourcing.actions.cancel')}
      </Button>
    </span>
  );
}

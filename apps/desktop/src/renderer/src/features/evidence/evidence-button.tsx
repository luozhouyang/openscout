import { Button } from '@product-scout/ui/components/button';
import { useState } from 'react';

import { useT } from '../../i18n';
import { EvidenceDrawer, type EvidenceDrawerItem } from './evidence-drawer';

export interface EvidenceButtonProps {
  items: readonly EvidenceDrawerItem[];
  ariaLabel?: string | undefined;
  title?: string | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
  size?: 'xs' | 'sm' | 'default';
}

/**
 * Single evidence entry point for a card/row/section.
 *
 * Regardless of how many evidence links belong to the current scope, this
 * renders exactly one "证据/Evidence" button. Clicking opens the right drawer
 * with the full list and the selected item's details. An empty list keeps the
 * button disabled so callers that previously showed a disabled state keep it.
 */
export function EvidenceButton({
  items,
  ariaLabel,
  title,
  disabled,
  className,
  size = 'sm',
}: EvidenceButtonProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const hasItems = items.length > 0;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size={size}
        {...(className === undefined ? {} : { className })}
        disabled={disabled === true || !hasItems}
        {...(ariaLabel === undefined ? {} : { 'aria-label': ariaLabel })}
        {...(title === undefined ? {} : { title })}
        onClick={() => {
          setOpen(true);
        }}
      >
        {t('discovery.evidence.button')}
      </Button>
      {hasItems ? (
        <EvidenceDrawer
          open={open}
          items={items}
          onOpenChange={(next) => {
            setOpen(next);
          }}
        />
      ) : null}
    </>
  );
}

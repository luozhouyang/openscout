'use client';

import type * as React from 'react';
import { ShieldQuestionIcon } from 'lucide-react';

import { Button } from '@openscout/ui/components/button';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from '@openscout/ui/components/item';
import { cn } from '@openscout/ui/lib/utils';

type ConfirmationProps = {
  title: React.ReactNode;
  description?: React.ReactNode;
  onApprove: () => void;
  onDeny: () => void;
  approveLabel?: React.ReactNode;
  denyLabel?: React.ReactNode;
} & Omit<React.ComponentProps<typeof Item>, 'children' | 'title'>;

function Confirmation({
  title,
  description,
  onApprove,
  onDeny,
  approveLabel = 'Approve',
  denyLabel = 'Deny',
  className,
  ...props
}: ConfirmationProps) {
  return (
    <Item
      data-slot="confirmation"
      variant="outline"
      size="sm"
      className={cn('flex-wrap', className)}
      {...props}
    >
      <ItemMedia variant="icon">
        <ShieldQuestionIcon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        {description ? <ItemDescription>{description}</ItemDescription> : null}
      </ItemContent>
      <ItemActions className="ms-auto">
        <Button size="sm" variant="outline" onClick={onDeny}>
          {denyLabel}
        </Button>
        <Button size="sm" onClick={onApprove}>
          {approveLabel}
        </Button>
      </ItemActions>
    </Item>
  );
}

export { Confirmation };
export type { ConfirmationProps };

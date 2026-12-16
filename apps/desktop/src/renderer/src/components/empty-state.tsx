import { cn } from '@openscout/ui/lib/utils';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { useT } from '../i18n';

interface EmptyStateProps {
  title?: string;
  description?: string;
  icon?: LucideIcon;
  action?: ReactNode;
  className?: string;
}

/**
 * Honest placeholder for a section with no data yet. Never renders invented
 * metrics: an empty section stays visibly empty until IPC supplies real data.
 */
export function EmptyState({ title, description, icon: Icon, action, className }: EmptyStateProps) {
  const t = useT();
  return (
    <div
      className={cn(
        'flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border px-6 py-10 text-center',
        className,
      )}
    >
      {Icon === undefined ? null : (
        <Icon aria-hidden="true" className="size-6 text-muted-foreground" />
      )}
      <h2 className="text-sm font-medium text-foreground">
        {title ?? t('common.emptyState.title')}
      </h2>
      {description === undefined ? null : (
        <p className="max-w-sm text-sm leading-6 text-muted-foreground">{description}</p>
      )}
      {action === undefined ? null : <div className="mt-2">{action}</div>}
    </div>
  );
}

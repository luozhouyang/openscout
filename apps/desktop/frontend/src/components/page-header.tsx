import { cn } from '@openscout/ui/lib/utils';
import type { ReactNode } from 'react';

import { useT } from '../i18n';

interface PageHeaderProps {
  title?: string;
  description?: string;
  eyebrow?: string;
  actions?: ReactNode;
  /**
   * Rendered before the title block, typically a back affordance. It stays
   * inside the header so its border and spacing match every route.
   */
  leading?: ReactNode;
  className?: string;
  /** Extra classes applied to the h1, e.g. a two-line clamp. */
  titleClassName?: string;
}

/** Consistent page title block shared by every route shell. */
export function PageHeader({
  title,
  description,
  eyebrow,
  actions,
  leading,
  className,
  titleClassName,
}: PageHeaderProps) {
  const t = useT();
  return (
    <div
      className={cn(
        'flex flex-col gap-3 border-b border-border pb-5 sm:flex-row sm:items-start sm:justify-between',
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        {leading}
        <div className="flex min-w-0 flex-col gap-1">
          {eyebrow === undefined ? null : (
            <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {eyebrow}
            </span>
          )}
          <h1
            className={cn(
              'text-2xl font-semibold tracking-tight text-foreground lg:text-3xl',
              titleClassName,
            )}
          >
            {title ?? t('common.pageHeader.untitled')}
          </h1>
          {description === undefined ? null : (
            <p className="max-w-3xl text-sm leading-6 text-muted-foreground">{description}</p>
          )}
        </div>
      </div>
      {actions === undefined ? null : (
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">{actions}</div>
      )}
    </div>
  );
}

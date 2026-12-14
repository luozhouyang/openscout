import { cn } from '@product-scout/ui/lib/utils';
import type { ReactNode } from 'react';

import { useT } from '../i18n';
import { EmptyState } from './empty-state';
import { PageHeader } from './page-header';

interface PageShellProps {
  children: ReactNode;
  className?: string;
}

/**
 * Standard route content container: the outer element owns vertical scrolling
 * and the inner column lays out the page. Keeping the scroll container as a
 * block avoids flex items (cards, tables) shrinking and clipping their content
 * when the page is taller than the viewport.
 */
export function PageShell({ children, className }: PageShellProps) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      <div className={cn('flex min-h-full flex-col gap-6', className)}>{children}</div>
    </div>
  );
}

interface RoutePlaceholderProps {
  title: string;
  description: string;
  /** Optional route-specific guidance rendered above the generic empty state. */
  children?: ReactNode;
}

/** Page header plus an honest "not wired yet" body for M3/M4 routes. */
export function RoutePlaceholder({ title, description, children }: RoutePlaceholderProps) {
  const t = useT();
  return (
    <PageShell>
      <PageHeader title={title} description={description} />
      {children}
      <EmptyState
        title={t('common.pageShell.placeholder.title')}
        description={t('common.pageShell.placeholder.description')}
      />
    </PageShell>
  );
}

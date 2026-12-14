import { Skeleton } from '@product-scout/ui/components/skeleton';
import { cn } from '@product-scout/ui/lib/utils';

interface LoadingStateProps {
  /** Screen-reader label; the visible skeleton is decorative. */
  label: string;
  /** Number of row placeholders below the title block. */
  rows?: number;
  className?: string;
}

/**
 * Shared loading placeholder for query-backed sections. Unlike EmptyState it
 * reserves the shape of the eventual content, so a slow query never looks
 * like an empty result.
 */
export function LoadingState({ label, rows = 3, className }: LoadingStateProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={label}
      className={cn('flex flex-col gap-3 rounded-lg border border-border p-4', className)}
    >
      <span className="sr-only">{label}</span>
      <Skeleton className="h-5 w-40" />
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-10 w-full" />
      ))}
    </div>
  );
}

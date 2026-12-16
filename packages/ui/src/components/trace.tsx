import type { Collapsible as CollapsiblePrimitive } from '@base-ui-components/react/collapsible';
import { ChevronRightIcon } from 'lucide-react';
import type * as React from 'react';

import { cn } from '@openscout/ui/lib/utils';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@openscout/ui/components/collapsible';

export type TraceStatus = 'running' | 'error' | 'pending';

function Trace({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div data-slot="trace" className={cn('flex w-full flex-col gap-0.5', className)} {...props} />
  );
}

function TraceLine({
  status,
  className,
  ...props
}: React.ComponentProps<'div'> & { status?: TraceStatus }) {
  return (
    <div
      data-slot="trace-line"
      data-status={status ?? 'done'}
      className={cn(
        'flex min-w-0 items-center gap-2 text-sm',
        status === 'error' && 'text-destructive',
        status === 'running' && 'text-foreground',
        status === 'pending' && 'text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

function TraceIcon({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="trace-icon"
      aria-hidden="true"
      className={cn(
        'flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.5',
        className,
      )}
      {...props}
    />
  );
}

function TraceTitle({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="trace-title" className={cn('min-w-0 truncate', className)} {...props} />;
}

function TraceDescription({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="trace-description"
      className={cn('shrink-0 text-xs text-muted-foreground', className)}
      {...props}
    />
  );
}

function TraceCollapsible({ className, ...props }: CollapsiblePrimitive.Root.Props) {
  return <Collapsible className={cn('w-full', className)} {...props} />;
}

function TraceCollapsibleTrigger({
  className,
  children,
  ...props
}: CollapsiblePrimitive.Trigger.Props) {
  return (
    <CollapsibleTrigger
      data-slot="trace-collapsible-trigger"
      className={cn(
        'group/trace flex w-full items-center gap-2 rounded-md py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        className,
      )}
      {...props}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      <ChevronRightIcon
        aria-hidden="true"
        className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-aria-expanded/trace:rotate-90 motion-reduce:transition-none"
      />
    </CollapsibleTrigger>
  );
}

function TraceCollapsibleContent({ className, ...props }: CollapsiblePrimitive.Panel.Props) {
  return (
    <CollapsibleContent
      data-slot="trace-collapsible-content"
      className={cn('ps-6 pt-1 pb-2 text-xs text-muted-foreground', className)}
      {...props}
    />
  );
}

export {
  Trace,
  TraceLine,
  TraceIcon,
  TraceTitle,
  TraceDescription,
  TraceCollapsible,
  TraceCollapsibleTrigger,
  TraceCollapsibleContent,
};

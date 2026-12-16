'use client';

import * as React from 'react';
import { CircleCheckIcon, LoaderCircleIcon } from 'lucide-react';

import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@openscout/ui/components/trace';

type ReasoningProps = {
  text: string;
  isStreaming?: boolean;
  duration?: React.ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
};

function Reasoning({
  text,
  isStreaming = false,
  duration,
  defaultOpen,
  open: controlledOpen,
  onOpenChange,
  className,
}: ReasoningProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState<boolean | undefined>(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen ?? isStreaming;

  const line = (
    <TraceLine {...(isStreaming ? { status: 'running' as const } : {})}>
      <TraceIcon>
        {isStreaming ? <LoaderCircleIcon className="animate-spin" /> : <CircleCheckIcon />}
      </TraceIcon>
      <TraceTitle>{isStreaming ? 'Thinking' : 'Thought'}</TraceTitle>
      {duration ? <TraceDescription>{duration}</TraceDescription> : null}
    </TraceLine>
  );

  if (text.length === 0) {
    return <Trace className={className}>{line}</Trace>;
  }

  return (
    <Trace className={className}>
      <TraceCollapsible
        open={open}
        onOpenChange={(next) => {
          setUncontrolledOpen(next);
          onOpenChange?.(next);
        }}
      >
        <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="whitespace-pre-wrap">{text}</TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

export { Reasoning };
export type { ReasoningProps };

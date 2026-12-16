'use client';

import type * as React from 'react';
import { WrenchIcon } from 'lucide-react';

import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockHeader,
  CodeBlockTitle,
} from '@openscout/ui/components/code-block';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
  type TraceStatus,
} from '@openscout/ui/components/trace';

export type ToolState =
  | 'input-streaming'
  | 'input-available'
  | 'approval-requested'
  | 'approval-responded'
  | 'output-available'
  | 'output-error'
  | 'output-denied';

type ToolProps = {
  title: React.ReactNode;
  state?: ToolState;
  input?: unknown;
  output?: unknown;
  errorText?: React.ReactNode;
  icon?: React.ReactNode;
  defaultOpen?: boolean;
  className?: string;
};

function stateStatus(state: ToolState | undefined, streaming: boolean): TraceStatus | undefined {
  switch (state) {
    case 'output-error':
      return 'error';
    case 'approval-requested':
    case 'output-denied':
      // Waiting on a person is neutral, and a user denial is not a failure.
      return 'pending';
    case 'input-streaming':
      return streaming ? 'running' : undefined;
    case 'input-available':
      return 'running';
    case 'approval-responded':
      // The response is recorded; do not keep a spinner running forever.
      return undefined;
    default:
      return undefined;
  }
}

function stateLabel(state: ToolState | undefined): string | undefined {
  switch (state) {
    case 'input-streaming':
      return 'Streaming input';
    case 'input-available':
      return 'Running';
    case 'approval-requested':
      return 'Awaiting approval';
    case 'approval-responded':
      return 'Responded';
    case 'output-available':
      return 'Done';
    case 'output-error':
      return 'Failed';
    case 'output-denied':
      return 'Denied';
    default:
      return undefined;
  }
}

function formatValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  return JSON.stringify(value, null, 2);
}

function outputText(output: unknown, errorText: React.ReactNode) {
  if (errorText !== undefined) return errorText;
  return formatValue(output);
}

function ToolDetail({
  label,
  value,
  variant = 'default',
}: {
  label: string;
  value: React.ReactNode;
  variant?: 'default' | 'destructive';
}) {
  return (
    <CodeBlock size="sm" variant={variant}>
      <CodeBlockHeader>
        <CodeBlockTitle>{label}</CodeBlockTitle>
      </CodeBlockHeader>
      <CodeBlockContent wrap className="max-h-64">
        {value}
      </CodeBlockContent>
    </CodeBlock>
  );
}

function Tool({ title, state, input, output, errorText, icon, defaultOpen, className }: ToolProps) {
  const streaming = state === 'input-streaming';
  const failed = state === 'output-error';
  const denied = state === 'output-denied';
  const hasOutput =
    state === 'output-available' ||
    state === 'output-error' ||
    (denied && (output !== undefined || errorText !== undefined)) ||
    (state === undefined && output !== undefined);
  const hasDetails = input !== undefined || hasOutput;
  const status = stateStatus(state, streaming);
  const label = stateLabel(state);
  const line = (
    <TraceLine {...(status === undefined ? {} : { status })}>
      <TraceIcon>{icon ?? <WrenchIcon />}</TraceIcon>
      <TraceTitle>{title}</TraceTitle>
      {label === undefined ? null : (
        <TraceDescription className="ms-auto">{label}</TraceDescription>
      )}
    </TraceLine>
  );

  if (!hasDetails) {
    return <Trace className={className}>{line}</Trace>;
  }

  return (
    <Trace className={className}>
      <TraceCollapsible defaultOpen={defaultOpen ?? failed}>
        <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-2">
          {input === undefined ? null : <ToolDetail label="Input" value={formatValue(input)} />}
          {hasOutput ? (
            <ToolDetail
              label={failed ? 'Error' : denied ? 'Denied' : 'Output'}
              value={outputText(output, errorText)}
              variant={failed ? 'destructive' : 'default'}
            />
          ) : null}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

export { Tool };
export type { ToolProps };

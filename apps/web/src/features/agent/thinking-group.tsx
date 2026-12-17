import { BrainIcon, CircleAlertIcon, CircleCheckIcon } from 'lucide-react';
import { useState } from 'react';

import { useT } from '../../i18n/hooks';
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
import { ToolStep } from './tool-step';
import type { ThinkingPart } from './transcript-items';
import type { ToolApprovalHandler } from './tool-approval';

const RUNNING_STATES: ReadonlySet<string> = new Set([
  'input-streaming',
  'input-available',
  'approval-requested',
  'approval-responded',
]);

function isPendingApproval(part: ThinkingPart): boolean {
  return part.type !== 'reasoning' && part.state === 'approval-requested';
}

function isRunning(part: ThinkingPart, streaming: boolean): boolean {
  // A settled message cannot still be running anything: a part persisted while
  // a run was interrupted keeps its `streaming`/`input-available` state, which
  // would otherwise pin the group to "Researching" forever.
  if (!streaming) {
    return false;
  }
  if (part.type === 'reasoning') {
    return part.state === 'streaming';
  }
  return RUNNING_STATES.has(part.state);
}

function isFailed(part: ThinkingPart): boolean {
  // A user denial is a deliberate outcome, not a failure: it must not tint the
  // group red or add a failed count.
  return part.type !== 'reasoning' && part.state === 'output-error';
}

function ReasoningStep({ part }: { part: Extract<ThinkingPart, { type: 'reasoning' }> }) {
  const t = useT();
  const text = typeof part.text === 'string' ? part.text : '';
  const preview = text.split('\n')[0] ?? '';

  return (
    <div className="flex flex-col gap-1 py-1">
      <TraceLine>
        <TraceIcon>
          <BrainIcon />
        </TraceIcon>
        <TraceTitle>{t('agent.thinking.reasoning')}</TraceTitle>
        {preview === '' ? null : (
          <TraceDescription className="min-w-0 truncate">{preview}</TraceDescription>
        )}
      </TraceLine>
      {text === '' ? null : (
        <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words ps-6 text-xs text-muted-foreground">
          {text}
        </p>
      )}
    </div>
  );
}

/**
 * Consecutive reasoning and tool parts as one collapsible "thinking" section.
 * It opens while work is in flight and collapses once the turn settles; a
 * manual toggle wins until the next approval arrives, which forces it open.
 *
 * `streaming` (default true) marks the owning message as still receiving
 * chunks; pass `false` for settled history so an interrupted part cannot keep
 * the group running.
 */
export function ThinkingGroup({
  parts,
  streaming = true,
  onApprovalResponse,
}: {
  parts: ThinkingPart[];
  streaming?: boolean;
  onApprovalResponse?: ToolApprovalHandler | undefined;
}) {
  const t = useT();
  const [override, setOverride] = useState<boolean | undefined>(undefined);

  const running = parts.some((part) => isRunning(part, streaming));
  const failed = parts.filter(isFailed).length;
  const approvalPending = parts.some(isPendingApproval);
  const open = approvalPending ? true : (override ?? running);
  // Steps are tool calls (plus the text/plan work around them), not reasoning
  // fragments; a group always reports at least one step.
  const stepCount = Math.max(1, parts.filter((part) => part.type !== 'reasoning').length);

  const summary = running
    ? t('agent.thinking.running', { count: stepCount })
    : failed > 0
      ? t('agent.thinking.failed', { count: stepCount, failed })
      : t('agent.thinking.done', { count: stepCount });

  const Icon = running ? BrainIcon : failed > 0 ? CircleAlertIcon : CircleCheckIcon;
  const status = running ? 'running' : failed > 0 ? 'error' : undefined;

  return (
    <Trace className="my-1">
      <TraceCollapsible
        open={open}
        onOpenChange={(next) => {
          setOverride(next);
        }}
      >
        <TraceCollapsibleTrigger>
          <TraceLine {...(status === undefined ? {} : { status })}>
            <TraceIcon>
              <Icon className={running ? 'motion-safe:animate-pulse' : undefined} />
            </TraceIcon>
            <TraceTitle>{summary}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          {parts.map((part, index) =>
            part.type === 'reasoning' ? (
              <ReasoningStep key={part.id ?? `reasoning-${index}`} part={part} />
            ) : (
              <ToolStep key={part.toolCallId} part={part} onApprovalResponse={onApprovalResponse} />
            ),
          )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

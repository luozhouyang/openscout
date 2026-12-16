'use client';

import * as React from 'react';
import { CircleAlertIcon, CircleCheckIcon, CircleDashedIcon, LoaderCircleIcon } from 'lucide-react';

import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@openscout/ui/components/trace';
import { cn } from '@openscout/ui/lib/utils';

export type TaskStepStatus = 'pending' | 'running' | 'done' | 'error';
export type TaskStatus = TaskStepStatus;

type TaskStep = {
  title: React.ReactNode;
  status?: TaskStepStatus;
};

type TaskProps = {
  title?: React.ReactNode;
  steps: TaskStep[];
  status?: TaskStatus;
  defaultOpen?: boolean;
  className?: string;
};

function stepTraceStatus(status: TaskStepStatus | undefined) {
  switch (status) {
    case 'running':
      return 'running' as const;
    case 'error':
      return 'error' as const;
    case 'pending':
      return 'pending' as const;
    default:
      return undefined;
  }
}

function StepIcon({ status }: { status: TaskStepStatus | undefined }) {
  switch (status) {
    case 'running':
      return <LoaderCircleIcon className="animate-spin" />;
    case 'error':
      return <CircleAlertIcon />;
    case 'pending':
      return <CircleDashedIcon />;
    default:
      return <CircleCheckIcon />;
  }
}

function aggregateStatus(steps: TaskStep[], status?: TaskStatus): TaskStatus {
  if (status) return status;
  if (steps.some((step) => step.status === 'error')) return 'error';
  if (steps.some((step) => step.status === 'running')) return 'running';
  if (steps.some((step) => step.status === 'pending')) return 'pending';
  return 'done';
}

function Task({ title, steps, status, defaultOpen, className }: TaskProps) {
  const taskStatus = aggregateStatus(steps, status);
  const [open, setOpen] = React.useState<boolean | undefined>(defaultOpen);

  const lines = steps.map((step, index) => {
    const lineStatus = stepTraceStatus(step.status);
    return (
      <TraceLine key={index} {...(lineStatus === undefined ? {} : { status: lineStatus })}>
        <TraceIcon>
          <StepIcon status={step.status} />
        </TraceIcon>
        <TraceTitle>{step.title}</TraceTitle>
      </TraceLine>
    );
  });
  const triggerStatus = stepTraceStatus(taskStatus);

  if (title === undefined) {
    return <Trace className={cn('gap-1', className)}>{lines}</Trace>;
  }

  return (
    <Trace className={className}>
      <TraceCollapsible
        open={open ?? taskStatus === 'running'}
        onOpenChange={(next) => setOpen(next)}
      >
        <TraceCollapsibleTrigger>
          <TraceLine {...(triggerStatus === undefined ? {} : { status: triggerStatus })}>
            <TraceIcon>
              <StepIcon status={taskStatus} />
            </TraceIcon>
            <TraceTitle>{title}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-0.5" keepMounted>
          {lines}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

export { Task };
export type { TaskProps, TaskStep };

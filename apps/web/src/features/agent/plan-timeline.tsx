import { Badge } from '@openscout/ui/components/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';

import { useT, type TranslateFunction } from '../../i18n/hooks';
import type { AgentDataParts, AgentPlanStep } from './types';

/** Plan data part payload emitted by the research runtime. */
export type AgentPlan = AgentDataParts['plan'];

type PlanBadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline';

function stepStatusVariant(status: string): PlanBadgeVariant {
  switch (status) {
    case 'completed':
    case 'done':
      return 'default';
    case 'failed':
    case 'error':
      return 'destructive';
    case 'running':
    case 'in-progress':
      return 'outline';
    default:
      return 'secondary';
  }
}

/** Map the runtime status onto a translated label, keeping unknown values raw. */
function stepStatusLabel(status: string, t: TranslateFunction): string {
  switch (status) {
    case 'pending':
      return t('agent.plan.status.pending');
    case 'running':
    case 'in-progress':
      return t('agent.plan.status.running');
    case 'completed':
    case 'done':
      return t('agent.plan.status.completed');
    case 'failed':
    case 'error':
      return t('agent.plan.status.failed');
    default:
      return status;
  }
}

function PlanStep({ step, index }: { step: AgentPlanStep; index: number }) {
  const t = useT();
  const status = step.status ?? 'pending';
  return (
    <li className="flex items-center justify-between gap-3 text-sm">
      <span className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-[0.7rem] text-muted-foreground"
        >
          {index + 1}
        </span>
        <span className="truncate font-medium text-foreground">{step.name}</span>
        <code className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-xs text-muted-foreground">
          {step.tool}
        </code>
      </span>
      <Badge variant={stepStatusVariant(status)}>{stepStatusLabel(status, t)}</Badge>
    </li>
  );
}

/**
 * Ordered view of the agent's research plan. The runtime may resend the plan as
 * steps advance; because the message part is replaced rather than appended, the
 * list reflects the latest known status per step id.
 */
export function PlanTimeline({ plan }: { plan: AgentPlan }) {
  const t = useT();
  // Persisted/streamed JSON can be malformed; never fail the transcript.
  const steps = Array.isArray(plan?.steps) ? plan.steps : [];
  const empty = steps.length === 0;

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t('agent.plan.title')}</CardTitle>
        <CardDescription>
          {empty
            ? t('agent.plan.empty')
            : steps.length === 1
              ? t('agent.plan.steps.one')
              : t('agent.plan.steps.other', { count: steps.length })}
        </CardDescription>
      </CardHeader>
      {empty ? null : (
        <CardContent>
          <ol className="flex flex-col gap-2">
            {steps.map((step, index) => (
              <PlanStep key={step.id} step={step} index={index} />
            ))}
          </ol>
        </CardContent>
      )}
    </Card>
  );
}

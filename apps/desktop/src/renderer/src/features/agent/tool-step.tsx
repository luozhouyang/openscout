import { Button } from '@product-scout/ui/components/button';
import {
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  DatabaseIcon,
  FileTextIcon,
  GlobeIcon,
  Loader2Icon,
  PlugIcon,
  SearchIcon,
  SlashIcon,
  WrenchIcon,
  XCircleIcon,
} from 'lucide-react';
import { useState } from 'react';

import { useT, type TranslateFunction } from '../../i18n/hooks';
import { ApprovalCard } from './approval-card';
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@product-scout/ui/components/trace';
import type { AgentToolPart } from './transcript-items';
import type { ToolApprovalHandler } from './tool-approval';
import {
  MAX_PAYLOAD_LENGTH,
  humanizeToolName,
  previewJson,
  toolArgSummary,
  toolCategory,
} from './tool-meta';

/**
 * Localized verbs for the common tool families. Missing translations fall back
 * to the humanized tool name instead of rendering a raw i18n key.
 */
export function toolVerb(name: string, t: TranslateFunction): string | undefined {
  let key: string | undefined;
  if (/^search/i.test(name)) {
    key = 'agent.tool.verb.search';
  } else if (/fetch|http|browse/i.test(name)) {
    key = 'agent.tool.verb.fetch';
  } else if (/read|get/i.test(name)) {
    key = 'agent.tool.verb.read';
  } else if (/db|sql|query/i.test(name)) {
    key = 'agent.tool.verb.query';
  }
  if (key === undefined) {
    return undefined;
  }
  const translated = t(key);
  return translated === key ? undefined : translated;
}

const CATEGORY_ICONS = {
  search: SearchIcon,
  web: GlobeIcon,
  database: DatabaseIcon,
  file: FileTextIcon,
  mcp: PlugIcon,
  tool: WrenchIcon,
} as const;

/** Human-readable lifecycle label; the badge-less line carries the state. */
export function toolStateLabel(state: AgentToolPart['state'], t: TranslateFunction): string {
  switch (state) {
    case 'input-streaming':
      return t('agent.tool.state.inputStreaming');
    case 'input-available':
      return t('agent.tool.state.inputAvailable');
    case 'output-available':
      return t('agent.tool.state.outputAvailable');
    case 'output-error':
      return t('agent.tool.state.outputError');
    case 'output-denied':
      return t('agent.tool.state.outputDenied');
    case 'approval-requested':
      return t('agent.tool.state.approvalRequested');
    case 'approval-responded':
      return t('agent.tool.state.approvalResponded');
  }
}

function traceStatus(state: AgentToolPart['state']): 'running' | 'error' | 'pending' | undefined {
  switch (state) {
    case 'input-streaming':
    case 'input-available':
    case 'approval-responded':
      return 'running';
    case 'approval-requested':
      return 'pending';
    case 'output-error':
      return 'error';
    case 'output-denied':
      // A user denial is neutral, not a failure.
      return 'pending';
    case 'output-available':
      return undefined;
  }
}

/** Icon shown at the end of the line; the text label is always present too. */
function StatusIcon({ state }: { state: AgentToolPart['state'] }) {
  switch (state) {
    case 'input-streaming':
    case 'input-available':
      return <Loader2Icon aria-hidden="true" className="size-3.5 shrink-0 animate-spin" />;
    case 'approval-requested':
      return <ClockIcon aria-hidden="true" className="size-3.5 shrink-0" />;
    case 'approval-responded':
    case 'output-available':
      return <CheckIcon aria-hidden="true" className="size-3.5 shrink-0" />;
    case 'output-error':
      return <XCircleIcon aria-hidden="true" className="size-3.5 shrink-0" />;
    case 'output-denied':
      return <SlashIcon aria-hidden="true" className="size-3.5 shrink-0" />;
  }
}

function Payload({ label, value }: { label: string; value: unknown }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const { text, truncated } = previewJson(value);
  const shown = truncated && !expanded ? `${text.slice(0, MAX_PAYLOAD_LENGTH)}…` : text;

  return (
    <div className="flex flex-col gap-1">
      <p className="font-medium text-foreground">{label}</p>
      <pre className="max-h-60 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap break-words">
        {shown}
      </pre>
      {truncated && !expanded ? (
        <Button
          type="button"
          variant="link"
          size="xs"
          className="h-auto w-fit justify-start p-0"
          onClick={() => {
            setExpanded(true);
          }}
        >
          <ChevronDownIcon aria-hidden="true" />
          {t('agent.tool.showAll')}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * One tool call as a single trace line. Input and output live behind the
 * disclosure; an approval request stays outside it and is always visible.
 */
export function ToolStep({
  part,
  onApprovalResponse,
}: {
  part: AgentToolPart;
  onApprovalResponse?: ToolApprovalHandler | undefined;
}) {
  const t = useT();
  const name = part.type === 'dynamic-tool' ? part.toolName : part.type.slice('tool-'.length);
  const category = toolCategory(name);
  const Icon = CATEGORY_ICONS[category];
  const summary = 'input' in part ? toolArgSummary(part.input) : undefined;
  const input = 'input' in part ? part.input : undefined;
  const status = traceStatus(part.state);
  const verb = toolVerb(name, t);

  return (
    <div className="flex flex-col">
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine {...(status === undefined ? {} : { status })}>
            <TraceIcon>
              <Icon />
            </TraceIcon>
            <TraceTitle title={humanizeToolName(name)}>
              {verb ?? humanizeToolName(name)}
              {summary === undefined ? null : (
                <span className="text-muted-foreground"> · {summary}</span>
              )}
            </TraceTitle>
            <TraceDescription className="ms-auto">{toolStateLabel(part.state, t)}</TraceDescription>
            <StatusIcon state={part.state} />
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          {input === undefined ? null : <Payload label={t('agent.tool.input')} value={input} />}
          {part.state === 'output-available' ? (
            <Payload label={t('agent.tool.output')} value={part.output} />
          ) : null}
          {part.state === 'output-error' ? (
            <p role="alert" className="text-destructive">
              {part.errorText}
            </p>
          ) : null}
          {part.state === 'output-denied' ? (
            <p className="text-muted-foreground">{t('agent.tool.outputDenied')}</p>
          ) : null}
        </TraceCollapsibleContent>
      </TraceCollapsible>

      {onApprovalResponse === undefined ? null : (
        <ApprovalCard part={part} onApprovalResponse={onApprovalResponse} />
      )}
    </div>
  );
}

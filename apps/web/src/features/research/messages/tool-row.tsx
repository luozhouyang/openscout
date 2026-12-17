import {
  ResearchContextSchema,
  ResearchCriticFindingSchema,
  ResearchCriticReportSchema,
  ResearchPublishResultSchema,
  type ResearchCriticFinding,
} from '@openscout/contracts';
import { Tool } from '@openscout/ui/ai-elements/tool';
import { useT } from '../../../i18n';
import { humanizeToolName } from '../../agent/tool-meta';
import { toolPartName, type AgentToolPart } from '../../agent/transcript-items';
import { ContractRefusalCard } from './contract-refusal-card';
import { CriticCard } from './critic-card';
import { ReportCard } from './report-card';
import { ResearchContextCard } from './research-context-card';

const TOOL_TITLE_KEYS: Record<string, string> = {
  start_research: 'research.cards.tool.start',
  get_research_context: 'research.cards.tool.context',
  check_research: 'research.cards.tool.check',
  finalize_research: 'research.cards.tool.finalize',
  note_finding: 'research.cards.tool.note',
};

/** i18n key for a known research tool, or the humanized name otherwise. */
export function toolRowTitle(name: string): string {
  return TOOL_TITLE_KEYS[name] ?? humanizeToolName(name);
}

function outputRecord(part: AgentToolPart): Record<string, unknown> | undefined {
  if (part.state !== 'output-available' || !('output' in part)) {
    return undefined;
  }
  const output = part.output;
  if (output === null || typeof output !== 'object') {
    return undefined;
  }
  return output as Record<string, unknown>;
}

function errorText(part: AgentToolPart): string {
  return 'errorText' in part && typeof part.errorText === 'string' ? part.errorText : '';
}

/**
 * Refusal findings arrive as warnings: the first is
 * `CONTRACT_REFUSED: <message>`, followed by `<code>: <message>` lines.
 */
export function refusalFindings(
  warnings: readonly string[],
  fallback: string,
): ResearchCriticFinding[] {
  const findings: ResearchCriticFinding[] = [];
  for (const warning of warnings) {
    if (warning.startsWith('CONTRACT_REFUSED:')) {
      findings.push({
        code: 'contract_refused',
        severity: 'error',
        message: warning.slice('CONTRACT_REFUSED:'.length).trim() || fallback,
      });
      continue;
    }
    const separator = warning.indexOf(':');
    if (separator <= 0) {
      continue;
    }
    const parsed = ResearchCriticFindingSchema.safeParse({
      code: warning.slice(0, separator).trim(),
      severity: 'error',
      message: warning.slice(separator + 1).trim(),
    });
    if (parsed.success) {
      findings.push(parsed.data);
    }
  }
  if (findings.length === 0) {
    findings.push({ code: 'contract_refused', severity: 'error', message: fallback });
  }
  return findings;
}

function readWarnings(record: Record<string, unknown> | undefined): string[] {
  if (record === undefined || !Array.isArray(record['warnings'])) {
    return [];
  }
  return record['warnings'].filter((warning): warning is string => typeof warning === 'string');
}

/** One generic tool call as an AI Elements Tool trace. */
export function ToolRow({ part }: { part: AgentToolPart }) {
  const t = useT();
  const name = toolPartName(part);

  return (
    <Tool
      title={t(toolRowTitle(name))}
      state={part.state}
      input={'input' in part ? part.input : undefined}
      output={'output' in part ? part.output : undefined}
      {...(errorText(part) === '' ? {} : { errorText: errorText(part) })}
    />
  );
}

export interface ResearchToolPartProps {
  part: AgentToolPart;
  /** Turns a gap/artifact action into a composer draft. */
  onComposerSuggestion?: ((text: string) => void) | undefined;
  /** Sends a card's follow-up request to the agent. */
  onAskAgent?: ((text: string) => void) | undefined;
}

/**
 * Maps the five research tools to inline cards. Every branch falls back to the
 * generic Tool row while the call is still running or its payload is malformed,
 * so a stream in progress never blanks the transcript.
 */
export function ResearchToolPart({
  part,
  onComposerSuggestion,
  onAskAgent,
}: ResearchToolPartProps) {
  const t = useT();
  const name = toolPartName(part);
  const output = outputRecord(part);

  if (name === 'get_research_context') {
    const parsed = output === undefined ? undefined : ResearchContextSchema.safeParse(output);
    if (parsed?.success === true) {
      const fill =
        onComposerSuggestion === undefined
          ? undefined
          : (gap: { code: string; message: string }) => {
              onComposerSuggestion(
                t('research.cards.context.fillPrompt', {
                  code: gap.code,
                  message: gap.message,
                }),
              );
            };
      const viewArtifact =
        onComposerSuggestion === undefined
          ? undefined
          : (artifact: { id: string; kind: string }) => {
              onComposerSuggestion(
                t('research.cards.artifact.viewPrompt', {
                  id: artifact.id,
                  kind: artifact.kind,
                }),
              );
            };
      const recomputeArtifact =
        onComposerSuggestion === undefined
          ? undefined
          : (artifact: { id: string; kind: string }) => {
              onComposerSuggestion(
                t('research.cards.artifact.recomputePrompt', {
                  id: artifact.id,
                  kind: artifact.kind,
                }),
              );
            };

      return (
        <ResearchContextCard
          context={parsed.data}
          {...(fill === undefined ? {} : { onFillGap: fill })}
          {...(viewArtifact === undefined ? {} : { onViewArtifact: viewArtifact })}
          {...(recomputeArtifact === undefined ? {} : { onRecomputeArtifact: recomputeArtifact })}
        />
      );
    }
    return <ToolRow part={part} />;
  }

  if (name === 'check_research') {
    const parsed = output === undefined ? undefined : ResearchCriticReportSchema.safeParse(output);
    if (parsed?.success === true) {
      return (
        <CriticCard
          findings={parsed.data.findings}
          {...(onAskAgent === undefined ? {} : { onAskAgent })}
        />
      );
    }
    return <ToolRow part={part} />;
  }

  if (name === 'finalize_research') {
    const published =
      output === undefined ? undefined : ResearchPublishResultSchema.safeParse(output);
    if (published?.success === true) {
      return <ReportCard result={published.data} />;
    }

    const refused =
      output?.['status'] === 'unsupported' || errorText(part).includes('CONTRACT_REFUSED');
    if (refused) {
      const findings = refusalFindings(
        readWarnings(output),
        errorText(part) || t('research.cards.refusal.fallback'),
      );
      return (
        <ContractRefusalCard
          findings={findings}
          onContinue={() => {
            onAskAgent?.(t('research.cards.refusal.continuePrompt'));
          }}
          onPublishInconclusive={() => {
            onAskAgent?.(t('research.cards.refusal.publishPrompt'));
          }}
        />
      );
    }
    return <ToolRow part={part} />;
  }

  return <ToolRow part={part} />;
}

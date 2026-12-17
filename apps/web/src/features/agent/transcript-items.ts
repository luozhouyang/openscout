import { isToolUIPart } from 'ai';

import type { AgentUIMessage } from './types';

export type AgentMessagePart = AgentUIMessage['parts'][number];

/** Every static or dynamic tool part in an agent message. */
export type AgentToolPart =
  | Extract<AgentMessagePart, { type: `tool-${string}` }>
  | Extract<AgentMessagePart, { type: 'dynamic-tool' }>;

export type ThinkingPart = Extract<AgentMessagePart, { type: 'reasoning' }> | AgentToolPart;

export type TranscriptItem =
  | { type: 'thinking'; key: string; parts: ThinkingPart[] }
  | { type: 'part'; key: string; part: AgentMessagePart };

/**
 * Research-run tools carry first-class state (coverage, findings, publish
 * result) and render as inline cards. They are boundaries rather than thinking
 * steps so the cards stay visible after the run settles.
 */
export const RESEARCH_TOOL_NAMES = [
  'get_research_context',
  'check_research',
  'finalize_research',
  'start_research',
  'note_finding',
] as const;

const RESEARCH_TOOL_NAME_SET: ReadonlySet<string> = new Set(RESEARCH_TOOL_NAMES);

/** The exact tool name behind a static or dynamic tool part. */
export function toolPartName(part: AgentToolPart): string {
  return part.type === 'dynamic-tool' ? part.toolName : part.type.slice('tool-'.length);
}

export function isResearchToolPart(part: AgentMessagePart): part is AgentToolPart {
  if (part.type !== 'dynamic-tool' && !part.type.startsWith('tool-')) {
    return false;
  }
  return RESEARCH_TOOL_NAME_SET.has(toolPartName(part as AgentToolPart));
}

/**
 * Parts that render on their own and therefore end the current thinking group.
 * `step-start` is deliberately absent: the AI SDK inserts one per step, so
 * treating it as a boundary would fragment a multi-step run.
 *
 * This is the single source of truth: the transcript builder flushes on these
 * parts and `PartView` refuses to render anything else.
 */
export const RENDERABLE_PART_TYPES = [
  'text',
  'data-plan',
  'data-evidence',
  'data-artifact',
  'data-collection',
  'source-url',
] as const;

const RENDERABLE_PART_TYPE_SET: ReadonlySet<string> = new Set(RENDERABLE_PART_TYPES);

export function isRenderablePart(part: AgentMessagePart): boolean {
  return RENDERABLE_PART_TYPE_SET.has(part.type);
}

/**
 * Validates the persisted shape before treating a part as thinking. A malformed
 * reasoning/tool part is skipped like an unknown part rather than crashing the
 * transcript.
 */
function asThinkingPart(part: AgentMessagePart): ThinkingPart | undefined {
  if (part.type === 'reasoning') {
    return typeof (part as { text?: unknown }).text === 'string' ? part : undefined;
  }
  if (isToolUIPart(part)) {
    const candidate = part as { toolCallId?: unknown; state?: unknown };
    if (typeof candidate.toolCallId !== 'string' || typeof candidate.state !== 'string') {
      return undefined;
    }
    return part as AgentToolPart;
  }
  return undefined;
}

/**
 * Stable identity for a part. Text parts carry no id, so they fall back to the
 * owning message id plus their position; every part that has an id uses it.
 */
export function partKey(part: AgentMessagePart, messageId: string, index: number): string {
  switch (part.type) {
    case 'reasoning':
      return part.id ?? `${messageId}:reasoning:${index}`;
    case 'data-plan':
      return part.id ?? `${messageId}:plan:${part.data?.planId ?? 'unknown'}:${index}`;
    case 'data-evidence':
      return part.id ?? `${messageId}:evidence:${index}`;
    case 'source-url':
      return part.sourceId;
    default:
      return isToolUIPart(part) ? part.toolCallId : `${messageId}:${part.type}:${index}`;
  }
}

/**
 * Splits one assistant message into ordered render items. Adjacent reasoning
 * and tool parts collapse into one `thinking` item, including across AI SDK
 * step boundaries. Renderable parts (text, plan, evidence, artifacts, sources)
 * and the five research tools are boundaries; step markers, files and unknown
 * parts are skipped without flushing, so they never split a run.
 */
export function buildTranscriptItems(
  parts: AgentMessagePart[],
  messageId: string,
): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  let thinking: { key: string; parts: ThinkingPart[] } | undefined;

  const flush = (): void => {
    if (thinking === undefined) {
      return;
    }
    if (thinking.parts.length > 0) {
      items.push({ type: 'thinking', key: thinking.key, parts: thinking.parts });
    }
    thinking = undefined;
  };

  parts.forEach((part, index) => {
    const thinkingPart = asThinkingPart(part);

    if (thinkingPart !== undefined) {
      if (isResearchToolPart(part)) {
        // A research tool is a rendered card, not a folded-away step.
        flush();
        items.push({ type: 'part', key: partKey(part, messageId, index), part });
        return;
      }
      if (thinking === undefined) {
        thinking = { key: partKey(part, messageId, index), parts: [thinkingPart] };
      } else {
        thinking.parts.push(thinkingPart);
      }
      return;
    }

    if (!isRenderablePart(part)) {
      // Unknown or non-visual parts are skipped without becoming a boundary.
      return;
    }

    flush();
    items.push({ type: 'part', key: partKey(part, messageId, index), part });
  });

  flush();
  return items;
}

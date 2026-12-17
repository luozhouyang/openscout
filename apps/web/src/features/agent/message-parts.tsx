import { isToolUIPart } from 'ai';
import { useMemo, type ReactNode } from 'react';

import { ArtifactCard } from '../research/messages/artifact-card';
import { CollectionCard } from '../research/messages/collection-card';
import type { ToolApprovalHandler } from './tool-approval';
import {
  buildTranscriptItems,
  isRenderablePart,
  type AgentToolPart,
  type TranscriptItem,
} from './transcript-items';
import { EvidenceCitations } from './evidence-citations';
import { PlanTimeline } from './plan-timeline';
import { ThinkingGroup } from './thinking-group';
import { ToolStep } from './tool-step';
import type { AgentUIMessage } from './types';

/** Only schemes the main window can open are rendered as links. */
function isHttpUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function SourceLink({ item }: { item: Extract<TranscriptItem, { type: 'part' }> }) {
  const part = item.part;
  if (part.type !== 'source-url') {
    return null;
  }
  const label = part.title ?? part.url;

  if (!isHttpUrl(part.url)) {
    return (
      <span title={part.url} className="text-sm break-all text-muted-foreground select-text">
        {label}
      </span>
    );
  }

  return (
    <a
      href={part.url}
      target="_blank"
      rel="noreferrer"
      className="text-sm text-primary underline underline-offset-4 hover:text-primary/80"
    >
      {label}
    </a>
  );
}

function PartView({
  item,
  onApprovalResponse,
  renderToolPart,
}: {
  item: Extract<TranscriptItem, { type: 'part' }>;
  onApprovalResponse?: ToolApprovalHandler | undefined;
  renderToolPart?: ((part: AgentToolPart) => ReactNode) | undefined;
}) {
  const part = item.part;

  if (isToolUIPart(part)) {
    const toolPart = part as AgentToolPart;
    return renderToolPart === undefined ? (
      <ToolStep part={toolPart} onApprovalResponse={onApprovalResponse} />
    ) : (
      renderToolPart(toolPart)
    );
  }

  if (!isRenderablePart(part)) {
    return null;
  }

  if (part.type === 'text') {
    return <p className="text-sm leading-6 whitespace-pre-wrap break-words">{part.text}</p>;
  }

  if (part.type === 'data-plan') {
    return <PlanTimeline plan={part.data} />;
  }

  if (part.type === 'data-evidence') {
    return <EvidenceCitations evidence={part.data} />;
  }

  if (part.type === 'data-artifact') {
    return <ArtifactCard artifact={part.data} />;
  }

  if (part.type === 'data-collection') {
    return <CollectionCard {...part.data} />;
  }

  if (part.type === 'source-url') {
    return <SourceLink item={item} />;
  }

  // A lone tool/reasoning part never lands here: buildTranscriptItems groups
  // them. Anything else (files, step boundaries, unknown parts) renders nothing.
  return null;
}

/**
 * Renders the parts of an agent message in order. Reasoning and tool parts are
 * grouped into a collapsible thinking section; everything else renders inline
 * where it appears.
 *
 * `streaming` says whether this message is still receiving chunks. A settled
 * message must never keep showing a running thinking group just because a part
 * was persisted mid-stream.
 */
export function MessageParts({
  message,
  onApprovalResponse,
  streaming = true,
  renderToolPart,
}: {
  message: AgentUIMessage;
  onApprovalResponse?: ToolApprovalHandler | undefined;
  streaming?: boolean;
  /** Research tool cards; omitted callers fall back to the generic tool row. */
  renderToolPart?: ((part: AgentToolPart) => ReactNode) | undefined;
}) {
  const items = useMemo(
    () => buildTranscriptItems(message.parts, message.id),
    [message.parts, message.id],
  );

  return (
    <div className="flex flex-col gap-2">
      {items.map((item) =>
        item.type === 'thinking' ? (
          <ThinkingGroup
            key={item.key}
            parts={item.parts}
            streaming={streaming}
            onApprovalResponse={onApprovalResponse}
          />
        ) : (
          <PartView
            key={item.key}
            item={item}
            onApprovalResponse={onApprovalResponse}
            renderToolPart={renderToolPart}
          />
        ),
      )}
    </div>
  );
}

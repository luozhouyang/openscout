import { Button } from '@product-scout/ui/components/button';
import { Textarea } from '@product-scout/ui/components/textarea';
import { ChevronDownIcon, ChevronUpIcon } from 'lucide-react';
import { useState } from 'react';

import { useT } from '../../i18n/hooks';
import type { AgentToolPart } from './transcript-items';
import type { ToolApprovalHandler } from './tool-approval';
import {
  MAX_PAYLOAD_LENGTH,
  humanizeToolName,
  previewJson,
  toolArgFields,
  toolArgSummary,
} from './tool-meta';

/**
 * The persisted approval envelope, read defensively: a malformed part may omit
 * it entirely or carry unexpected field types.
 */
interface ApprovalEnvelope {
  id?: unknown;
  approved?: unknown;
  requestReason?: unknown;
  isAutomatic?: unknown;
}

function approvalOf(part: AgentToolPart): ApprovalEnvelope | undefined {
  return (part as { approval?: ApprovalEnvelope }).approval;
}

function toolNameOf(part: AgentToolPart): string {
  return part.type === 'dynamic-tool' ? part.toolName : part.type.slice('tool-'.length);
}

/**
 * Inline approval for one tool call. It renders below the tool's trace line,
 * outside the collapsible detail, so a collapsed group can never hide a
 * decision the agent is waiting on.
 */
export function ApprovalCard({
  part,
  onApprovalResponse,
}: {
  part: AgentToolPart;
  onApprovalResponse: ToolApprovalHandler;
}) {
  const t = useT();
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState('');
  const [responding, setResponding] = useState(false);
  const [showFullInput, setShowFullInput] = useState(false);

  if (part.state === 'approval-requested') {
    const approval = approvalOf(part);
    // A persisted part without an approval envelope cannot be answered.
    if (approval === undefined || typeof approval.id !== 'string') {
      return null;
    }

    const approvalId = approval.id;
    const input = 'input' in part ? part.input : undefined;
    const summary = toolArgSummary(input);
    const fields = toolArgFields(input);
    const inputPreview = previewJson(input);
    const requestReason =
      typeof approval.requestReason === 'string' ? approval.requestReason : undefined;

    const respond = (approved: boolean): void => {
      if (responding) return;
      setResponding(true);
      const trimmed = reason.trim();
      void Promise.resolve()
        .then(() =>
          onApprovalResponse({
            id: approvalId,
            approved,
            ...(trimmed === '' ? {} : { reason: trimmed }),
          }),
        )
        .catch(() => {
          // The chat reports failures through its own error state; the buttons
          // must recover so the user can retry.
        })
        .finally(() => {
          setResponding(false);
        });
    };

    return (
      <div
        role="group"
        aria-label={t('agent.tool.approval.title')}
        className="mt-1 flex flex-col gap-2 rounded-md border border-border bg-muted/40 px-3 py-2"
      >
        <div>
          <p className="font-medium text-foreground">{t('agent.tool.approval.title')}</p>
          <p className="text-xs text-foreground">
            {humanizeToolName(toolNameOf(part))}
            {summary === undefined ? null : (
              <span className="text-muted-foreground"> · {summary}</span>
            )}
          </p>
          <p className="text-xs text-muted-foreground">{t('agent.tool.approval.description')}</p>
          {requestReason === undefined ? null : (
            <p className="mt-1 text-xs text-muted-foreground">{requestReason}</p>
          )}
        </div>

        {fields.length === 0 ? null : (
          <dl className="flex flex-col gap-1 text-xs">
            {fields.map(([key, value]) => (
              <div key={key} className="grid grid-cols-[7rem_1fr] gap-x-3">
                <dt className="font-medium text-muted-foreground">{key}</dt>
                <dd className="min-w-0 break-words">{value}</dd>
              </div>
            ))}
          </dl>
        )}

        {input === undefined ? null : (
          <details className="text-xs">
            <summary className="cursor-pointer text-muted-foreground">
              {t('agent.tool.input')}
            </summary>
            <pre className="mt-1 max-h-60 overflow-auto rounded-md bg-muted/50 p-2 font-mono whitespace-pre-wrap break-words">
              {inputPreview.truncated && !showFullInput
                ? `${inputPreview.text.slice(0, MAX_PAYLOAD_LENGTH)}…`
                : inputPreview.text}
            </pre>
            {inputPreview.truncated ? (
              <Button
                type="button"
                variant="link"
                size="xs"
                className="mt-1 h-auto w-fit justify-start p-0"
                onClick={() => {
                  setShowFullInput(!showFullInput);
                }}
              >
                {showFullInput ? (
                  <ChevronUpIcon aria-hidden="true" />
                ) : (
                  <ChevronDownIcon aria-hidden="true" />
                )}
                {showFullInput ? t('agent.tool.showLess') : t('agent.tool.showAll')}
              </Button>
            ) : null}
          </details>
        )}

        {denying ? (
          <div className="flex flex-col gap-2">
            <Textarea
              aria-label={t('agent.tool.approval.reasonLabel')}
              placeholder={t('agent.tool.approval.reasonPlaceholder')}
              value={reason}
              disabled={responding}
              onChange={(event) => {
                setReason(event.target.value);
              }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="destructive"
                disabled={responding}
                onClick={() => respond(false)}
              >
                {t('agent.tool.approval.confirmDeny')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={responding}
                onClick={() => {
                  setDenying(false);
                }}
              >
                {t('agent.tool.approval.cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={responding} onClick={() => respond(true)}>
              {t('agent.tool.approve')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={responding}
              onClick={() => {
                setDenying(true);
              }}
            >
              {t('agent.tool.deny')}
            </Button>
            {responding ? (
              <span role="status" className="text-xs text-muted-foreground">
                {t('agent.tool.waiting')}
              </span>
            ) : null}
          </div>
        )}
      </div>
    );
  }

  if (part.state === 'approval-responded' || part.state === 'output-denied') {
    const approval = approvalOf(part);
    const approved = part.state === 'approval-responded' && approval?.approved === true;
    return (
      <p role="status" className="mt-1 text-xs text-muted-foreground">
        {approved ? t('agent.tool.approval.granted') : t('agent.tool.approval.denied')}
      </p>
    );
  }

  if (part.state === 'output-available') {
    const approval = approvalOf(part);
    if (approval === undefined) {
      return null;
    }
    return (
      <p role="status" className="mt-1 text-xs text-muted-foreground">
        {approval.isAutomatic === true
          ? t('agent.tool.approval.auto')
          : t('agent.tool.approval.granted')}
      </p>
    );
  }

  return null;
}

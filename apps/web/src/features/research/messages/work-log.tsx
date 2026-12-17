import type { ReactNode } from 'react';

import { useT } from '../../../i18n';
import type { AgentToolPart } from '../../agent/transcript-items';
import { ToolRow } from './tool-row';

export interface WorkLogProps {
  parts: readonly AgentToolPart[];
  /** Wall-clock time spent in the grouped calls, if the runtime measured it. */
  durationMs?: number | undefined;
  /** Overrides one row, e.g. to keep a specialized card inside the log. */
  renderRow?: ((part: AgentToolPart) => ReactNode) | undefined;
}

/**
 * A run of consecutive tool calls as one compact log ("运行 N 个工具 · X 秒").
 * Each row is the AI Elements Tool trace (through ToolRow), so input/output
 * stay behind a disclosure and are only mounted when opened.
 */
export function WorkLog({ parts, durationMs, renderRow }: WorkLogProps) {
  const t = useT();
  if (parts.length === 0) {
    return null;
  }

  const seconds = durationMs === undefined ? 0 : Math.round(durationMs / 1_000);

  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-muted-foreground">
        {t('research.cards.worklog.summary', { count: parts.length, seconds })}
      </p>
      <ul className="flex flex-col gap-1">
        {parts.map((part) => (
          <li key={part.toolCallId}>
            {renderRow === undefined ? <ToolRow part={part} /> : renderRow(part)}
          </li>
        ))}
      </ul>
    </div>
  );
}

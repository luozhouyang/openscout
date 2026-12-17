import { apiClient } from '../../../lib/api-client';
import type { Evidence } from '@openscout/contracts';
import { useState } from 'react';

import { useT } from '../../../i18n';

export interface EvidenceChipProps {
  evidenceId: string;
  /** Optional citation number; falls back to a compact marker. */
  index?: number | undefined;
  /** Already loaded evidence; omitted chips fetch lazily when opened. */
  evidence?: Evidence | undefined;
}

/**
 * Inline citation for one evidence id. The chip stays tiny in the transcript
 * and opens a popover with the source and observation time; evidence details
 * are fetched only when the popover is first opened.
 */
export function EvidenceChip({ evidenceId, index, evidence }: EvidenceChipProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<Evidence | null>(evidence ?? null);
  const [failed, setFailed] = useState(false);

  const resolved = evidence ?? loaded;

  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    if (!next || resolved !== null) {
      return;
    }

    setFailed(false);
    void apiClient.evidence
      .get({ evidenceId })
      .then((result) => {
        setLoaded(result);
      })
      .catch(() => {
        setFailed(true);
      });
  };

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        aria-expanded={open}
        aria-label={t('research.cards.evidence.aria', { id: evidenceId })}
        onClick={toggle}
        className="inline-flex items-center rounded-full border border-border bg-muted/50 px-1.5 py-0.5 align-baseline font-mono text-[0.7rem] text-foreground transition-colors hover:bg-muted focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        [{index ?? '·'}]
      </button>

      {open ? (
        <span
          role="dialog"
          aria-label={t('research.cards.evidence.aria', { id: evidenceId })}
          className="absolute bottom-full left-0 z-20 mb-1 flex w-64 flex-col gap-1 rounded-lg bg-popover p-3 text-xs text-popover-foreground shadow-md ring-1 ring-foreground/10"
        >
          {resolved === null ? (
            <span className="text-muted-foreground">
              {failed
                ? t('research.cards.evidence.unavailable')
                : t('research.cards.evidence.loading')}
            </span>
          ) : (
            <>
              <span className="flex flex-col gap-0.5">
                <span className="text-muted-foreground">{t('research.cards.evidence.source')}</span>
                <span className="break-all">{resolved.sourceType}</span>
                {resolved.sourceUrl === undefined ? null : (
                  <a
                    href={resolved.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="break-all text-primary underline underline-offset-4"
                  >
                    {resolved.sourceUrl}
                  </a>
                )}
              </span>
              <span className="flex flex-col gap-0.5">
                <span className="text-muted-foreground">
                  {t('research.cards.evidence.observedAt')}
                </span>
                <span className="font-mono">{resolved.observedAt ?? resolved.collectedAt}</span>
              </span>
            </>
          )}
        </span>
      ) : null}
    </span>
  );
}

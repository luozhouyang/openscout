import { apiClient } from '../../../lib/api-client';
import type { ResearchPublishResult } from '@openscout/contracts';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { DownloadIcon, FileTextIcon } from 'lucide-react';
import { useState } from 'react';

import { useT } from '../../../i18n';

export interface ReportCardProps {
  result: ResearchPublishResult;
  /** Route hook for opening the Reports page; the default links to #/reports. */
  onOpenReports?: (() => void) | undefined;
}

/**
 * The publish result inline: conclusive or inconclusive, confidence, remaining
 * unknowns, and a download that re-exports the persisted report as Markdown.
 */
export function ReportCard({ result, onOpenReports }: ReportCardProps) {
  const t = useT();
  const [exporting, setExporting] = useState(false);
  const [exported, setExported] = useState(false);
  const [failed, setFailed] = useState(false);

  const download = async (): Promise<void> => {
    setExporting(true);
    setFailed(false);
    try {
      await apiClient.reports.export({ reportId: result.reportId, format: 'markdown' });
      setExported(true);
    } catch {
      setFailed(true);
    } finally {
      setExporting(false);
    }
  };

  const published = result.status === 'published';

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileTextIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          {t('research.cards.report.title')}
        </CardTitle>
        <CardAction>
          <Badge variant={published ? 'secondary' : 'outline'}>
            {published
              ? t('research.cards.report.published')
              : t('research.cards.report.inconclusive')}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <p className="text-sm">
          {t('research.cards.report.confidence', {
            percent: Math.round(result.confidence * 100),
          })}
        </p>
        {result.unknowns.length === 0 ? null : (
          <div className="flex flex-col gap-1">
            <h4 className="text-xs font-medium text-muted-foreground">
              {t('research.cards.report.unknowns')}
            </h4>
            <ul className="flex flex-wrap gap-1.5">
              {result.unknowns.map((unknown) => (
                <li key={unknown}>
                  <Badge variant="outline">{unknown}</Badge>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={exporting}
            onClick={() => {
              void download();
            }}
          >
            <DownloadIcon aria-hidden="true" />
            {exporting
              ? t('research.cards.report.downloading')
              : t('research.cards.report.download')}
          </Button>
          <a
            href="#/reports"
            className="text-sm text-primary underline underline-offset-4 hover:text-primary/80"
            {...(onOpenReports === undefined ? {} : { onClick: onOpenReports })}
          >
            {t('research.cards.report.open')}
          </a>
        </div>
        {exported ? (
          <p role="status" className="text-xs text-muted-foreground">
            {t('research.cards.report.downloaded')}
          </p>
        ) : null}
        {failed ? (
          <p role="alert" className="text-xs text-destructive">
            {t('research.cards.report.downloadFailed')}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

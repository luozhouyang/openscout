import { TrendsService } from '../../lib/bindings';
import type { TrendImportRequest, TrendImportResult, TrendSourceType } from '@openscout/contracts';
import { Alert, AlertDescription } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import { useState, type ChangeEvent } from 'react';

import { useT } from '../../i18n';

import { convertGoogleTrendsCsv, convertKeywordPlannerCsv } from './trend-export-presets';

type ImportPreset = 'manual' | 'google-trends' | 'keyword-planner';

function todayDateOnly(): string {
  return new Date().toISOString().slice(0, 10);
}

export function TrendImportPanel({ onImported }: { onImported?: (() => void) | undefined }) {
  const t = useT();
  const [preset, setPreset] = useState<ImportPreset>('manual');
  const [sourceId, setSourceId] = useState('manual');
  const [sourceType, setSourceType] = useState<TrendSourceType>('user_provided');
  const [keyword, setKeyword] = useState('');
  const [marketId, setMarketId] = useState('');
  const [observedAt, setObservedAt] = useState(todayDateOnly);
  const [fileName, setFileName] = useState<string | undefined>();
  const [content, setContent] = useState('');
  const [format, setFormat] = useState<'json' | 'csv'>('json');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<TrendImportResult | undefined>();
  const [error, setError] = useState<string | undefined>();

  const buildPresetRequest = (rawContent: string): TrendImportRequest => {
    if (preset === 'google-trends') {
      return convertGoogleTrendsCsv({ keyword, marketId, content: rawContent });
    }
    return convertKeywordPlannerCsv({ sourceId, content: rawContent, observedAt });
  };

  const changePreset = (next: ImportPreset): void => {
    setPreset(next);
    setResult(undefined);
    setError(undefined);
    if (next === 'keyword-planner' && sourceId === 'manual') {
      setSourceId('keyword-planner-export');
    } else if (next === 'manual' && sourceId === 'keyword-planner-export') {
      setSourceId('manual');
    }
  };

  const onFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (file === undefined) return;
    setResult(undefined);
    setError(undefined);
    try {
      const text = await file.text();
      setFileName(file.name);
      setContent(text);
      setFormat(preset === 'manual' && !file.name.toLowerCase().endsWith('.csv') ? 'json' : 'csv');
      if (preset !== 'manual') buildPresetRequest(text);
    } catch (caught) {
      setFileName(undefined);
      setContent('');
      setError(caught instanceof Error ? caught.message : t('market.trend.import.failed'));
    }
  };

  const submit = async (): Promise<void> => {
    setSubmitting(true);
    setResult(undefined);
    setError(undefined);
    try {
      const request: TrendImportRequest =
        preset === 'manual'
          ? {
              format,
              content,
              source: { id: sourceId.trim(), type: sourceType },
            }
          : buildPresetRequest(content);
      const response = (await TrendsService.Import(
        request as unknown as Parameters<typeof TrendsService.Import>[0],
      )) as unknown as TrendImportResult;
      setResult(response);
      if (response.status !== 'failed') onImported?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('market.trend.import.failed'));
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit =
    content.length > 0 &&
    (preset !== 'google-trends' || keyword.trim() !== '') &&
    (preset !== 'keyword-planner' || sourceId.trim() !== '');

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t('market.trend.import.title')}</CardTitle>
        <CardDescription>{t('market.trend.import.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="trend-import-preset">{t('market.trend.import.preset')}</Label>
          <select
            id="trend-import-preset"
            className="h-9 rounded-md border bg-background px-3 text-sm"
            value={preset}
            onChange={(event) => changePreset(event.target.value as ImportPreset)}
          >
            <option value="manual">{t('market.trend.import.preset.manual')}</option>
            <option value="google-trends">{t('market.trend.import.preset.googleTrends')}</option>
            <option value="keyword-planner">
              {t('market.trend.import.preset.keywordPlanner')}
            </option>
          </select>
        </div>
        {preset === 'manual' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="trend-source-id">{t('market.trend.import.sourceId')}</Label>
              <Input
                id="trend-source-id"
                value={sourceId}
                onChange={(event) => setSourceId(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="trend-source-type">{t('market.trend.import.sourceType')}</Label>
              <select
                id="trend-source-type"
                className="h-9 rounded-md border bg-background px-3 text-sm"
                value={sourceType}
                onChange={(event) => setSourceType(event.target.value as TrendSourceType)}
              >
                <option value="user_provided">{t('market.trend.import.userProvided')}</option>
                <option value="third_party">{t('market.trend.import.thirdParty')}</option>
              </select>
            </div>
          </div>
        ) : null}
        {preset === 'google-trends' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="trend-import-keyword">{t('market.trend.import.keyword')}</Label>
              <Input
                id="trend-import-keyword"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="trend-import-market">{t('market.trend.import.market')}</Label>
              <Input
                id="trend-import-market"
                value={marketId}
                onChange={(event) => setMarketId(event.target.value)}
              />
            </div>
          </div>
        ) : null}
        {preset === 'keyword-planner' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="trend-planner-source-id">{t('market.trend.import.sourceId')}</Label>
              <Input
                id="trend-planner-source-id"
                value={sourceId}
                onChange={(event) => setSourceId(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="trend-planner-observed-at">
                {t('market.trend.import.observedAt')}
              </Label>
              <Input
                id="trend-planner-observed-at"
                type="date"
                value={observedAt}
                onChange={(event) => setObservedAt(event.target.value)}
              />
            </div>
          </div>
        ) : null}
        <Input
          type="file"
          accept=".json,.csv,application/json,text/csv"
          onChange={(event) => void onFile(event)}
        />
        {fileName === undefined ? null : (
          <p className="text-xs text-muted-foreground">{fileName}</p>
        )}
        <Button
          type="button"
          size="sm"
          disabled={submitting || !canSubmit}
          onClick={() => void submit()}
        >
          {submitting ? t('market.trend.import.importing') : t('market.trend.import.action')}
        </Button>
        {error === undefined ? null : (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {result === undefined ? null : (
          <div className="flex flex-col gap-1.5">
            <p className="text-xs text-muted-foreground" role="status">
              {t('market.trend.import.result', {
                status: result.status,
                inserted: result.keywordObservations.inserted + result.trendObservations.inserted,
                unchanged:
                  result.keywordObservations.unchanged + result.trendObservations.unchanged,
                errors: result.errors.length,
              })}
            </p>
            {result.warnings.length === 0 ? null : (
              <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-muted-foreground">
                {result.warnings.map((warning, index) => (
                  <li key={`${index}:${warning}`}>{warning}</li>
                ))}
              </ul>
            )}
            {result.errors.length === 0 ? null : (
              <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-destructive">
                {result.errors.map((entry, index) => (
                  <li key={`${index}:${entry.message}`}>{entry.message}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

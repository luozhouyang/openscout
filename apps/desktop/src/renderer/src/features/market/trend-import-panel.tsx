import type { TrendImportResult, TrendSourceType } from '@product-scout/contracts';
import { Alert, AlertDescription } from '@product-scout/ui/components/alert';
import { Button } from '@product-scout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { Input } from '@product-scout/ui/components/input';
import { Label } from '@product-scout/ui/components/label';
import { useState, type ChangeEvent } from 'react';

import { useT } from '../../i18n';
import { invokeIpc } from '../../lib/ipc';

export function TrendImportPanel({ onImported }: { onImported?: (() => void) | undefined }) {
  const t = useT();
  const [sourceId, setSourceId] = useState('manual');
  const [sourceType, setSourceType] = useState<TrendSourceType>('user_provided');
  const [fileName, setFileName] = useState<string | undefined>();
  const [content, setContent] = useState('');
  const [format, setFormat] = useState<'json' | 'csv'>('json');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<TrendImportResult | undefined>();
  const [error, setError] = useState<string | undefined>();

  const onFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (file === undefined) return;
    setResult(undefined);
    setError(undefined);
    try {
      const text = await file.text();
      setFileName(file.name);
      setContent(text);
      setFormat(file.name.toLowerCase().endsWith('.csv') ? 'csv' : 'json');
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
      const response = await invokeIpc('trends.import', {
        format,
        content,
        source: { id: sourceId.trim(), type: sourceType },
      });
      setResult(response);
      if (response.status !== 'failed') onImported?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('market.trend.import.failed'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t('market.trend.import.title')}</CardTitle>
        <CardDescription>{t('market.trend.import.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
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
          disabled={submitting || content.length === 0}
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

import { ProductsService } from '../../lib/bindings';
import type { ProductKeywordLink, ProductUpdateKeywordsInput } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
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
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';

import { SelectField } from '../../components/select-field';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';

import { DEFAULT_MARKET_ID, MARKET_OPTIONS, type MarketCode } from '../market/market-charts';
import { MISSING_VALUE, confidenceLabel } from './format';

export interface KeywordLinksCardProps {
  productId: string;
  keywords: readonly ProductKeywordLink[];
  /** Archived products are read-only; the service rejects every update. */
  readOnly?: boolean;
  /** Called after an edit so the page refetches the product detail. */
  onChanged?: (() => void) | undefined;
}

/**
 * Editable keyword links card: shows the linked keywords (term, origin,
 * status and confidence), confirms proposed links, removes links, adds a term
 * with a market and offers engine suggestions. Every mutation goes through
 * `products.updateKeywords`; the list itself is refetched by the page via
 * `onChanged` and the suggestions are refetched here after a successful write.
 */
export function KeywordLinksCard({
  productId,
  keywords,
  readOnly = false,
  onChanged,
}: KeywordLinksCardProps) {
  const t = useT();
  const [term, setTerm] = useState('');
  const [marketId, setMarketId] = useState<MarketCode>(DEFAULT_MARKET_ID);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const suggestionsQuery = useBindingQuery(['products', 'suggestKeywords', { productId }], () =>
    ProductsService.SuggestKeywords({ productId }),
  );

  const run = async (input: Omit<ProductUpdateKeywordsInput, 'productId'>): Promise<void> => {
    setPending(true);
    setError(undefined);
    try {
      await ProductsService.UpdateProductKeywords({ productId, ...input } as Parameters<
        typeof ProductsService.UpdateProductKeywords
      >[0]);
      onChanged?.();
      void suggestionsQuery.refetch();
    } catch (cause) {
      setError(
        redactFailureReason(cause instanceof Error ? cause.message : undefined) ??
          t('products.detail.overview.keywords.error'),
      );
    } finally {
      setPending(false);
    }
  };

  const addTerm = (): void => {
    const trimmed = term.trim();
    if (trimmed === '') {
      return;
    }
    setTerm('');
    void run({ add: [{ term: trimmed, marketId }] });
  };

  const addSuggestion = (keywordId: string): void => {
    void run({ add: [{ keywordId }] });
  };

  const confirm = (keywordId: string): void => {
    void run({ confirm: [keywordId] });
  };

  const remove = (keywordId: string): void => {
    void run({ remove: [keywordId] });
  };

  const suggestions = suggestionsQuery.data ?? undefined;

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t('products.detail.overview.keywords.title')}</CardTitle>
        <CardDescription>
          {keywords.length === 0
            ? t('products.detail.overview.keywords.empty')
            : t('products.detail.overview.keywords.count', { count: keywords.length })}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {keywords.length === 0 ? (
          <p className="text-sm text-muted-foreground">{MISSING_VALUE}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {keywords.map((keyword) => (
              <li key={keyword.keywordId} className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-foreground">{keyword.term}</span>
                <Badge variant="outline">{keyword.origin}</Badge>
                <Badge variant={keyword.status === 'confirmed' ? 'default' : 'secondary'}>
                  {keyword.status}
                </Badge>
                <span className="text-xs text-muted-foreground">
                  {t('products.detail.overview.confidence')}: {confidenceLabel(keyword.confidence)}
                </span>
                {keyword.status === 'proposed' ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={readOnly || pending}
                    aria-label={t('products.detail.overview.keywords.confirmAria', {
                      term: keyword.term,
                    })}
                    onClick={() => confirm(keyword.keywordId)}
                  >
                    {t('products.detail.overview.keywords.confirm')}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={readOnly || pending}
                  aria-label={t('products.detail.overview.keywords.removeAria', {
                    term: keyword.term,
                  })}
                  onClick={() => remove(keyword.keywordId)}
                >
                  {t('products.detail.overview.keywords.remove')}
                </Button>
              </li>
            ))}
          </ul>
        )}

        {readOnly ? null : (
          <div className="flex flex-col gap-2 border-t border-border pt-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Label htmlFor="keyword-term-input">
                  {t('products.detail.overview.keywords.term')}
                </Label>
                <Input
                  id="keyword-term-input"
                  value={term}
                  onChange={(event) => setTerm(event.target.value)}
                />
              </div>
              <SelectField
                id="keyword-market-select"
                label={t('products.detail.overview.keywords.market')}
                className="w-28"
                value={marketId}
                disabled={pending}
                options={MARKET_OPTIONS.map((option) => ({
                  value: option.id,
                  label: option.id,
                }))}
                onValueChange={(value) => {
                  setMarketId(value as MarketCode);
                }}
              />
              <Button
                type="button"
                disabled={pending || term.trim() === ''}
                aria-label={t('products.detail.overview.keywords.addAria')}
                onClick={addTerm}
              >
                {t('products.detail.overview.keywords.add')}
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <p className="text-xs font-medium text-muted-foreground">
            {t('products.detail.overview.keywords.suggestions')}
          </p>
          {suggestionsQuery.error !== null && suggestionsQuery.error !== undefined ? (
            <p role="alert" className="text-xs text-destructive">
              {t('products.detail.overview.keywords.suggestionsError')}
            </p>
          ) : suggestions === undefined ? null : suggestions.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t('products.detail.overview.keywords.noSuggestions')}
            </p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {suggestions.map((suggestion) => (
                <li key={suggestion.id} className="flex items-center justify-between gap-2">
                  <span className="text-sm text-foreground">
                    {suggestion.label}
                    {suggestion.confidence === undefined ||
                    suggestion.confidence === null ? null : (
                      <span className="ml-2 text-xs text-muted-foreground">
                        {confidenceLabel(suggestion.confidence)}
                      </span>
                    )}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={readOnly || pending}
                    aria-label={t('products.detail.overview.keywords.addSuggestionAria', {
                      label: suggestion.label,
                    })}
                    onClick={() => addSuggestion(suggestion.id)}
                  >
                    {t('products.detail.overview.keywords.add')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {error === undefined ? null : (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('products.detail.overview.keywords.error')}</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}

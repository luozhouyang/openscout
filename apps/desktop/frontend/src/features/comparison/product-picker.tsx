import type { ProductDecision, ProductSummary } from '@openscout/contracts';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Checkbox } from '@openscout/ui/components/checkbox';
import { Input } from '@openscout/ui/components/input';
import { useMemo, useState } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { LoadingState } from '../../components/loading-state';
import { useT } from '../../i18n';

const DECISION_VARIANTS: Record<
  ProductDecision,
  'default' | 'secondary' | 'destructive' | 'outline' | 'ghost'
> = {
  undecided: 'ghost',
  watch: 'outline',
  pursue: 'default',
  reject: 'destructive',
};

export interface ProductPickerProps {
  products: readonly ProductSummary[];
  selectedIds: readonly string[];
  loading: boolean;
  error?: string | undefined;
  onToggle: (id: string) => void;
  onCompare: () => void;
  onClear: () => void;
}

/** Multi-select product library picker for the 3–5 comparison candidates. */
export function ProductPicker({
  products,
  selectedIds,
  loading,
  error,
  onToggle,
  onCompare,
  onClear,
}: ProductPickerProps) {
  const t = useT();
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (normalizedQuery === '') {
      return products;
    }
    return products.filter((product) =>
      product.canonicalName.toLowerCase().includes(normalizedQuery),
    );
  }, [normalizedQuery, products]);
  const count = selectedIds.length;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('comparison.selection.title')}</CardTitle>
        <CardDescription>{t('comparison.selection.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-xs text-muted-foreground">{t('comparison.hint.selectRange')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label={t('comparison.selection.search')}
            placeholder={t('comparison.selection.searchPlaceholder')}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            className="max-w-xs"
          />
          <Badge variant="outline">{t('comparison.selection.selected', { count })}</Badge>
        </div>

        {loading ? (
          <LoadingState label={t('comparison.selection.loading')} rows={2} />
        ) : error !== undefined ? (
          <Alert variant="destructive">
            <AlertTitle>{t('comparison.selection.error')}</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : products.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('comparison.selection.empty')}</p>
        ) : filtered.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('comparison.selection.filteredEmpty')}</p>
        ) : (
          <ul
            aria-label={t('comparison.selection.listAria')}
            className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border"
          >
            {filtered.map((product) => {
              const checked = selectedIds.includes(product.id);
              const disabled = !checked && count >= 5;
              return (
                <li key={product.id} className="flex items-center gap-3 px-3 py-2">
                  <Checkbox
                    aria-label={t('comparison.selection.selectAria', {
                      name: product.canonicalName,
                    })}
                    checked={checked}
                    disabled={disabled}
                    onCheckedChange={() => {
                      onToggle(product.id);
                    }}
                  />
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium">{product.canonicalName}</span>
                    <Badge variant={DECISION_VARIANTS[product.decision]}>
                      {t(`products.decision.${product.decision}`)}
                    </Badge>
                    {product.platforms.length === 0 ? null : (
                      <span className="text-xs text-muted-foreground">
                        {product.platforms.join(', ')}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {count > 0 && count < 3 ? (
          <p className="text-xs text-muted-foreground">
            {t('comparison.selection.tooFew', { count: 3 - count })}
          </p>
        ) : null}
        {count >= 5 ? (
          <p className="text-xs text-muted-foreground">{t('comparison.selection.maxReached')}</p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" disabled={count < 3 || count > 5} onClick={onCompare}>
            {t('comparison.selection.compare')}
          </Button>
          <Button type="button" variant="outline" disabled={count === 0} onClick={onClear}>
            {t('comparison.selection.clear')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

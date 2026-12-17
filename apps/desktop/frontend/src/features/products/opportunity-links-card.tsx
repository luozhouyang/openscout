import { OpportunitiesService, ProductsService } from '../../lib/bindings';
import type { ProductOpportunityLink } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button, buttonVariants } from '@openscout/ui/components/button';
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

import { redactFailureReason } from '../../components/task-diagnostics';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';

const ORIGIN_KEY: Record<string, string> = {
  inherited: 'products.drawer.opportunity.origin.inherited',
  derived: 'products.drawer.opportunity.origin.derived',
  manual: 'products.drawer.opportunity.origin.manual',
  promoted: 'products.drawer.opportunity.origin.promoted',
};

const STATUS_KEY: Record<string, string> = {
  candidate: 'products.drawer.opportunity.status.candidate',
  validated: 'products.drawer.opportunity.status.validated',
  promoted: 'products.drawer.opportunity.status.promoted',
  archived: 'products.drawer.opportunity.status.archived',
  rejected: 'products.drawer.opportunity.status.rejected',
};

export interface OpportunityLinksCardProps {
  productId: string;
  opportunities: readonly ProductOpportunityLink[];
  /** Archived products are read-only; the service rejects every update. */
  readOnly?: boolean | undefined;
  /** Called after an edit so the page refetches the product detail. */
  onChanged?: (() => void) | undefined;
}

/**
 * Editable opportunity links card.
 *
 * Linked opportunities come from persisted product-detail rows only; a missing
 * score stays "Unrated (insufficient data)" and is never invented. Linking and
 * removing go through `products.updateOpportunities`; the refreshed links are
 * fetched by the page via `onChanged` instead of being cached locally.
 */
export function OpportunityLinksCard({
  productId,
  opportunities,
  readOnly = false,
  onChanged,
}: OpportunityLinksCardProps) {
  const t = useT();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const pickerInput = { limit: 100 };
  const pickerQuery = useBindingQuery(
    ['opportunities', 'list', pickerInput],
    () => OpportunitiesService.ListOpportunities(pickerInput),
    { enabled: !readOnly && pickerOpen },
  );

  const run = async (
    input: { add?: string[]; remove?: string[] },
    onSuccess: () => void,
  ): Promise<void> => {
    setSaving(true);
    setError(undefined);
    try {
      await ProductsService.UpdateProductOpportunities({ productId, ...input });
      onSuccess();
      onChanged?.();
    } catch (cause) {
      setError(
        redactFailureReason(cause instanceof Error ? cause.message : undefined) ??
          t('products.detail.overview.opportunities.updateError'),
      );
    } finally {
      setSaving(false);
    }
  };

  const linkOpportunity = (opportunityId: string): void => {
    void run({ add: [opportunityId] }, () => {
      setPickerOpen(false);
      setSearch('');
    });
  };

  const removeOpportunity = (opportunityId: string): void => {
    void run({ remove: [opportunityId] }, () => undefined);
  };

  const linkedIds = new Set(opportunities.map((opportunity) => opportunity.opportunityId));
  const loaded = Array.isArray(pickerQuery.data) ? pickerQuery.data : [];
  const normalizedSearch = search.trim().toLowerCase();
  const candidates = loaded
    .filter((opportunity) => !linkedIds.has(opportunity.id))
    .filter(
      (opportunity) =>
        normalizedSearch === '' || opportunity.name.toLowerCase().includes(normalizedSearch),
    );
  const loadError =
    pickerQuery.error !== null && pickerQuery.error !== undefined
      ? (redactFailureReason(pickerQuery.error.message) ??
        t('products.detail.overview.opportunities.loadError'))
      : undefined;

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t('products.detail.overview.opportunities.title')}</CardTitle>
        <CardDescription>
          {opportunities.length === 0
            ? t('products.detail.overview.opportunities.unlinked')
            : t('products.detail.overview.opportunities.count', {
                count: opportunities.length,
              })}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {opportunities.length === 0 ? (
          <a
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
            href="#/discovery/opportunities"
          >
            {t('products.detail.overview.opportunities.viewDetails')}
          </a>
        ) : (
          <ul className="flex flex-col gap-2">
            {opportunities.map((opportunity) => {
              const statusKey = STATUS_KEY[opportunity.status];
              return (
                <li
                  key={opportunity.opportunityId}
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <a
                      className="text-sm underline underline-offset-3"
                      href="#/discovery/opportunities"
                    >
                      {opportunity.name}
                    </a>
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge variant="outline">
                        {t(ORIGIN_KEY[opportunity.origin] ?? opportunity.origin)}
                      </Badge>
                      <Badge variant="secondary">
                        {statusKey === undefined ? opportunity.status : t(statusKey)}
                      </Badge>
                      <span className="text-xs text-muted-foreground">
                        {opportunity.score === undefined
                          ? t('products.detail.overview.opportunities.unrated')
                          : opportunity.score}
                      </span>
                    </div>
                  </div>
                  {readOnly ? null : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={saving}
                      onClick={() => {
                        removeOpportunity(opportunity.opportunityId);
                      }}
                    >
                      {t('products.detail.overview.opportunities.remove')}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {readOnly ? null : (
          <div className="flex flex-col gap-3 border-t border-border pt-3">
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-expanded={pickerOpen}
                disabled={saving}
                onClick={() => {
                  setPickerOpen((open) => !open);
                  setError(undefined);
                }}
              >
                {t('products.detail.overview.opportunities.link')}
              </Button>
            </div>

            {pickerOpen ? (
              <div className="flex flex-col gap-2 rounded-md border border-border p-3">
                <p className="text-xs font-medium text-muted-foreground">
                  {t('products.detail.overview.opportunities.pickerTitle')}
                </p>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="opportunity-picker-search">
                    {t('products.detail.overview.opportunities.pickerSearch')}
                  </Label>
                  <Input
                    id="opportunity-picker-search"
                    value={search}
                    onChange={(event) => {
                      setSearch(event.target.value);
                    }}
                  />
                </div>

                {pickerQuery.isLoading ? (
                  <p className="text-sm text-muted-foreground">{t('products.drawer.loading')}</p>
                ) : loadError !== undefined ? (
                  <Alert variant="destructive">
                    <CircleAlert />
                    <AlertTitle>{t('products.detail.overview.opportunities.loadError')}</AlertTitle>
                    <AlertDescription>{loadError}</AlertDescription>
                  </Alert>
                ) : candidates.length === 0 ? (
                  <>
                    {loaded.length >= 100 ? (
                      <p className="text-xs text-muted-foreground">
                        {t('products.detail.overview.opportunities.pickerTruncatedHint')}
                      </p>
                    ) : null}
                    <p className="text-sm text-muted-foreground">
                      {t('products.detail.overview.opportunities.pickerEmpty')}
                    </p>
                  </>
                ) : (
                  <>
                    {loaded.length >= 100 ? (
                      <p className="text-xs text-muted-foreground">
                        {t('products.detail.overview.opportunities.pickerTruncatedHint')}
                      </p>
                    ) : null}
                    <ul className="flex flex-col gap-1.5">
                      {candidates.map((opportunity) => {
                        const statusKey = STATUS_KEY[opportunity.status];
                        return (
                          <li key={opportunity.id}>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-auto w-full justify-between gap-2 py-2"
                              disabled={saving}
                              onClick={() => {
                                linkOpportunity(opportunity.id);
                              }}
                            >
                              <span className="truncate">{opportunity.name}</span>
                              <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                                <span>
                                  {statusKey === undefined ? opportunity.status : t(statusKey)}
                                </span>
                                <span>
                                  {opportunity.score === undefined
                                    ? t('products.detail.overview.opportunities.unrated')
                                    : opportunity.score}
                                </span>
                              </span>
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>
            ) : null}

            {error === undefined ? null : (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertTitle>{t('products.detail.overview.opportunities.updateError')}</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

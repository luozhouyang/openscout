import type { Platform, ProductMatch, ProductSummary } from '@product-scout/contracts';
import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import { Card, CardContent, CardHeader, CardTitle } from '@product-scout/ui/components/card';
import { useState } from 'react';

import { formatPercent, formatPriceRanges } from './format';

/** One unresolved product pair, as returned by `products.listMatches`. */
export interface MergeReviewGroup {
  left: ProductSummary;
  right: ProductSummary;
  matches: ProductMatch[];
  highestConfidence: number;
}

export interface MergeResolveInput {
  matchId: string;
  action: 'merge' | 'reject';
  targetProductId?: string;
}

/** Copy used by the review cards; the page passes translations in. */
export interface MergeReviewLabels {
  mergeIntoLeft: string;
  mergeIntoRight: string;
  ignore: string;
  empty: string;
  platforms: string;
  listings: string;
  price: string;
  confidence: string;
  mixedCurrencies: string;
  notAvailable: string;
}

/**
 * English defaults keep the component usable on its own (and in focused
 * tests); the products page always passes the active locale's labels.
 */
const DEFAULT_LABELS: MergeReviewLabels = {
  mergeIntoLeft: 'Merge into left',
  mergeIntoRight: 'Merge into right',
  ignore: 'Ignore',
  empty: 'No pending merges',
  platforms: 'Platforms',
  listings: 'Listings',
  price: 'Price',
  confidence: 'Confidence',
  mixedCurrencies: 'Mixed currencies',
  notAvailable: '—',
};

export interface MergeReviewProps {
  groups: readonly MergeReviewGroup[];
  onResolve: (input: MergeResolveInput) => Promise<unknown>;
  /**
   * Batch merges assembled from a manual selection have no persisted match
   * pair; they merge through `products.merge` instead of `products.resolveMatch`.
   */
  onManualMerge?: (target: ProductSummary) => Promise<unknown>;
  labels?: Partial<MergeReviewLabels>;
  platforms?: readonly Platform[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message !== ''
    ? error.message
    : 'The merge request failed.';
}

function ProductFacts({
  summary,
  labels,
  platforms,
}: {
  summary: ProductSummary;
  labels: MergeReviewLabels;
  platforms: readonly Platform[];
}) {
  const platformLabel = (id: string): string =>
    platforms.find((platform) => platform.id === id)?.displayName ?? id;

  return (
    <dl className="flex flex-col gap-1 text-sm">
      <div className="flex flex-wrap gap-1">
        <dt className="sr-only">{labels.platforms}</dt>
        <dd className="flex flex-wrap gap-1">
          {summary.platforms.length === 0 ? (
            <span className="text-muted-foreground">{labels.notAvailable}</span>
          ) : (
            summary.platforms.map((platform) => (
              <Badge key={platform} variant="outline">
                {platformLabel(platform)}
              </Badge>
            ))
          )}
        </dd>
      </div>
      <div className="flex gap-2">
        <dt className="text-muted-foreground">{labels.listings}</dt>
        <dd className="tabular-nums">{summary.listingCount}</dd>
      </div>
      <div className="flex gap-2">
        <dt className="text-muted-foreground">{labels.price}</dt>
        <dd className="tabular-nums">
          {formatPriceRanges(summary.priceRanges, {
            mixed: labels.mixedCurrencies,
            missing: labels.notAvailable,
          })}
        </dd>
      </div>
    </dl>
  );
}

/**
 * Merge review queue: shows each unresolved product pair side by side and
 * resolves it with `products.resolveMatch` (or `products.merge` for a manual
 * batch selection).
 */
export function MergeReview({
  groups,
  onResolve,
  onManualMerge,
  labels,
  platforms = [],
}: MergeReviewProps) {
  const text: MergeReviewLabels = { ...DEFAULT_LABELS, ...labels };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (task: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  if (groups.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground">
        {text.empty}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {error === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {groups.map((group) => {
        const match = group.matches[0];
        const key = `${group.left.id}:${group.right.id}`;
        const mergeInto = (target: ProductSummary): Promise<unknown> => {
          if (match === undefined) {
            return onManualMerge === undefined ? Promise.resolve(undefined) : onManualMerge(target);
          }
          return onResolve({ matchId: match.id, action: 'merge', targetProductId: target.id });
        };
        return (
          <Card key={key}>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2">
                <span>{group.left.canonicalName}</span>
                <span aria-hidden="true" className="text-muted-foreground">
                  ↔
                </span>
                <span>{group.right.canonicalName}</span>
                <Badge variant="outline">
                  {text.confidence} {formatPercent(group.highestConfidence)}
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="grid gap-4 md:grid-cols-2">
                <ProductFacts summary={group.left} labels={text} platforms={platforms} />
                <ProductFacts summary={group.right} labels={text} platforms={platforms} />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    void run(() => mergeInto(group.left));
                  }}
                >
                  {text.mergeIntoLeft}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    void run(() => mergeInto(group.right));
                  }}
                >
                  {text.mergeIntoRight}
                </Button>
                {match === undefined ? null : (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      void run(() => onResolve({ matchId: match.id, action: 'reject' }));
                    }}
                  >
                    {text.ignore}
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

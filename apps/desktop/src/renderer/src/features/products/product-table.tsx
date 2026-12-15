import type { Platform, ProductDecision, ProductSummary } from '@product-scout/contracts';
import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import { Checkbox } from '@product-scout/ui/components/checkbox';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@product-scout/ui/components/table';

import { ImageOff, Star, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { useT } from '../../i18n';
import { MISSING_VALUE, formatDate, formatMargin, formatPriceRanges } from './format';
import { sellerDisplayName } from './seller-display';
import type { EntityDrawerTarget } from './entity-drawer';

type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline' | 'ghost';

const DECISION_VARIANTS: Record<ProductDecision, BadgeVariant> = {
  undecided: 'ghost',
  watch: 'outline',
  pursue: 'default',
  reject: 'destructive',
};

/**
 * One 40px product thumbnail. A missing or broken remote image falls back to
 * a neutral placeholder instead of the browser's broken-image glyph.
 */
function ProductThumbnail({ url }: { url: string | undefined }) {
  const [failed, setFailed] = useState(false);

  if (url === undefined || failed) {
    return (
      <span
        className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground"
        aria-hidden="true"
      >
        <ImageOff className="size-4" />
      </span>
    );
  }

  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className="size-10 shrink-0 rounded-md border border-border object-cover"
      onError={() => {
        setFailed(true);
      }}
    />
  );
}

interface ProductTableProps {
  rows: readonly ProductSummary[];
  platforms: readonly Platform[];
  selectedIds: ReadonlySet<string>;
  onToggleRow: (id: string) => void;
  onToggleAll: (selected: boolean) => void;
  onOpenDrawer: (target: EntityDrawerTarget) => void;
  /** Requests permanent deletion for one product row. */
  onDeleteRow: (row: ProductSummary) => void;
  /** Applies a keyword filter when a row keyword chip is clicked. */
  onKeywordSelect?: ((keywordId: string) => void) | undefined;
}

/**
 * Product list table. Every optional metric that the read model left absent
 * renders an honest missing label (never zero); opportunity score and margin
 * explain their missing state in a title and still open their drawers.
 */
export function ProductTable({
  rows,
  platforms,
  selectedIds,
  onToggleRow,
  onToggleAll,
  onOpenDrawer,
  onDeleteRow,
  onKeywordSelect,
}: ProductTableProps) {
  const t = useT();
  const allSelected = rows.length > 0 && rows.every((row) => selectedIds.has(row.id));
  const someSelected = rows.some((row) => selectedIds.has(row.id));

  const platformLabel = (id: string): string =>
    platforms.find((platform) => platform.id === id)?.displayName ?? id;

  return (
    <div className="shrink-0 overflow-hidden rounded-lg border border-border">
      <Table aria-label={t('products.table.label')}>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8">
              <Checkbox
                aria-label={t('products.selection.selectAll')}
                checked={allSelected}
                indeterminate={!allSelected && someSelected}
                onCheckedChange={(checked) => {
                  onToggleAll(checked);
                }}
              />
            </TableHead>
            <TableHead>{t('products.columns.product')}</TableHead>
            <TableHead>{t('products.columns.sellers')}</TableHead>
            <TableHead>{t('products.columns.platforms')}</TableHead>
            <TableHead className="text-right">{t('products.columns.price')}</TableHead>
            <TableHead className="text-right">{t('products.columns.reviews')}</TableHead>
            <TableHead className="text-right">{t('products.columns.opportunity')}</TableHead>
            <TableHead className="text-right">{t('products.columns.margin')}</TableHead>
            <TableHead>{t('products.columns.lastSeen')}</TableHead>
            <TableHead className="w-10 text-right">
              <span className="sr-only">{t('products.columns.actions')}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const selected = selectedIds.has(row.id);
            return (
              <TableRow key={row.id} data-state={selected ? 'selected' : undefined}>
                <TableCell>
                  <Checkbox
                    aria-label={t('products.selection.selectRow', { name: row.canonicalName })}
                    checked={selected}
                    onCheckedChange={() => {
                      onToggleRow(row.id);
                    }}
                  />
                </TableCell>
                <TableCell className="max-w-80">
                  <div className="flex items-start gap-3">
                    <ProductThumbnail url={row.thumbnailUrl} />
                    <div className="min-w-0 flex-1">
                      <a
                        href={`#/products/${row.id}`}
                        title={row.canonicalName}
                        className="block max-w-[22rem] truncate font-medium underline-offset-3 hover:underline"
                      >
                        {row.canonicalName}
                      </a>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <Badge variant={DECISION_VARIANTS[row.decision]}>
                          {t(`products.decision.${row.decision}`)}
                        </Badge>
                        {row.status === 'provisional' ? (
                          <Badge variant="outline">{t('products.views.provisional')}</Badge>
                        ) : null}
                      </div>
                      {row.keywords === undefined || row.keywords.length === 0 ? null : (
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          {row.keywords.slice(0, 2).map((keyword) => (
                            <Button
                              key={keyword.keywordId}
                              type="button"
                              variant="outline"
                              size="xs"
                              className={`h-5 rounded-full px-2 font-normal text-muted-foreground ${
                                keyword.status === 'confirmed' ? '' : 'border-dashed'
                              }`}
                              title={t(
                                keyword.status === 'confirmed'
                                  ? 'products.keywords.confirmed'
                                  : 'products.keywords.proposed',
                              )}
                              aria-label={t('products.keywords.filterAria', {
                                term: keyword.term,
                              })}
                              onClick={() => {
                                onKeywordSelect?.(keyword.keywordId);
                              }}
                            >
                              {keyword.term}
                            </Button>
                          ))}
                          {row.keywords.length > 2 ? (
                            <span className="text-[11px] text-muted-foreground">
                              +{row.keywords.length - 2}
                            </span>
                          ) : null}
                        </div>
                      )}
                    </div>
                  </div>
                </TableCell>
                <TableCell className="max-w-40">
                  {row.sellers === undefined || row.sellers.length === 0 ? (
                    MISSING_VALUE
                  ) : (
                    <div className="flex flex-col gap-1">
                      {row.sellers.slice(0, 2).map((seller) => {
                        const name = sellerDisplayName(seller, t('products.seller.unknown'));
                        return (
                          <Button
                            key={seller.id}
                            type="button"
                            variant="link"
                            size="sm"
                            className="h-auto max-w-full justify-start p-0 text-left font-normal"
                            title={name}
                            aria-label={t('products.drawer.seller.openAria', { name })}
                            onClick={() => {
                              onOpenDrawer({
                                kind: 'seller',
                                sellerId: seller.id,
                                displayName: name,
                              });
                            }}
                          >
                            <span className="truncate">{name}</span>
                          </Button>
                        );
                      })}
                      {row.sellers.length > 2 ? (
                        <Button
                          type="button"
                          variant="link"
                          size="xs"
                          className="h-auto justify-start p-0 text-xs text-muted-foreground"
                          aria-label={t('products.sellers.moreAria', {
                            count: row.sellers.length,
                          })}
                          onClick={() => {
                            onOpenDrawer({ kind: 'sellers', product: row });
                          }}
                        >
                          +{row.sellers.length - 2}
                        </Button>
                      ) : null}
                    </div>
                  )}
                </TableCell>
                <TableCell>
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto w-full justify-start p-0 whitespace-normal"
                    aria-label={t('products.drawer.listings.openAria', { name: row.canonicalName })}
                    onClick={() => {
                      onOpenDrawer({
                        kind: 'listings',
                        productId: row.id,
                        productName: row.canonicalName,
                      });
                    }}
                  >
                    {row.platforms.length === 0 ? (
                      MISSING_VALUE
                    ) : (
                      <span className="flex flex-wrap gap-1">
                        {row.platforms.map((platform) => (
                          <Badge key={platform} variant="outline">
                            {platformLabel(platform)}
                          </Badge>
                        ))}
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground">
                      {t('products.platform.listingCount', { count: row.listingCount })}
                    </span>
                  </Button>
                </TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto w-full justify-end p-0 tabular-nums"
                    aria-label={t('products.drawer.price.openAria', { name: row.canonicalName })}
                    onClick={() => {
                      onOpenDrawer({ kind: 'price', product: row });
                    }}
                  >
                    {formatPriceRanges(row.priceRanges, {
                      mixed: t('products.price.mixed'),
                      missing: MISSING_VALUE,
                    })}
                  </Button>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto w-full justify-end p-0 tabular-nums"
                    aria-label={`${row.averageRating === undefined ? (row.reviewCount ?? MISSING_VALUE) : `${row.averageRating.toFixed(1)} ★`} · ${t('products.drawer.reviews.openAria', { name: row.canonicalName })}`}
                    title={
                      row.reviewCount === undefined || row.reviewCoverage >= 1
                        ? undefined
                        : t('products.reviews.coverage', {
                            percent: Math.round(row.reviewCoverage * 100),
                          })
                    }
                    onClick={() => {
                      onOpenDrawer({
                        kind: 'reviews',
                        productId: row.id,
                        productName: row.canonicalName,
                      });
                    }}
                  >
                    {row.averageRating === undefined ? (
                      (row.reviewCount ?? MISSING_VALUE)
                    ) : (
                      <span className="flex items-center gap-1">
                        <Star className="size-3 fill-current" aria-hidden="true" />
                        {row.averageRating.toFixed(1)}
                        {row.reviewCount === undefined ? null : (
                          <span className="text-xs text-muted-foreground">({row.reviewCount})</span>
                        )}
                      </span>
                    )}
                  </Button>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto w-full justify-end p-0 tabular-nums"
                    aria-label={t('products.drawer.opportunity.openAria', {
                      name: row.canonicalName,
                    })}
                    onClick={() => {
                      onOpenDrawer({
                        kind: 'opportunity',
                        productId: row.id,
                        productName: row.canonicalName,
                      });
                    }}
                  >
                    {row.opportunityScore === undefined ? (
                      <span
                        title={t('products.score.unratedTitle')}
                        className="text-muted-foreground"
                      >
                        {t('products.score.unrated')}
                      </span>
                    ) : (
                      row.opportunityScore
                    )}
                  </Button>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto w-full justify-end p-0 tabular-nums"
                    aria-label={t('products.drawer.profit.openAria', { name: row.canonicalName })}
                    onClick={() => {
                      onOpenDrawer({
                        kind: 'profit',
                        productId: row.id,
                        productName: row.canonicalName,
                      });
                    }}
                  >
                    {row.profitMargin === undefined ? (
                      <span
                        title={t('products.margin.unmeasuredTitle')}
                        className="text-muted-foreground"
                      >
                        {t('products.margin.unmeasured')}
                      </span>
                    ) : (
                      formatMargin(row.profitMargin)
                    )}
                  </Button>
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                  {formatDate(row.lastSeenAt)}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('products.actions.deleteRowAria', {
                      name: row.canonicalName,
                    })}
                    title={t('products.actions.delete')}
                    onClick={() => {
                      onDeleteRow(row);
                    }}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

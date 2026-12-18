import type { PlatformListing } from '@openscout/contracts';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@openscout/ui/components/sheet';
import { Browser } from '@wailsio/runtime';
import { ExternalLink, ImageOff } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { useT } from '../../i18n';
import { sellerDisplayName } from '../products/seller-display';
import { formatListingDate, formatListingPrice } from './format';
import { ListingReviewsSection } from './listing-reviews-section';

function formatAttributeValue(value: unknown, fallback: string): string {
  if (value === null || value === undefined) {
    return fallback;
  }
  if (typeof value === 'string') {
    return value.length === 0 ? fallback : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? fallback;
  } catch {
    return String(value);
  }
}

function ListingHeroImage({ url, alt }: { url: string | undefined; alt: string }) {
  const [failed, setFailed] = useState(false);

  if (url === undefined || failed) {
    return (
      <div
        className="flex h-44 w-full items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground"
        aria-hidden="true"
      >
        <ImageOff className="size-6" />
      </div>
    );
  }
  return (
    <img
      src={url}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className="h-44 w-full rounded-lg border border-border bg-muted object-contain"
      onError={() => {
        setFailed(true);
      }}
    />
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function ListingDetailBody({
  listing,
  platformName,
}: {
  listing: PlatformListing;
  platformName: string;
}) {
  const t = useT();
  const missing = t('listings.common.notAvailable');
  const description = listing.description?.trim();
  const category = listing.category?.trim();
  const sellerName =
    listing.seller === undefined
      ? undefined
      : sellerDisplayName(listing.seller, t('products.seller.unknown'));
  const attributes = Object.entries(listing.attributes ?? {});

  return (
    <>
      <SheetHeader className="gap-1 pr-10">
        <SheetTitle>{t('listings.drawer.title')}</SheetTitle>
        <SheetDescription>{t('listings.drawer.description')}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <div className="flex flex-col gap-4">
          <ListingHeroImage url={listing.imageUrls[0]} alt={listing.title} />
          <div className="flex flex-col gap-2">
            <p className="text-base leading-snug font-medium break-words">{listing.title}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">{platformName}</Badge>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="ml-auto"
                aria-label={`${t('listings.table.open')} ${listing.title}`}
                onClick={() => {
                  Browser.OpenURL(listing.url);
                }}
              >
                <ExternalLink data-icon="inline-end" aria-hidden="true" />
                {t('listings.drawer.openSource')}
              </Button>
            </div>
          </div>
          <dl className="grid grid-cols-[minmax(6.5rem,auto)_1fr] gap-x-4 gap-y-2.5 text-sm">
            <Field label={t('listings.drawer.field.externalId')}>
              <span className="font-mono text-xs break-all">{listing.externalId}</span>
            </Field>
            <Field label={t('listings.drawer.field.price')}>
              <span className="tabular-nums">{formatListingPrice(listing, missing)}</span>
            </Field>
            <Field label={t('listings.drawer.field.market')}>{listing.marketId ?? missing}</Field>
            <Field label={t('listings.drawer.field.seller')}>{sellerName ?? missing}</Field>
            <Field label={t('listings.drawer.field.category')}>
              {category === undefined || category.length === 0 ? missing : category}
            </Field>
            <Field label={t('listings.drawer.field.firstSeenAt')}>
              {formatListingDate(listing.firstSeenAt)}
            </Field>
            <Field label={t('listings.drawer.field.lastSeenAt')}>
              {formatListingDate(listing.lastSeenAt)}
            </Field>
            <Field label={t('listings.drawer.field.sourceUrl')}>
              <span className="text-xs break-all text-muted-foreground">{listing.url}</span>
            </Field>
          </dl>
          {description === undefined || description.length === 0 ? null : (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-xs font-medium text-muted-foreground">
                {t('listings.drawer.field.description')}
              </h3>
              <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
                {description}
              </p>
            </section>
          )}
          <section className="flex flex-col gap-1.5">
            <h3 className="text-xs font-medium text-muted-foreground">
              {t('listings.drawer.field.attributes')}
            </h3>
            {attributes.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('listings.drawer.noAttributes')}</p>
            ) : (
              <dl className="flex flex-col gap-1.5 rounded-lg border border-border p-3">
                {attributes.map(([key, value]) => (
                  <div key={key} className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-3 text-sm">
                    <dt className="font-mono text-xs break-all text-muted-foreground">{key}</dt>
                    <dd className="break-all whitespace-pre-wrap">
                      {formatAttributeValue(value, missing)}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
          <ListingReviewsSection listingId={listing.id} />
        </div>
      </div>
    </>
  );
}

export interface ListingDetailDrawerProps {
  listing: PlatformListing | null;
  platformName: string;
  onClose: () => void;
}

/** Right-hand drawer showing the persisted fields of one captured listing. */
export function ListingDetailDrawer({ listing, platformName, onClose }: ListingDetailDrawerProps) {
  return (
    <Sheet
      open={listing !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <SheetContent side="right" className="w-full sm:max-w-md lg:max-w-lg">
        {listing === null ? null : (
          <ListingDetailBody key={listing.id} listing={listing} platformName={platformName} />
        )}
      </SheetContent>
    </Sheet>
  );
}

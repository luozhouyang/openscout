import type { ProductSummary } from '@product-scout/contracts';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@product-scout/ui/components/sheet';

import { useT } from '../../i18n';
import { ReviewSummaryDrawer } from './drawers/review-summary-drawer';

export type EntityDrawerTarget =
  | { kind: 'reviews'; productId: string; productName: string }
  | { kind: 'opportunity'; productId: string; productName: string }
  | { kind: 'profit'; productId: string; productName: string }
  | { kind: 'price'; product: ProductSummary }
  | { kind: 'listings'; productId: string; productName: string }
  | { kind: 'sellers'; product: ProductSummary }
  | { kind: 'seller'; sellerId: string; displayName?: string };

export interface EntityDrawerProps {
  target: EntityDrawerTarget | null;
  onClose: () => void;
}

/** One right-hand sheet for every metric; content decides its own queries. */
export function EntityDrawer({ target, onClose }: EntityDrawerProps) {
  return (
    <Sheet
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <SheetContent side="right" className="w-full sm:max-w-md lg:max-w-lg">
        {target === null ? null : <EntityDrawerBody target={target} />}
      </SheetContent>
    </Sheet>
  );
}

/**
 * The body only exists while a target is open. Closing the sheet unmounts it,
 * so the seller-list → seller-detail state never leaks into the next open.
 */
function EntityDrawerBody({ target }: { target: EntityDrawerTarget }) {
  const t = useT();
  const name =
    target.kind === 'price' || target.kind === 'sellers'
      ? target.product.canonicalName
      : target.kind === 'seller'
        ? target.displayName
        : target.productName;
  return (
    <>
      <SheetHeader>
        <SheetTitle>{t('products.drawer.reviews.title')}</SheetTitle>
        <SheetDescription>{name}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {target.kind === 'reviews' ? (
          <ReviewSummaryDrawer productId={target.productId} />
        ) : null}
      </div>
    </>
  );
}

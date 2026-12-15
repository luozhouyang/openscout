import type { ProductSummary } from '@product-scout/contracts';
import { Button } from '@product-scout/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@product-scout/ui/components/dialog';

import { useT } from '../../i18n';

export interface DeleteProductsDialogProps {
  targets: readonly ProductSummary[];
  open: boolean;
  deleting: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

/**
 * Destructive confirmation for physical product deletion.
 *
 * The count and the one-product name are read from the current selection so
 * the user sees exactly what the irreversible action will remove.
 */
export function DeleteProductsDialog({
  targets,
  open,
  deleting,
  onOpenChange,
  onConfirm,
}: DeleteProductsDialogProps) {
  const t = useT();
  const count = targets.length;
  const description =
    count === 1 && targets[0] !== undefined
      ? t('products.actions.deleteConfirm.descriptionOne', { name: targets[0].canonicalName })
      : t('products.actions.deleteConfirm.descriptionMany', { count });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={!deleting}>
        <DialogHeader>
          <DialogTitle>{t('products.actions.deleteConfirm.title')}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={deleting}
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t('products.actions.deleteConfirm.cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={deleting || count === 0}
            onClick={onConfirm}
          >
            {deleting
              ? t('products.actions.deleting')
              : t('products.actions.deleteConfirm.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

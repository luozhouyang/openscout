import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';

import { redactFailureReason } from '../../components/task-diagnostics';
import { useT } from '../../i18n';
import { invokeIpc } from '../../lib/ipc';

export interface PromoteOpportunityButtonProps {
  /** Opportunity to promote; disabled while undefined. */
  opportunityId: string | undefined;
  /** Product already created from this opportunity, if known. */
  productId?: string | undefined;
  size?: 'sm' | 'default' | undefined;
  /** Called after a successful promotion with the new product id. */
  onPromoted?: ((productId: string) => void) | undefined;
}

function errorText(error: unknown, fallback: string): string {
  const message = error instanceof Error && error.message !== '' ? error.message : fallback;
  return redactFailureReason(message) ?? fallback;
}

/**
 * Promote an opportunity into a tracked product (§15.4–15.5).
 *
 * Promotion goes through `products.promoteOpportunity`; the promoted product's
 * id is the only navigation target. Once a product is linked, the button is
 * replaced by a link so the same opportunity cannot be promoted twice from
 * this session.
 */
export function PromoteOpportunityButton({
  opportunityId,
  productId,
  size = 'sm',
  onPromoted,
}: PromoteOpportunityButtonProps) {
  const t = useT();
  const [promoting, setPromoting] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  if (productId !== undefined) {
    return (
      <span className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{t('discovery.promote.promoted')}</Badge>
        <a
          href={`#/products/${productId}`}
          className="text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          {t('discovery.promote.viewProduct')}
        </a>
      </span>
    );
  }

  const promote = async (): Promise<void> => {
    if (opportunityId === undefined || promoting) {
      return;
    }
    setPromoting(true);
    setError(undefined);
    try {
      const product = await invokeIpc('products.promoteOpportunity', { opportunityId });
      onPromoted?.(product.id);
      window.location.hash = `#/products/${product.id}`;
    } catch (promotionError) {
      setError(errorText(promotionError, t('discovery.promote.error')));
    } finally {
      setPromoting(false);
    }
  };

  return (
    <span className="flex flex-col items-start gap-1">
      <Button
        size={size}
        disabled={opportunityId === undefined || promoting}
        onClick={() => {
          void promote();
        }}
      >
        {promoting ? t('discovery.promote.promoting') : t('discovery.promote.button')}
      </Button>
      {error === undefined ? null : (
        <span role="alert" className="flex items-center gap-1 text-xs text-destructive">
          <CircleAlert aria-hidden="true" className="size-3" />
          {error}
        </span>
      )}
    </span>
  );
}

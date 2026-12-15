import type { TrackingNextAction, TrackingNextActionCode } from '@product-scout/contracts';

import { useT } from '../../i18n';

const ACTION_LABELS: Record<TrackingNextActionCode, string> = {
  add_keywords: 'tracking.nextAction.addKeywords',
  link_opportunity: 'tracking.nextAction.linkOpportunity',
  calculate_profit: 'tracking.nextAction.calculateProfit',
  confirm_competitors: 'tracking.nextAction.confirmCompetitors',
  refresh_listing: 'tracking.nextAction.refreshListing',
  open_entry_strategy: 'tracking.nextAction.openEntryStrategy',
  open_report: 'tracking.nextAction.openReport',
};

function actionHref(
  code: Exclude<TrackingNextActionCode, 'refresh_listing'>,
  productId: string,
): string {
  switch (code) {
    case 'add_keywords':
    case 'link_opportunity':
      return `#/products/${productId}`;
    case 'calculate_profit':
      return `#/products/${productId}?tab=profit`;
    case 'confirm_competitors':
      return `#/products/${productId}?tab=competition`;
    case 'open_entry_strategy':
      return `#/products/${productId}?tab=entry`;
    case 'open_report':
      return `#/products/${productId}?tab=reports`;
  }
}

export interface TrackingNextActionsProps {
  productId: string;
  actions: readonly TrackingNextAction[];
  onRefresh?: (() => void) | undefined;
  disabled?: boolean | undefined;
}

/** Concrete, evidence-backed next steps with links to existing pages only. */
export function TrackingNextActions({
  productId,
  actions,
  onRefresh,
  disabled,
}: TrackingNextActionsProps) {
  const t = useT();
  if (actions.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {actions.map((action) =>
        action.code === 'refresh_listing' ? (
          <button
            key={action.code}
            type="button"
            className="text-xs underline underline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={disabled === true}
            onClick={() => {
              if (disabled === true) return;
              onRefresh?.();
            }}
          >
            {t(ACTION_LABELS[action.code])}
          </button>
        ) : (
          <a
            key={action.code}
            className="text-xs underline underline-offset-2"
            href={actionHref(action.code, productId)}
          >
            {t(ACTION_LABELS[action.code])}
          </a>
        ),
      )}
    </div>
  );
}

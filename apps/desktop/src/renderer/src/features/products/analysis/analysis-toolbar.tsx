import { Button } from '@product-scout/ui/components/button';

import { useT } from '../../../i18n';
import { MarketSelector, type MarketCode } from '../../market/market-charts';
import { ANALYSIS_PERIOD_OPTIONS } from './analysis-ui';

export interface AnalysisToolbarProps {
  marketId: string;
  onMarketChange: (marketId: string) => void;
  days: number;
  onDaysChange: (days: number) => void;
  /** The period only narrows the demand query; other tabs ignore it. */
  showPeriod?: boolean | undefined;
}

/**
 * Market and period controls shared by the three analysis tabs.
 *
 * The period only narrows the demand query; competition and customer analysis
 * are not period-scoped, so the selector is hidden there.
 */
export function AnalysisToolbar({
  marketId,
  onMarketChange,
  days,
  onDaysChange,
  showPeriod = true,
}: AnalysisToolbarProps) {
  const t = useT();
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border px-4 py-3">
      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t('products.detail.analysis.market')}
        </span>
        <MarketSelector
          value={marketId as MarketCode}
          onChange={(market) => {
            onMarketChange(market);
          }}
        />
      </div>
      {showPeriod ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t('products.detail.analysis.period')}
          </span>
          <div
            role="group"
            aria-label={t('products.detail.analysis.period')}
            className="flex flex-wrap gap-2"
          >
            {ANALYSIS_PERIOD_OPTIONS.map((option) => (
              <Button
                key={option}
                type="button"
                size="sm"
                variant={option === days ? 'secondary' : 'outline'}
                aria-pressed={option === days}
                onClick={() => {
                  onDaysChange(option);
                }}
              >
                {t('products.detail.analysis.period.days', { days: option })}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

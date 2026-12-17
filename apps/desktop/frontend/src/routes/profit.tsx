import { PageHeader } from '../components/page-header';
import { PageShell } from '../components/page-shell';
import { ProfitCalculator } from '../features/profit/profit-calculator';
import { useT } from '../i18n';

/**
 * Profit calculator route (§15.1).
 *
 * The page is a thin shell: all pricing, cost, fee-rule, simulation and
 * scenario-save behaviour lives in `ProfitCalculator` and every figure comes
 * from the profit IPC channels.
 */
export function ProfitCalculatorPage() {
  const t = useT();
  return (
    <PageShell>
      <PageHeader title={t('profit.page.title')} description={t('profit.page.description')} />
      <ProfitCalculator />
    </PageShell>
  );
}

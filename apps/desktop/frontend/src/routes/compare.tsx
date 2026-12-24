import { PageHeader } from '../components/page-header';
import { PageShell } from '../components/page-shell';
import { ComparisonWorkspace } from '../features/comparison/comparison-workspace';
import { useT } from '../i18n';

/** `/compare`: deterministic Phase 1 product comparison (no AI summary yet). */
export function ComparePage() {
  const t = useT();
  return (
    <PageShell>
      <PageHeader
        title={t('comparison.page.title')}
        description={t('comparison.page.description')}
      />
      <ComparisonWorkspace />
    </PageShell>
  );
}

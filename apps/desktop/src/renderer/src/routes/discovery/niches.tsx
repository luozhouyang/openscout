import { EmptyState } from '../../components/empty-state';
import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { useT } from '../../i18n';

/** Emerging-niches body shared by the discovery tab and the legacy route. */
export function NichesTab() {
  const t = useT();
  return (
    <EmptyState
      title={t('common.pageShell.placeholder.title')}
      description={t('common.pageShell.placeholder.description')}
    />
  );
}

/** Legacy standalone route kept for direct imports; discovery tabs embed the body. */
export function EmergingNichesPage() {
  const t = useT();
  return (
    <PageShell>
      <PageHeader
        title={t('discovery.niches.title')}
        description={t('discovery.niches.description')}
      />
      <NichesTab />
    </PageShell>
  );
}

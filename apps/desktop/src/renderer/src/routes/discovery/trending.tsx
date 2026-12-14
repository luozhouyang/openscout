import { EmptyState } from '../../components/empty-state';
import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { useT } from '../../i18n';

/** Trending body shared by the discovery tab and the legacy standalone route. */
export function TrendingTab() {
  const t = useT();
  return (
    <EmptyState
      title={t('common.pageShell.placeholder.title')}
      description={t('common.pageShell.placeholder.description')}
    />
  );
}

/** Legacy standalone route kept for direct imports; discovery tabs embed the body. */
export function TrendingProductsPage() {
  const t = useT();
  return (
    <PageShell>
      <PageHeader
        title={t('discovery.trending.title')}
        description={t('discovery.trending.description')}
      />
      <TrendingTab />
    </PageShell>
  );
}

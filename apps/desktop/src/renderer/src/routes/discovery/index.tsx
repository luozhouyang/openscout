/**
 * Temporary stub for the discovery routes (Task 9).
 * A later task replaces this file with the real discovery pages.
 */
import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { EmptyState } from '../../components/empty-state';
import { useT } from '../../i18n';

export function DiscoveryPage() {
  const t = useT();
  return (
    <PageShell>
      <PageHeader title={t('common.nav.discovery')} />
      <EmptyState
        title={t('common.pageShell.placeholder.title')}
        description={t('common.pageShell.placeholder.description')}
      />
    </PageShell>
  );
}

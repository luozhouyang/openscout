import { buttonVariants } from '@product-scout/ui/components/button';

import { EmptyState } from '../components/empty-state';
import { PageHeader } from '../components/page-header';
import { PageShell } from '../components/page-shell';
import { useT } from '../i18n';

export function NotFoundPage() {
  const t = useT();
  return (
    <PageShell>
      <PageHeader
        title={t('common.notFound.title')}
        description={t('common.notFound.description')}
      />
      <EmptyState
        title={t('common.notFound.emptyTitle')}
        description={t('common.notFound.emptyDescription')}
        action={
          <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href="#/dashboard">
            {t('common.notFound.goToDashboard')}
          </a>
        }
      />
    </PageShell>
  );
}

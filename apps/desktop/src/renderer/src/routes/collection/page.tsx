import { useState } from 'react';

import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { CollectionComposer } from '../../features/collection/composer';
import { ExtensionBanner } from '../../features/collection/extension-banner';
import { CollectionTaskTable } from '../../features/collection/task-table';
import { useT } from '../../i18n';

/** How long the freshly started row stays highlighted. */
const HIGHLIGHT_MS = 2000;

/**
 * Collection workspace: one composer and one task table for both marketplace
 * and social collection. The page owns only the refresh token and the
 * highlight of the row a start just created.
 */
export function CollectionPage() {
  const t = useT();
  const [refreshToken, setRefreshToken] = useState(0);
  const [highlightKey, setHighlightKey] = useState<string | undefined>(undefined);

  return (
    <PageShell>
      <PageHeader title={t('collection.title')} description={t('collection.description')} />
      <ExtensionBanner />
      <CollectionComposer
        onStarted={(rowKey) => {
          setRefreshToken((current) => current + 1);
          setHighlightKey(rowKey);
          window.setTimeout(() => setHighlightKey(undefined), HIGHLIGHT_MS);
        }}
      />
      <CollectionTaskTable refreshToken={refreshToken} highlightKey={highlightKey} />
    </PageShell>
  );
}

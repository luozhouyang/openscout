import { Tabs, TabsContent, TabsList, TabsTrigger } from '@product-scout/ui/components/tabs';
import { useState } from 'react';

import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { CollectForm } from '../../features/collection/collect-form';
import { ExtensionStatusCard } from '../../features/collection/extension-card';
import { CollectionTaskList } from '../../features/collection/task-list';
import { SocialCaptureForm } from '../../features/social/capture-form';
import { SocialRunList } from '../../features/social/run-list';
import { useT } from '../../i18n';

type CollectionTab = 'ecommerce' | 'social';

/**
 * Collection workspace: marketplace tasks (executed by the browser extension)
 * beside social capture. Both tabs start real tasks through their existing
 * IPC channels; the page only owns refresh tokens.
 */
export function CollectionPage() {
  const t = useT();
  const [tab, setTab] = useState<CollectionTab>('ecommerce');
  const [taskRefreshToken, setTaskRefreshToken] = useState(0);
  const [socialRefreshToken, setSocialRefreshToken] = useState(0);

  return (
    <PageShell>
      <PageHeader title={t('collection.title')} description={t('collection.description')} />

      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (value === 'ecommerce' || value === 'social') {
            setTab(value);
          }
        }}
        className="gap-4"
      >
        <TabsList variant="line" aria-label={t('collection.title')}>
          <TabsTrigger value="ecommerce">{t('collection.tabs.ecommerce')}</TabsTrigger>
          <TabsTrigger value="social">{t('collection.tabs.social')}</TabsTrigger>
        </TabsList>

        <TabsContent value="ecommerce" className="flex flex-col gap-6">
          <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
            <CollectForm
              onStarted={() => {
                setTaskRefreshToken((current) => current + 1);
              }}
            />
            <ExtensionStatusCard />
          </div>
          <CollectionTaskList refreshToken={taskRefreshToken} />
        </TabsContent>

        <TabsContent value="social" className="flex flex-col gap-6">
          <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
            <SocialCaptureForm
              onStarted={() => {
                setSocialRefreshToken((current) => current + 1);
              }}
            />
            <SocialRunList refreshToken={socialRefreshToken} />
          </div>
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}

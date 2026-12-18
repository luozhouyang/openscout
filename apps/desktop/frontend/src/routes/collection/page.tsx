import { Button } from '@openscout/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@openscout/ui/components/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@openscout/ui/components/tabs';
import { Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { CollectionComposer } from '../../features/collection/composer';
import { ExtensionBanner } from '../../features/collection/extension-banner';
import { CollectionTaskTable } from '../../features/collection/task-table';
import { useT } from '../../i18n';
import { ListingsPanel } from '../listings';

/** How long the freshly started row stays highlighted. */
const HIGHLIGHT_MS = 2000;

type CollectionTab = 'tasks' | 'results';

export interface CollectionPageProps {
  /** `/listings` opens the same workspace on the results tab. */
  initialTab?: CollectionTab;
}

/**
 * Collection workspace: tabbed tasks/results view plus a dialog-hosted
 * composer opened from the header action. The page owns only the refresh
 * token, highlight of the newly started row, and the composer dialog state.
 */
export function CollectionPage({ initialTab = 'tasks' }: CollectionPageProps) {
  const t = useT();
  const [tab, setTab] = useState<CollectionTab>(initialTab);
  const [composerOpen, setComposerOpen] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [highlightKey, setHighlightKey] = useState<string | undefined>(undefined);
  const highlightTimer = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      if (highlightTimer.current !== undefined) {
        window.clearTimeout(highlightTimer.current);
      }
    },
    [],
  );

  const revealRow = (rowKey: string): void => {
    setHighlightKey(rowKey);
    if (highlightTimer.current !== undefined) {
      window.clearTimeout(highlightTimer.current);
    }
    highlightTimer.current = window.setTimeout(() => {
      setHighlightKey(undefined);
    }, HIGHLIGHT_MS);
  };

  return (
    <PageShell>
      <PageHeader
        title={t('collection.title')}
        description={t('collection.description')}
        actions={
          <Button type="button" size="sm" onClick={() => setComposerOpen(true)}>
            <Plus aria-hidden="true" />
            {t('collection.form.open')}
          </Button>
        }
      />
      <ExtensionBanner />
      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (value === 'tasks' || value === 'results') {
            setTab(value);
          }
        }}
      >
        <TabsList>
          <TabsTrigger value="tasks">{t('collection.tabs.tasks')}</TabsTrigger>
          <TabsTrigger value="results">{t('collection.tabs.results')}</TabsTrigger>
        </TabsList>
        <TabsContent value="tasks" className="pt-3">
          <CollectionTaskTable refreshToken={refreshToken} highlightKey={highlightKey} />
        </TabsContent>
        <TabsContent value="results" className="pt-3">
          <ListingsPanel />
        </TabsContent>
      </Tabs>

      <Dialog open={composerOpen} onOpenChange={setComposerOpen}>
        <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
          <DialogHeader className="shrink-0 gap-2 border-b border-border px-6 py-4 pr-12">
            <DialogTitle>{t('collection.form.cardTitle')}</DialogTitle>
            <DialogDescription>{t('collection.form.description')}</DialogDescription>
          </DialogHeader>
          <CollectionComposer
            embedded
            onStarted={(rowKey) => {
              setRefreshToken((current) => current + 1);
              setTab('tasks');
              revealRow(rowKey);
              setComposerOpen(false);
            }}
            onViewTask={(rowKey) => {
              setTab('tasks');
              revealRow(rowKey);
              setComposerOpen(false);
              document
                .getElementById('collection-tasks')
                ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
          />
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}

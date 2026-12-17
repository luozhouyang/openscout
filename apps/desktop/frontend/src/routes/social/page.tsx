import { useState } from 'react';

import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { SocialCaptureForm } from '../../features/social/capture-form';
import { SocialPostFeed } from '../../features/social/post-feed';
import { SocialRunList } from '../../features/social/run-list';
import { useT } from '../../i18n';

/**
 * Social capture workspace.
 *
 * The page is a thin composition of the capture form, the live run list and
 * the captured-post feed. It owns only the refresh token that tells the run
 * list a start succeeded; all data comes from IPC.
 */
export function SocialCapturePage() {
  const t = useT();
  const [runRefreshToken, setRunRefreshToken] = useState(0);

  return (
    <PageShell>
      <PageHeader title={t('social.title')} description={t('social.description')} />

      <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
        <SocialCaptureForm
          onStarted={() => {
            setRunRefreshToken((current) => current + 1);
          }}
        />
        <SocialRunList refreshToken={runRefreshToken} />
      </div>

      <SocialPostFeed />
    </PageShell>
  );
}

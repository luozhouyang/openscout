import { useState } from 'react';

import { SocialCaptureForm } from '../../features/social/capture-form';
import { SocialPostFeed } from '../../features/social/post-feed';
import { SocialRunList } from '../../features/social/run-list';
import { useT } from '../../i18n';

/**
 * Social capture inside the discovery candidate pool.
 *
 * Composition mirrors the standalone social workspace without nesting another
 * scroll container: the capture form, the live run list and the captured-post
 * feed all keep their own IPC-backed state.
 */
export function SocialTab() {
  const t = useT();
  const [runRefreshToken, setRunRefreshToken] = useState(0);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold tracking-tight text-foreground">
          {t('social.title')}
        </h2>
        <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
          {t('social.description')}
        </p>
      </div>

      <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
        <SocialCaptureForm
          onStarted={() => {
            setRunRefreshToken((current) => current + 1);
          }}
        />
        <SocialRunList refreshToken={runRefreshToken} />
      </div>

      <SocialPostFeed />
    </div>
  );
}

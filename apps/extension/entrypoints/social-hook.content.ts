import { defineContentScript } from 'wxt/utils/define-content-script';

import { isAllowlistedSocialResponse, SOCIAL_CAPTURE_MATCHES } from '../social/allowlists';
import { installSocialHookControl, postSocialHookControl } from '../social/hook-control';
import { createSocialHook } from '../social/hook';
import { resumedFromPageCache, shouldDisposeOnPageHide } from '../social/page-lifecycle';

export default defineContentScript({
  matches: [...SOCIAL_CAPTURE_MATCHES],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    // WXT supplies no ContentScriptContext to MAIN-world scripts, and its
    // validity checks rely on extension APIs that MAIN cannot read. Invalidation
    // is therefore driven by the isolated world's `dispose` control message
    // (Task 5); lifecycle events here only cover document teardown and BFCache.
    const cleanup = installSocialHookControl({
      window,
      create: () =>
        createSocialHook({
          isAllowed: isAllowlistedSocialResponse,
          post: (message) => {
            window.postMessage(message, window.location.origin);
          },
        }),
    });

    const onPageHide = (event: PageTransitionEvent): void => {
      // A persisted `pagehide` is a BFCache freeze; the same realm resumes.
      if (!shouldDisposeOnPageHide(event)) {
        return;
      }
      try {
        window.removeEventListener('pagehide', onPageHide);
        window.removeEventListener('pageshow', onPageShow);
      } catch {
        // The window is already tearing down.
      }
      cleanup();
    };

    const onPageShow = (event: PageTransitionEvent): void => {
      if (!resumedFromPageCache(event)) {
        return;
      }
      // The isolated world may have missed state while frozen; a fresh ready
      // lets it re-sync an install without recreating the hook.
      postSocialHookControl(window, 'ready');
    };

    try {
      window.addEventListener('pagehide', onPageHide);
      window.addEventListener('pageshow', onPageShow);
    } catch {
      // A frozen window still benefits from the isolated-world dispose message.
    }
  },
});

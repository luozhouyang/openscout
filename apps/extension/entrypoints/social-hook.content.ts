import { defineContentScript } from 'wxt/utils/define-content-script';

import {
  isAllowlistedSocialResponse,
  SOCIAL_CAPTURE_MATCHES,
} from '../src/runtime/social/allowlists.ts';
import {
  installSocialHookControl,
  postSocialHookControl,
} from '../src/host/social/hook-control.ts';
import { createSocialHook, SOCIAL_HOOK_CHANNEL } from '../src/host/social/hook.ts';
import {
  resumedFromPageCache,
  shouldDisposeOnPageHide,
} from '../src/runtime/social/page-lifecycle.ts';
import {
  readEmbeddedSnapshot,
  SOCIAL_SNAPSHOT_REQUEST_ACTION,
  SOCIAL_SNAPSHOT_REQUEST_CHANNEL,
} from '../src/runtime/social/snapshot.ts';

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

    /**
     * Answers the isolated world's snapshot request with the platform's known
     * embedded detail JSON. Only the known global is read; the message is
     * posted back through the normal hook channel and still passes the bridge.
     */
    const onSnapshotRequest = (event: MessageEvent): void => {
      try {
        if (event.source !== window || event.origin !== window.location.origin) {
          return;
        }
        const payload = event.data;
        if (
          typeof payload !== 'object' ||
          payload === null ||
          (payload as Record<string, unknown>)['channel'] !== SOCIAL_SNAPSHOT_REQUEST_CHANNEL ||
          (payload as Record<string, unknown>)['action'] !== SOCIAL_SNAPSHOT_REQUEST_ACTION
        ) {
          return;
        }
        const snapshot = readEmbeddedSnapshot(window, new URL(window.location.href));
        if (snapshot === undefined) {
          return;
        }
        window.postMessage(
          {
            channel: SOCIAL_HOOK_CHANNEL,
            url: window.location.href,
            status: 200,
            contentType: 'application/json',
            body: snapshot.body,
            pageUrl: window.location.href,
            capturedAt: new Date().toISOString(),
            source: 'embedded',
          },
          window.location.origin,
        );
      } catch {
        // A page that has torn down its globals simply produces no snapshot.
      }
    };
    try {
      window.addEventListener('message', onSnapshotRequest);
    } catch {
      // A frozen window still benefits from network observation.
    }

    const onPageHide = (event: PageTransitionEvent): void => {
      // A persisted `pagehide` is a BFCache freeze; the same realm resumes.
      if (!shouldDisposeOnPageHide(event)) {
        return;
      }
      try {
        window.removeEventListener('pagehide', onPageHide);
        window.removeEventListener('pageshow', onPageShow);
        window.removeEventListener('message', onSnapshotRequest);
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

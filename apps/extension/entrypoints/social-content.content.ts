import { browser, type Browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';

import { SocialCaptureQueue } from '../messaging/social-capture';
import { socialAdapterRegistry } from '../social/adapters/registry';
import { SOCIAL_CAPTURE_MATCHES } from '../social/allowlists';
import {
  isSocialCaptureStop,
  parseHookMessage,
  parseSocialCaptureArm,
  SOCIAL_CAPTURE_READY_MESSAGE,
  type SocialCaptureArmState,
} from '../social/bridge';
import { createPageNormalizer } from '../social/normalizer';

/**
 * Isolated-world entrypoint for social capture (design §5.3).
 *
 * This file stays a thin adapter between three boundaries: `window.message`
 * observations from the MAIN-world hook, background runtime messages that arm
 * or stop capture, and the per-page normalizer/queue. The session controller
 * (Task B6) will replace the minimal armed state with its own state machine;
 * until then observations are normalized and queued as they arrive so a task
 * can arm after the page's first responses have already landed.
 */
export default defineContentScript({
  matches: [...SOCIAL_CAPTURE_MATCHES],
  runAt: 'document_start',
  main(ctx) {
    const pageUrl = new URL(window.location.href);
    const adapter = socialAdapterRegistry.forUrl(pageUrl);
    const queue = new SocialCaptureQueue();
    const normalizer = createPageNormalizer({
      registry: socialAdapterRegistry,
      queue,
      pageUrl,
    });

    // Minimal state until Task B6: which task/session/subject is armed.
    let armed: SocialCaptureArmState | undefined;

    function onWindowMessage(event: MessageEvent): void {
      const message = parseHookMessage(event, pageUrl);
      if (message === undefined) {
        return;
      }
      // The normalizer validates and dedupes, and never rejects.
      void normalizer.accept(message).catch(() => undefined);
    }

    function onRuntimeMessage(
      message: unknown,
      sender: Browser.runtime.MessageSender,
    ): { ok: boolean; armed: boolean; subject?: { type: string; id: string } } | undefined {
      if (sender.id !== browser.runtime.id) {
        return undefined;
      }

      const arm = parseSocialCaptureArm(message);
      if (arm !== undefined) {
        if (adapter === undefined) {
          return { ok: false, armed: false };
        }
        armed = arm;
        const active = armed;
        return {
          ok: true,
          armed: true,
          ...(active.subject === undefined ? {} : { subject: active.subject }),
        };
      }

      if (isSocialCaptureStop(message)) {
        armed = undefined;
        return { ok: true, armed: false };
      }

      return undefined;
    }

    window.addEventListener('message', onWindowMessage);
    browser.runtime.onMessage.addListener(onRuntimeMessage);

    // Ready ping: the background task runner waits for it before arming.
    try {
      void browser.runtime
        .sendMessage({
          type: SOCIAL_CAPTURE_READY_MESSAGE,
          pageUrl: pageUrl.href,
          ...(adapter === undefined
            ? {}
            : { platform: adapter.platform, adapterVersion: adapter.version }),
        })
        .catch(() => undefined);
    } catch {
      // No background listener is a normal transient state during startup.
    }

    ctx.onInvalidated(() => {
      window.removeEventListener('message', onWindowMessage);
      browser.runtime.onMessage.removeListener(onRuntimeMessage);
      armed = undefined;
    });
  },
});

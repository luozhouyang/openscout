import { defineContentScript } from 'wxt/utils/define-content-script';

import { isAllowlistedSocialResponse, SOCIAL_CAPTURE_MATCHES } from '../social/allowlists';
import { createSocialHook } from '../social/hook';

export default defineContentScript({
  matches: [...SOCIAL_CAPTURE_MATCHES],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    createSocialHook({
      isAllowed: isAllowlistedSocialResponse,
      post: (message) => {
        window.postMessage(message, window.location.origin);
      },
    });
  },
});

import type { PlatformOperation } from '@openscout/contracts';

import { SocialPageDriver } from '../social-task.ts';
import { REDDIT_MANIFEST } from './manifest.ts';
import { createRedditAdapter } from './page.ts';

/** Reddit compatibility driver; behavior lives in the shared social driver. */
export class RedditPageDriver extends SocialPageDriver {
  override readonly platform = REDDIT_MANIFEST.id;
  override readonly operations = [
    'social.normalizeResponse',
    'social.extractDomSnapshot',
  ] as const satisfies readonly PlatformOperation[];

  constructor() {
    super(REDDIT_MANIFEST, createRedditAdapter());
  }
}

export const redditPageDriver = new RedditPageDriver();

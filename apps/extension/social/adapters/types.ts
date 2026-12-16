import type {
  SocialCaptureComment,
  SocialCaptureRecord,
  SocialPlatform,
} from '@product-scout/contracts';

export {
  UNSUPPORTED_ADAPTER_VERSION,
  type SocialAdapterCapabilities,
  type SocialNormalizationResult,
  type SocialNormalizeInput,
  type SocialObservationSource,
  type SocialPageKind,
  type SocialPlatformAdapter,
} from '@product-scout/platform-contract';

import {
  UNSUPPORTED_ADAPTER_VERSION,
  type SocialAdapterCapabilities,
  type SocialPlatformAdapter,
} from '@product-scout/platform-contract';

const NO_CAPABILITIES: SocialAdapterCapabilities = Object.freeze({
  search: false,
  detail: false,
  comments: false,
});

export function createUnsupportedAdapter(
  platform: SocialPlatform,
  reason: string,
): SocialPlatformAdapter {
  const warning = 'Unsupported social platform "' + platform + '": ' + reason;
  return {
    platform,
    version: UNSUPPORTED_ADAPTER_VERSION,
    capabilities: { ...NO_CAPABILITIES },
    matchesPage: () => 'unknown',
    buildSearchUrl: () => undefined,
    matchesResponse: () => false,
    normalize: () => ({
      posts: [] as SocialCaptureRecord[],
      comments: [] as SocialCaptureComment[],
      warnings: [warning],
    }),
  };
}

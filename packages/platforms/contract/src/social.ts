import type {
  AuthState,
  SocialCaptureComment,
  SocialCaptureRecord,
  SocialPlatform,
} from '@product-scout/contracts';

export type SocialObservationSource = 'network' | 'embedded' | 'dom';

export type SocialPageKind = 'search' | 'detail' | 'unknown';

export interface SocialAdapterCapabilities {
  search: boolean;
  detail: boolean;
  comments: boolean;
}

export interface SocialNormalizeInput {
  url: URL;
  status?: number;
  body: unknown;
  pageUrl: URL;
  authState?: AuthState;
  capturedAt: string;
  source?: SocialObservationSource;
}

export interface SocialNormalizationResult {
  posts: SocialCaptureRecord[];
  comments: SocialCaptureComment[];
  warnings: string[];
}

export interface SocialPlatformAdapter {
  platform: SocialPlatform;
  version: string;
  capabilities: SocialAdapterCapabilities;
  matchesPage(url: URL): SocialPageKind;
  buildSearchUrl(query: string): string | undefined;
  matchesResponse(url: URL): boolean;
  normalize(input: SocialNormalizeInput): SocialNormalizationResult;
  extractDomSnapshot?(document: Document): unknown;
}

export const UNSUPPORTED_ADAPTER_VERSION = 'unsupported';

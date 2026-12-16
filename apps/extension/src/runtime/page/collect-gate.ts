import type { AuthState } from '@product-scout/contracts';
import type { PageContext, PlatformAdapter } from '@product-scout/contracts';

export interface PageDetection {
  adapter: PlatformAdapter;
  page: PageContext;
}

import type { PageBlock } from '@product-scout/contracts';

/**
 * Content-script gate that runs before extraction.
 *
 * A block page has no meaningful login state, so block classification must win
 * over the task's expected-auth check. Otherwise a captcha/403 page reached by
 * an authenticated task would report AUTH_STATE_MISMATCH and pacing would
 * never see CAPTCHA/FORBIDDEN.
 */
export type CollectGateResult =
  | { kind: 'blocked'; block: PageBlock }
  | { kind: 'auth_mismatch'; message: string }
  | { kind: 'proceed' };

export interface CollectGateInput {
  expectedAuthState?: AuthState | undefined;
  detection: PageDetection | undefined;
  document: Document;
}

export function evaluateCollectGate(input: CollectGateInput): CollectGateResult {
  const block =
    input.detection?.page.blocked ?? input.detection?.adapter.detectBlock?.(input.document);
  if (block !== undefined) {
    return { kind: 'blocked', block };
  }

  if (
    input.expectedAuthState !== undefined &&
    input.detection !== undefined &&
    input.detection.page.authState !== input.expectedAuthState
  ) {
    return {
      kind: 'auth_mismatch',
      message:
        'Expected ' +
        input.expectedAuthState +
        ' page but detected ' +
        (input.detection.page.authState ?? 'unknown'),
    };
  }

  return { kind: 'proceed' };
}

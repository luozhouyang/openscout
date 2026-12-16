import { canonicalizeUrl } from '@product-scout/shared';

import type { SearchPagination } from '@product-scout/contracts';

/** What the content script should do after one search extraction. */
export type SearchPaginationAction = 'done' | 'next' | 'scroll';

export interface SearchPaginationDecisionInput {
  pagination: SearchPagination;
  /** The adapter already knows there is no further data in this document. */
  done: boolean;
  /** The response reached the task's item budget. */
  maxItemsReached: boolean;
  /** The URL of the live document, used to reject self-referential links. */
  liveUrl: string;
}

/**
 * Chooses the next step for search pagination.
 *
 * The adapter's `done` always wins over a stray next link, and a next link
 * that canonicalizes back to the current document is treated as the end so a
 * bad selector cannot spin until `maxPages`.
 */
export function resolveSearchPaginationAction(
  input: SearchPaginationDecisionInput,
): SearchPaginationAction {
  if (input.done || input.maxItemsReached) {
    return 'done';
  }

  if (input.pagination.mode === 'next') {
    const nextUrl = input.pagination.nextUrl;
    if (nextUrl === undefined) {
      return 'done';
    }
    if (canonicalizeUrl(nextUrl) === canonicalizeUrl(input.liveUrl)) {
      return 'done';
    }
    return 'next';
  }

  return input.pagination.mode === 'scroll' ? 'scroll' : 'done';
}

import { isSameNavigationTarget } from '../src/url-identity';

/**
 * Tolerant document matcher for `pi.collect` provenance.
 *
 * Delegates to the same navigation-target comparison the background uses, so
 * redirected documents (locale prefixes, slugs, tracking params) are accepted
 * in exactly one place and a genuinely stale tab is still rejected.
 */
export function isSameDocumentTarget(requested: string, actual: string): boolean {
  return isSameNavigationTarget(requested, actual);
}

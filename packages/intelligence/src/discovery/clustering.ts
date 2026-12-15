/**
 * Deterministic listing clustering for the product discovery engine.
 *
 * Titles are normalized into tokens (lower case, punctuation stripped,
 * stopwords removed, simple singularization), compared with Jaccard
 * similarity, and grouped into connected components. The default similarity
 * threshold is 0.35. Isolated listings are still returned as singleton
 * clusters so callers can decide their own minimum niche size; the discovery
 * engine only turns clusters of at least two listings into niches.
 */

import { keywordTokens } from '../keywords/normalize.ts';

export { keywordTokens as normalizeTokens } from '../keywords/normalize.ts';

export interface ClusterableListing {
  id: string;
  title: string;
}

export interface ClusterListingsOptions {
  /** Minimum Jaccard similarity for two listings to share an edge. Defaults to 0.35. */
  threshold?: number;
  /** Minimum number of listings in a returned cluster. Defaults to 1. */
  minClusterSize?: number;
  /** Additional stopwords, merged with the built-in English list. */
  stopWords?: readonly string[];
}

export interface ListingCluster {
  /** Deterministic identifier derived from the cluster label. */
  id: string;
  /** Human-readable label built from the most representative tokens. */
  label: string;
  /** Listing ids in first-seen input order. */
  listingIds: string[];
  /** Unique normalized tokens across the cluster, sorted alphabetically. */
  keywords: string[];
}

const DEFAULT_SIMILARITY_THRESHOLD = 0.35;
const MAX_LABEL_TOKENS = 6;

/** Jaccard similarity between two token sets. */
export function jaccardSimilarity(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) {
    return 0;
  }

  const [smaller, larger] = left.size <= right.size ? [left, right] : [right, left];
  let intersection = 0;
  for (const token of smaller) {
    if (larger.has(token)) {
      intersection += 1;
    }
  }

  return intersection / (left.size + right.size - intersection);
}

/** Clamps a threshold to [0, 1]; non-finite values fall back to the default. */
function normalizeThreshold(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_SIMILARITY_THRESHOLD;
  }
  return Math.min(1, Math.max(0, value));
}

/** Clamps a minimum cluster size to an integer of at least 1. */
function normalizeMinClusterSize(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 1;
  }
  return Math.max(1, Math.floor(value));
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'cluster'
  );
}

function buildLabel(
  tokenSets: readonly ReadonlySet<string>[],
  listings: readonly ClusterableListing[],
  members: readonly number[],
): string {
  const frequency = new Map<string, number>();
  const firstSeen = new Map<string, number>();

  for (const index of members) {
    for (const token of tokenSets[index] ?? []) {
      frequency.set(token, (frequency.get(token) ?? 0) + 1);
      if (!firstSeen.has(token)) {
        firstSeen.set(token, firstSeen.size);
      }
    }
  }

  if (frequency.size === 0) {
    const firstMember = members[0];
    const title = firstMember === undefined ? '' : listings[firstMember]?.title.trim();
    return title && title.length > 0 ? title : 'cluster';
  }

  return [...frequency.entries()]
    .sort((a, b) => {
      const byFrequency = b[1] - a[1];
      if (byFrequency !== 0) {
        return byFrequency;
      }
      return (firstSeen.get(a[0]) ?? 0) - (firstSeen.get(b[0]) ?? 0);
    })
    .slice(0, MAX_LABEL_TOKENS)
    .map(([token]) => token)
    .join(' ');
}

/**
 * Clusters listings by title similarity using connected components.
 *
 * The result is deterministic: clusters follow the first-seen order of their
 * members and labels are derived from token frequency then first occurrence.
 */
export function clusterListings(
  listings: readonly ClusterableListing[],
  options: ClusterListingsOptions = {},
): ListingCluster[] {
  if (listings.length === 0) {
    return [];
  }

  const threshold = normalizeThreshold(options.threshold);
  const minClusterSize = normalizeMinClusterSize(options.minClusterSize);
  const tokenSets = listings.map(
    (listing) => new Set(keywordTokens(listing.title, options.stopWords)),
  );

  const visited = Array.from({ length: listings.length }, () => false);
  const components: number[][] = [];

  for (let start = 0; start < listings.length; start += 1) {
    if (visited[start]) {
      continue;
    }

    const component: number[] = [];
    const queue: number[] = [start];
    visited[start] = true;

    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) {
        break;
      }
      component.push(current);

      for (let candidate = 0; candidate < listings.length; candidate += 1) {
        if (visited[candidate] || candidate === current) {
          continue;
        }
        const similarity = jaccardSimilarity(
          tokenSets[current] ?? new Set<string>(),
          tokenSets[candidate] ?? new Set<string>(),
        );
        if (similarity >= threshold) {
          visited[candidate] = true;
          queue.push(candidate);
        }
      }
    }

    component.sort((a, b) => a - b);
    components.push(component);
  }

  const usedIds = new Map<string, number>();
  const clusters: ListingCluster[] = [];

  for (const members of components) {
    if (members.length < minClusterSize) {
      continue;
    }

    const label = buildLabel(tokenSets, listings, members);
    const keywords = [
      ...new Set(members.flatMap((index) => [...(tokenSets[index] ?? new Set<string>())])),
    ].sort();

    const baseId = `cluster:${slugify(label)}`;
    const occurrence = (usedIds.get(baseId) ?? 0) + 1;
    usedIds.set(baseId, occurrence);

    clusters.push({
      id: occurrence === 1 ? baseId : `${baseId}-${occurrence}`,
      label,
      listingIds: members.map((index) => listings[index]?.id ?? ''),
      keywords,
    });
  }

  return clusters;
}

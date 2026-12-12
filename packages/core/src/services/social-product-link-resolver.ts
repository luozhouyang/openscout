import { parseMarketplaceListing, type SocialCaptureRecord } from '@product-scout/contracts';
import type { SocialLinkMethod, SocialMentionType } from '@product-scout/database';

/** One post ↔ listing match produced by a pluggable resolver. */
export interface SocialProductLinkCandidate {
  listingId: string;
  /** How the listing was mentioned. Required so the writer never guesses. */
  mentionType: SocialMentionType;
  /** How the link was found (for v1 always an exact URL). */
  method: SocialLinkMethod;
  /**
   * Required on purpose: a resolver must state its confidence, and the writer
   * skips a candidate whose confidence is not a finite number instead of
   * inventing one.
   */
  confidence: number;
}

export interface SocialProductLinkInput {
  record: SocialCaptureRecord;
  /** Stored (or, when planning a batch, proposed) social post id. */
  postId: string;
}

export type SocialProductLinkResolver = (
  input: SocialProductLinkInput,
) => readonly SocialProductLinkCandidate[] | Promise<readonly SocialProductLinkCandidate[]>;

/** Read surface needed from `ListingRepository`. */
export interface SocialProductLinkListingPort {
  findByPlatformExternalId(platform: string, externalId: string): { id: string } | undefined;
}

export interface SocialProductLinkResolverOptions {
  listings: SocialProductLinkListingPort;
}

/**
 * Builds the v1 product-link stage: exact marketplace URL → stored listing.
 *
 * Only a URL that `parseMarketplaceListing` accepts (Etsy/Temu/Amazon listing URLs)
 * and whose `platform + externalId` resolves to a persisted listing produces a
 * candidate. Titles, brands and post text are never inspected, so a post cannot
 * silently acquire a low-confidence listing. Unknown URLs stay in
 * `social_posts.attributes.productLinks` and produce no link.
 *
 * URLs are deduplicated, and two URLs that canonicalize to the same listing
 * trigger a single lookup and yield one candidate. Candidates are returned in
 * first-seen URL order.
 */
export function createSocialProductLinkResolver(
  options: SocialProductLinkResolverOptions,
): SocialProductLinkResolver {
  return (input) => {
    const candidates: SocialProductLinkCandidate[] = [];
    const seenUrls = new Set<string>();
    const seenListings = new Set<string>();

    for (const url of input.record.productLinks ?? []) {
      if (seenUrls.has(url)) {
        continue;
      }
      seenUrls.add(url);

      const parsed = parseMarketplaceListing(url);
      if (parsed === undefined) {
        continue;
      }

      // Canonicalize before the lookup: two URLs for the same platform listing
      // must not hit the listing repository twice.
      const listingKey = `${parsed.platform}\u0000${parsed.externalId}`;
      if (seenListings.has(listingKey)) {
        continue;
      }
      seenListings.add(listingKey);

      const listing = options.listings.findByPlatformExternalId(parsed.platform, parsed.externalId);
      if (listing === undefined) {
        continue;
      }
      candidates.push({
        listingId: listing.id,
        mentionType: 'product_link',
        method: 'url',
        confidence: 1,
      });
    }

    return candidates;
  };
}

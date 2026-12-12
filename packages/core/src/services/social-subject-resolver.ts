import type { SocialSignalSubjectType } from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

/** A validated capture subject plus the display fields derived from local data. */
export interface ResolvedSocialSubject {
  type: SocialSignalSubjectType;
  id: string;
  /** Term of the persisted keyword row for `keyword` subjects. */
  keywordTerm?: string;
  /** Human-readable name carried by the subject row, when it has one. */
  label?: string;
}

/** Subject reference sent by the desktop or the extension. */
export interface SocialSubjectRef {
  type: SocialSignalSubjectType;
  id: string;
}

/** Fields the resolver reads from a persisted listing. */
export interface SocialSubjectListingRecord {
  id: string;
  title: string;
}

/** Fields the resolver reads from a persisted keyword. */
export interface SocialSubjectKeywordRecord {
  id: string;
  term: string;
}

/** Fields the resolver reads from a persisted niche. */
export interface SocialSubjectNicheRecord {
  id: string;
  name: string;
}

/** Fields the resolver reads from a persisted opportunity. */
export interface SocialSubjectOpportunityRecord {
  id: string;
  name: string;
}

/** Read surface needed from `ListingRepository`. */
export interface SocialSubjectListingPort {
  findById(id: string): SocialSubjectListingRecord | undefined;
  /** Canonical listings grouped under a product; empty means the product has none. */
  listByProduct(productId: string): readonly SocialSubjectListingRecord[];
}

/**
 * Read surface needed from `KeywordRepository`.
 *
 * `ensureKeyword` is part of the keyword dependency because callers register a
 * capture query as a keyword subject before resolving its id. `resolve` itself
 * never writes, so it only reads through `findById`.
 */
export interface SocialSubjectKeywordPort {
  findById(id: string): SocialSubjectKeywordRecord | undefined;
  ensureKeyword(term: string, marketId?: string): SocialSubjectKeywordRecord;
}

/** Read surface needed from `NicheRepository`. */
export interface SocialSubjectNichePort {
  findById(id: string): SocialSubjectNicheRecord | undefined;
}

/** Read surface needed from `OpportunityRepository`. */
export interface SocialSubjectOpportunityPort {
  findById(id: string): SocialSubjectOpportunityRecord | undefined;
}

/**
 * Narrow structural ports rather than `CoreContainer`, so a caller can pass
 * the repositories directly and a test can pass plain objects.
 */
export interface SocialSubjectResolverOptions {
  listings: SocialSubjectListingPort;
  keywords: SocialSubjectKeywordPort;
  niches: SocialSubjectNichePort;
  opportunities: SocialSubjectOpportunityPort;
}

function invalidInput(message: string, subject: SocialSubjectRef): AppError {
  return new AppError('INVALID_INPUT', message, {
    context: { type: subject.type, id: subject.id },
  });
}

/**
 * Resolves a social capture subject against persisted data.
 *
 * A capture must not start against an id that has no local row: signals are
 * computed for a subject cohort, so an unknown or ambiguous subject would
 * silently produce empty results. Product subjects require at least one
 * canonical listing because that is the only product cohort finalization can
 * derive. Category subjects stay rejected until a category repository exists.
 */
export class SocialSubjectResolver {
  private readonly listings: SocialSubjectListingPort;
  private readonly keywords: SocialSubjectKeywordPort;
  private readonly niches: SocialSubjectNichePort;
  private readonly opportunities: SocialSubjectOpportunityPort;

  constructor(options: SocialSubjectResolverOptions) {
    this.listings = options.listings;
    this.keywords = options.keywords;
    this.niches = options.niches;
    this.opportunities = options.opportunities;
  }

  /** Validates the subject and derives its display fields. Never writes. */
  resolve(input: SocialSubjectRef): ResolvedSocialSubject {
    const { type, id } = input;
    if (id.trim().length === 0) {
      throw invalidInput('Social subject id must not be empty', input);
    }

    switch (type) {
      case 'listing': {
        const listing = this.listings.findById(id);
        if (listing === undefined) {
          throw invalidInput(`Unknown listing subject: ${id}`, input);
        }
        return { type, id };
      }
      case 'product': {
        const canonicalListings = this.listings.listByProduct(id);
        if (canonicalListings.length === 0) {
          throw invalidInput(`Product subject ${id} has no canonical product listings`, input);
        }
        return { type, id };
      }
      case 'keyword': {
        const keyword = this.keywords.findById(id);
        if (keyword === undefined) {
          throw invalidInput(`Unknown keyword subject: ${id}`, input);
        }
        return { type, id, keywordTerm: keyword.term };
      }
      case 'niche': {
        const niche = this.niches.findById(id);
        if (niche === undefined) {
          throw invalidInput(`Unknown niche subject: ${id}`, input);
        }
        return { type, id, label: niche.name };
      }
      case 'opportunity': {
        const opportunity = this.opportunities.findById(id);
        if (opportunity === undefined) {
          throw invalidInput(`Unknown opportunity subject: ${id}`, input);
        }
        return { type, id };
      }
      case 'category':
        throw invalidInput(
          'Category subjects are not supported yet: no category repository exists',
          input,
        );
      default:
        throw invalidInput(`Unsupported social subject type: ${String(type)}`, input);
    }
  }
}

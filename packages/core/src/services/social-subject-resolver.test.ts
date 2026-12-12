import type { SocialSignalSubjectType } from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';
import { describe, expect, it, vi } from 'vitest';

import {
  SocialSubjectResolver,
  type SocialSubjectKeywordPort,
  type SocialSubjectListingPort,
  type SocialSubjectNichePort,
  type SocialSubjectOpportunityPort,
} from './social-subject-resolver.ts';

interface ResolverOverrides {
  listings?: Partial<SocialSubjectListingPort> | undefined;
  keywords?: Partial<SocialSubjectKeywordPort> | undefined;
  niches?: Partial<SocialSubjectNichePort> | undefined;
  opportunities?: Partial<SocialSubjectOpportunityPort> | undefined;
}

function createResolver(overrides: ResolverOverrides = {}) {
  const ensureKeyword = vi.fn(() => ({ id: 'keyword-1', term: 'ceramic mug' }));
  const resolver = new SocialSubjectResolver({
    listings: {
      findById: () => undefined,
      listByProduct: () => [],
      ...overrides.listings,
    },
    keywords: {
      findById: () => undefined,
      ensureKeyword,
      ...overrides.keywords,
    },
    niches: {
      findById: () => undefined,
      ...overrides.niches,
    },
    opportunities: {
      findById: () => undefined,
      ...overrides.opportunities,
    },
  });
  return { resolver, ensureKeyword };
}

function expectInvalidInput(run: () => unknown): AppError {
  let captured: unknown;
  try {
    run();
  } catch (error) {
    captured = error;
  }
  expect(captured).toBeInstanceOf(AppError);
  const appError = captured as AppError;
  expect(appError.code).toBe('INVALID_INPUT');
  return appError;
}

describe('SocialSubjectResolver', () => {
  it('resolves a persisted listing', () => {
    const { resolver } = createResolver({
      listings: {
        findById: (id) => (id === 'listing-1' ? { id, title: 'Ceramic mug' } : undefined),
      },
    });

    expect(resolver.resolve({ type: 'listing', id: 'listing-1' })).toEqual({
      type: 'listing',
      id: 'listing-1',
    });
  });

  it('rejects an unknown listing', () => {
    const { resolver } = createResolver();

    const error = expectInvalidInput(() =>
      resolver.resolve({ type: 'listing', id: 'listing-missing' }),
    );

    expect(error.message).toMatch(/listing/i);
  });

  it('resolves a product with canonical listings', () => {
    const { resolver } = createResolver({
      listings: {
        listByProduct: (id) =>
          id === 'product-1' ? [{ id: 'listing-1', title: 'Ceramic mug' }] : [],
      },
    });

    expect(resolver.resolve({ type: 'product', id: 'product-1' })).toEqual({
      type: 'product',
      id: 'product-1',
    });
  });

  it('rejects a product with no canonical listings', () => {
    const { resolver } = createResolver();

    const error = expectInvalidInput(() => resolver.resolve({ type: 'product', id: 'product-1' }));

    expect(error.message).toMatch(/canonical product/i);
  });

  it('resolves a keyword and returns its term', () => {
    const { resolver, ensureKeyword } = createResolver({
      keywords: {
        findById: (id) => (id === 'keyword-1' ? { id, term: 'Stoneware   Mug' } : undefined),
      },
    });

    expect(resolver.resolve({ type: 'keyword', id: 'keyword-1' })).toEqual({
      type: 'keyword',
      id: 'keyword-1',
      keywordTerm: 'Stoneware   Mug',
    });
    expect(ensureKeyword).not.toHaveBeenCalled();
  });

  it('rejects an unknown keyword', () => {
    const { resolver } = createResolver();

    const error = expectInvalidInput(() =>
      resolver.resolve({ type: 'keyword', id: 'keyword-missing' }),
    );

    expect(error.message).toMatch(/keyword/i);
  });

  it('resolves a niche and labels it with its name', () => {
    const { resolver } = createResolver({
      niches: {
        findById: (id) => (id === 'niche-1' ? { id, name: 'Minimalist wall art' } : undefined),
      },
    });

    expect(resolver.resolve({ type: 'niche', id: 'niche-1' })).toEqual({
      type: 'niche',
      id: 'niche-1',
      label: 'Minimalist wall art',
    });
  });

  it('rejects an unknown niche', () => {
    const { resolver } = createResolver();

    const error = expectInvalidInput(() =>
      resolver.resolve({ type: 'niche', id: 'niche-missing' }),
    );

    expect(error.message).toMatch(/niche/i);
  });

  it('resolves a persisted opportunity', () => {
    const { resolver } = createResolver({
      opportunities: {
        findById: (id) => (id === 'opportunity-1' ? { id, name: 'Mug bundle' } : undefined),
      },
    });

    expect(resolver.resolve({ type: 'opportunity', id: 'opportunity-1' })).toEqual({
      type: 'opportunity',
      id: 'opportunity-1',
    });
  });

  it('rejects an unknown opportunity', () => {
    const { resolver } = createResolver();

    const error = expectInvalidInput(() =>
      resolver.resolve({ type: 'opportunity', id: 'opportunity-missing' }),
    );

    expect(error.message).toMatch(/opportunity/i);
  });

  it('rejects category subjects until a category repository exists', () => {
    const { resolver } = createResolver();

    const error = expectInvalidInput(() =>
      resolver.resolve({ type: 'category', id: 'category-1' }),
    );

    expect(error.message).toMatch(/category/i);
  });

  it('rejects a blank subject id', () => {
    const { resolver } = createResolver();

    const error = expectInvalidInput(() => resolver.resolve({ type: 'listing', id: '   ' }));

    expect(error.message).toMatch(/must not be empty/i);
  });

  it('rejects a type that is not part of the contract at runtime', () => {
    const { resolver } = createResolver();

    const error = expectInvalidInput(() =>
      resolver.resolve({
        type: 'market' as unknown as SocialSignalSubjectType,
        id: 'subject-1',
      }),
    );

    expect(error.message).toMatch(/unsupported/i);
  });
});

import { describe, expect, it } from 'vitest';

import { generateEvidence } from './evidence-generator.ts';
import { normalizeListing, type AdapterListing } from '../normalization/listing-normalizer.ts';

const COLLECTED_AT = '2026-12-07T00:00:00.000Z';

const RAW: AdapterListing = {
  platform: 'etsy',
  externalId: 'p1',
  title: 'Botanical Wall Art Print',
  url: 'https://www.etsy.com/listing/p1',
  price: 24,
  currency: 'USD',
  source: {
    sourceUrl: 'https://www.etsy.com/listing/p1',
    collectedAt: COLLECTED_AT,
    extractionMethod: 'dom',
  },
};

describe('generateEvidence auth state', () => {
  it('includes authState in metadata when the source has one', () => {
    const listing = normalizeListing({
      ...RAW,
      source: {
        ...RAW.source,
        authState: 'authenticated',
      },
    });

    const evidence = generateEvidence({
      listing,
      metadata: { origin: 'fixture' },
    });

    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence.every((entry) => entry.metadata.authState === 'authenticated')).toBe(true);
    expect(evidence.every((entry) => entry.metadata.origin === 'fixture')).toBe(true);
  });

  it('omits authState from metadata when the source has none', () => {
    const listing = normalizeListing(RAW);

    const evidence = generateEvidence({ listing });

    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence.every((entry) => !('authState' in entry.metadata))).toBe(true);
  });

  it('preserves rankKind metadata on every listing evidence entry', () => {
    const listing = normalizeListing({
      ...RAW,
      price: { amount: 12, currency: 'USD' },
    });

    const evidence = generateEvidence({
      listing,
      metadata: { rankKind: 'search_position' },
    });

    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence.every((entry) => entry.metadata.rankKind === 'search_position')).toBe(true);
  });

  it('does not invent rankKind when metadata omits it', () => {
    const listing = normalizeListing(RAW);

    const evidence = generateEvidence({ listing });

    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence.every((entry) => !('rankKind' in entry.metadata))).toBe(true);
  });
});

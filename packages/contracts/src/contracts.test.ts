import { describe, expect, it } from 'vitest';

import {
  CollectMessageTypeSchema,
  CollectTaskPayloadSchema,
  CollectionEventSchema,
  CustomerSegmentSchema,
  DashboardCollectionStatusSchema,
  EvidenceSchema,
  ExtensionStatusSchema,
  MessageEnvelopeSchema,
  OpportunityScoreSchema,
  ProductListingSchema,
  PlatformSchema,
  ProfitScenarioSchema,
  ResearchTaskSchema,
  SupplierQuoteSchema,
  SupplierSchema,
} from './index.ts';

describe('contracts', () => {
  it('parses a valid collect task envelope', () => {
    const parsed = MessageEnvelopeSchema.parse({
      id: 'msg-1',
      version: '1',
      type: 'collect.task',
      timestamp: '2026-12-07T00:00:00.000Z',
      source: 'desktop',
      target: 'extension',
      payload: {
        taskId: 'task-1',
        platform: 'etsy',
        action: 'search',
        query: 'wall art',
        url: 'https://www.etsy.com/search?q=wall+art',
        maxItems: 24,
        maxPages: 10,
        expectedAuthState: 'authenticated',
      },
    });

    expect(parsed.payload.platform).toBe('etsy');
    expect(parsed.payload).toMatchObject({
      maxPages: 10,
      expectedAuthState: 'authenticated',
    });
  });

  it('bounds collect task maxPages and validates expectedAuthState', () => {
    const base = {
      taskId: 'task-1',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wall+art',
    };

    expect(CollectTaskPayloadSchema.safeParse({ ...base, maxPages: 50 }).success).toBe(true);
    expect(CollectTaskPayloadSchema.safeParse({ ...base, maxPages: 51 }).success).toBe(false);
    expect(CollectTaskPayloadSchema.safeParse({ ...base, maxPages: 0 }).success).toBe(false);
    expect(
      CollectTaskPayloadSchema.safeParse({ ...base, expectedAuthState: 'anonymous' }).success,
    ).toBe(true);
    expect(
      CollectTaskPayloadSchema.safeParse({ ...base, expectedAuthState: 'logged-in' }).success,
    ).toBe(false);
  });

  it('rejects negative listing price', () => {
    expect(() =>
      ProductListingSchema.parse({
        id: 'listing-1',
        platformId: 'etsy',
        externalId: '123',
        url: 'https://www.etsy.com/listing/123',
        title: 'Print',
        price: -1,
        imageUrls: [],
        attributes: {},
        firstSeenAt: '2026-12-07T00:00:00.000Z',
        lastSeenAt: '2026-12-07T00:00:00.000Z',
      }),
    ).toThrow();
  });

  it('validates collect task platform and action', () => {
    expect(() =>
      CollectTaskPayloadSchema.parse({
        taskId: 'task-1',
        platform: 'walmart',
        action: 'search',
        url: 'https://example.com',
      }),
    ).toThrow();
  });

  it('accepts collect pause, resume and cancel message types', () => {
    expect(CollectMessageTypeSchema.parse('collect.pause')).toBe('collect.pause');
    expect(CollectMessageTypeSchema.parse('collect.resume')).toBe('collect.resume');
    expect(CollectMessageTypeSchema.parse('collect.cancel')).toBe('collect.cancel');
    expect(() => CollectMessageTypeSchema.parse('collect.unknown')).toThrow();
  });

  it('validates opportunity score coverage and status', () => {
    const score = OpportunityScoreSchema.parse({
      opportunityId: 'opportunity-1',
      totalScore: 78,
      dimensions: {
        demand: 80,
        growth: 70,
        competition: 60,
        profitability: 90,
        entryFeasibility: 75,
      },
      evidenceConfidence: 0.8,
      missingData: ['salesEstimate'],
      scoreVersion: 'v1',
      coverage: 0.75,
      status: 'low_confidence',
    });

    expect(score.coverage).toBe(0.75);
    expect(score.status).toBe('low_confidence');

    expect(() =>
      OpportunityScoreSchema.parse({
        ...score,
        coverage: 1.5,
      }),
    ).toThrow();

    expect(() =>
      OpportunityScoreSchema.parse({
        ...score,
        status: 'unknown',
      }),
    ).toThrow();
  });

  it('accepts a partial opportunity score with missing dimensions', () => {
    const score = OpportunityScoreSchema.parse({
      opportunityId: 'opportunity-2',
      totalScore: 82.5,
      dimensions: { demand: 90, competition: 70 },
      evidenceConfidence: 0.4,
      missingData: ['growth', 'profitability', 'entryFeasibility'],
      scoreVersion: 'opportunity-v1',
      coverage: 0.65,
      status: 'low_confidence',
    });

    expect(score.totalScore).toBe(82.5);
    expect(score.dimensions).toEqual({ demand: 90, competition: 70 });
    expect(score.coverage).toBe(0.65);
  });

  it('accepts an all-missing opportunity score without a total', () => {
    const score = OpportunityScoreSchema.parse({
      opportunityId: 'opportunity-3',
      dimensions: {},
      evidenceConfidence: 0,
      missingData: ['demand', 'growth', 'competition', 'profitability', 'entryFeasibility'],
      scoreVersion: 'opportunity-v1',
      coverage: 0,
      status: 'insufficient_data',
    });

    expect(score.totalScore).toBeUndefined();
    expect(score.dimensions).toEqual({});
  });

  it('rejects an out-of-range measured dimension in a partial score', () => {
    expect(() =>
      OpportunityScoreSchema.parse({
        opportunityId: 'opportunity-4',
        totalScore: 90,
        dimensions: { demand: 150 },
        evidenceConfidence: 0.8,
        missingData: [],
        scoreVersion: 'opportunity-v1',
        coverage: 0.25,
        status: 'insufficient_data',
      }),
    ).toThrow();
  });

  it('validates a §11.2 customer segment and requires evidence', () => {
    const segment = CustomerSegmentSchema.parse({
      id: 'customer-segment-1',
      name: 'Customers in US',
      targetCountries: ['US'],
      interests: ['gift ready'],
      purchaseScenarios: [],
      purchaseMotivations: [],
      painPoints: ['thin material'],
      priceSensitivity: 'unknown',
      evidenceIds: ['e1'],
      confidence: 0.4,
    });

    expect(segment.painPoints).toEqual(['thin material']);

    expect(() =>
      CustomerSegmentSchema.parse({
        ...segment,
        evidenceIds: [],
      }),
    ).toThrow();

    const withDemographic = { ...segment, ageRange: '25-34' };
    expect(CustomerSegmentSchema.parse(withDemographic)).not.toHaveProperty('ageRange');
  });

  it('parses collection events as a discriminated union', () => {
    const failed = CollectionEventSchema.parse({
      type: 'task.failed',
      taskId: 'task-1',
      error: 'page blocked',
    });

    expect(failed.type).toBe('task.failed');

    expect(() =>
      CollectionEventSchema.parse({
        type: 'task.unknown',
        taskId: 'task-1',
      }),
    ).toThrow();
  });

  it('accepts extension version hints', () => {
    expect(
      ExtensionStatusSchema.parse({
        installed: true,
        connected: true,
        extensionVersion: '0.1.0',
        recommendedVersion: '0.2.0',
        storeUrl: 'https://chromewebstore.google.com/detail/jjkbnihikjamjkgajhhjnjjkhaonaide',
        updateRecommended: true,
      }),
    ).toMatchObject({ updateRecommended: true });
  });

  it('preserves optional evidence provenance fields and accepts legacy rows', () => {
    const base = {
      id: 'ev-1',
      sourceType: 'marketplace' as const,
      collectedAt: '2026-12-07T00:00:00.000Z',
      metadata: {},
    };
    const legacy = EvidenceSchema.parse(base);
    expect(legacy.platform).toBeUndefined();
    expect(legacy.evidenceKey).toBeUndefined();

    const evidence = EvidenceSchema.parse({
      ...base,
      platform: 'etsy',
      executionId: 'exec-1',
      batchId: 'batch-1',
      rawRecordId: 'raw-1',
      collectorVersion: '1.2.3',
      schemaVersion: '1',
      evidenceKey: 'evidence-key-1',
      createdAt: '2026-12-07T00:00:01.000Z',
    });
    expect(evidence).toMatchObject({
      platform: 'etsy',
      executionId: 'exec-1',
      batchId: 'batch-1',
      rawRecordId: 'raw-1',
      collectorVersion: '1.2.3',
      schemaVersion: '1',
      evidenceKey: 'evidence-key-1',
      createdAt: '2026-12-07T00:00:01.000Z',
    });
  });

  it('allows dashboard collection status without an observed connection', () => {
    const status = DashboardCollectionStatusSchema.parse({
      pendingTasks: 2,
      activeTasks: 1,
    });
    expect(status.connected).toBeUndefined();
    expect(status.activeTasks).toBe(1);
  });
});

import { describe, expect, it } from 'vitest';

import {
  CollectMessageTypeSchema,
  CollectTaskPayloadSchema,
  CollectionEventSchema,
  CustomerSegmentSchema,
  DataSourceSchema,
  EvidenceSchema,
  ExtensionStatusSchema,
  IpcMap,
  MessageEnvelopeSchema,
  OpportunityScoreSchema,
  PlatformListingSchema,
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
      PlatformListingSchema.parse({
        id: 'listing-1',
        platform: 'etsy',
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

  it('exposes the evidence.get ipc channel', () => {
    expect(Object.hasOwn(IpcMap, 'evidence.get')).toBe(true);

    const input = IpcMap['evidence.get'].input.parse({ evidenceId: 'evidence-1' });
    expect(input).toEqual({ evidenceId: 'evidence-1' });
    expect(IpcMap['evidence.get'].output).toBe(EvidenceSchema);

    const evidence = IpcMap['evidence.get'].output.parse({
      id: 'evidence-1',
      sourceType: 'marketplace',
      collectedAt: '2026-12-07T00:00:00.000Z',
      metadata: {},
    });
    expect(evidence.sourceType).toBe('marketplace');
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

  it('exposes the ai.deleteProvider channel', () => {
    expect(Object.hasOwn(IpcMap, 'ai.deleteProvider')).toBe(true);

    expect(IpcMap['ai.deleteProvider'].input.parse({ providerId: 'provider-1' })).toEqual({
      providerId: 'provider-1',
    });
    expect(() => IpcMap['ai.deleteProvider'].input.parse({})).toThrow();
    expect(() => IpcMap['ai.deleteProvider'].input.parse({ providerId: '' })).toThrow();
    expect(IpcMap['ai.deleteProvider'].output.parse({ deleted: true })).toEqual({ deleted: true });
  });

  it('exposes the reports.delete and reports.open channels', () => {
    expect(Object.hasOwn(IpcMap, 'reports.delete')).toBe(true);
    expect(Object.hasOwn(IpcMap, 'reports.open')).toBe(true);

    expect(IpcMap['reports.delete'].input.parse({ reportId: 'report-1' })).toEqual({
      reportId: 'report-1',
    });
    expect(() => IpcMap['reports.delete'].input.parse({ reportId: '' })).toThrow();
    expect(IpcMap['reports.delete'].output.parse({ deleted: false })).toEqual({ deleted: false });

    expect(IpcMap['reports.open'].input.parse({ reportId: 'report-1' })).toEqual({
      reportId: 'report-1',
    });
    expect(() => IpcMap['reports.open'].input.parse({})).toThrow();
    expect(IpcMap['reports.open'].output.parse({ opened: true })).toEqual({ opened: true });
  });

  it('exposes the research.update and research.delete channels', () => {
    expect(Object.hasOwn(IpcMap, 'research.update')).toBe(true);
    expect(Object.hasOwn(IpcMap, 'research.delete')).toBe(true);

    expect(IpcMap['research.update'].input.parse({ id: 'task-1', name: 'Renamed task' })).toEqual({
      id: 'task-1',
      name: 'Renamed task',
    });
    expect(() => IpcMap['research.update'].input.parse({ id: 'task-1' })).toThrow();
    expect(() => IpcMap['research.update'].input.parse({ id: 'task-1', name: '' })).toThrow();
    expect(IpcMap['research.update'].output).toBe(ResearchTaskSchema);

    expect(IpcMap['research.delete'].input.parse({ id: 'task-1' })).toEqual({ id: 'task-1' });
    expect(() => IpcMap['research.delete'].input.parse({})).toThrow();
    expect(IpcMap['research.delete'].output.parse({ deleted: true })).toEqual({ deleted: true });
  });

  it('exposes the agent session rename and delete channels', () => {
    expect(Object.hasOwn(IpcMap, 'agent.updateSession')).toBe(true);
    expect(Object.hasOwn(IpcMap, 'agent.deleteSession')).toBe(true);

    expect(
      IpcMap['agent.updateSession'].input.parse({ sessionId: 'session-1', goal: 'Renamed goal' }),
    ).toEqual({ sessionId: 'session-1', goal: 'Renamed goal' });
    expect(() => IpcMap['agent.updateSession'].input.parse({ sessionId: 'session-1' })).toThrow();
    expect(() =>
      IpcMap['agent.updateSession'].input.parse({ sessionId: 'session-1', goal: '' }),
    ).toThrow();
    expect(
      IpcMap['agent.updateSession'].output.parse({
        id: 'session-1',
        goal: 'Renamed goal',
        status: 'completed',
        createdAt: '2026-12-07T00:00:00.000Z',
        metadata: {},
      }),
    ).toMatchObject({ id: 'session-1', goal: 'Renamed goal' });

    expect(IpcMap['agent.deleteSession'].input.parse({ sessionId: 'session-1' })).toEqual({
      sessionId: 'session-1',
    });
    expect(() => IpcMap['agent.deleteSession'].input.parse({})).toThrow();
    expect(() => IpcMap['agent.deleteSession'].input.parse({ sessionId: '' })).toThrow();
    expect(IpcMap['agent.deleteSession'].output.parse({ deleted: true })).toEqual({
      deleted: true,
    });
  });

  it('exposes the platforms.update channel', () => {
    expect(Object.hasOwn(IpcMap, 'platforms.update')).toBe(true);

    expect(IpcMap['platforms.update'].input.parse({ id: 'etsy', displayName: 'Etsy US' })).toEqual({
      id: 'etsy',
      displayName: 'Etsy US',
    });
    expect(() => IpcMap['platforms.update'].input.parse({ id: 'etsy', displayName: '' })).toThrow();
    expect(() => IpcMap['platforms.update'].input.parse({ displayName: 'Etsy US' })).toThrow();
    expect(IpcMap['platforms.update'].output).toBe(PlatformSchema);
  });

  it('exposes the data source crud channels', () => {
    expect(Object.hasOwn(IpcMap, 'dataSources.list')).toBe(true);
    expect(Object.hasOwn(IpcMap, 'dataSources.save')).toBe(true);
    expect(Object.hasOwn(IpcMap, 'dataSources.delete')).toBe(true);

    expect(IpcMap['dataSources.list'].input.parse(undefined)).toBeUndefined();
    expect(() => IpcMap['dataSources.list'].input.parse({})).toThrow();

    const source = {
      id: 'source-1',
      name: 'Etsy collector',
      sourceType: 'marketplace',
      enabled: true,
      config: { endpoint: 'https://api.example.com' },
    };
    expect(IpcMap['dataSources.list'].output.parse([source])).toEqual([source]);
    expect(DataSourceSchema.parse(source)).toEqual(source);
    expect(IpcMap['dataSources.save'].input.parse(source)).toEqual(source);
    expect(
      IpcMap['dataSources.save'].input.parse({
        name: 'New source',
        sourceType: 'schedule',
      }),
    ).toEqual({ name: 'New source', sourceType: 'schedule' });
    expect(() =>
      IpcMap['dataSources.save'].input.parse({ name: '', sourceType: 'schedule' }),
    ).toThrow();
    expect(() => IpcMap['dataSources.save'].input.parse({ name: 'Source' })).toThrow();
    expect(() =>
      IpcMap['dataSources.save'].input.parse({
        name: 'Source',
        sourceType: 'schedule',
        config: ['not', 'an', 'object'],
      }),
    ).toThrow();
    expect(IpcMap['dataSources.save'].output.parse(source)).toEqual(source);

    expect(IpcMap['dataSources.delete'].input.parse({ id: 'source-1' })).toEqual({
      id: 'source-1',
    });
    expect(() => IpcMap['dataSources.delete'].input.parse({})).toThrow();
    expect(() => IpcMap['dataSources.delete'].input.parse({ id: '' })).toThrow();
    expect(IpcMap['dataSources.delete'].output.parse({ deleted: false })).toEqual({
      deleted: false,
    });
  });

  it('exposes the profit scenario list and delete channels', () => {
    expect(Object.hasOwn(IpcMap, 'profit.listScenarios')).toBe(true);
    expect(Object.hasOwn(IpcMap, 'profit.deleteScenario')).toBe(true);

    expect(IpcMap['profit.listScenarios'].input.parse({ limit: 10, offset: 5 })).toEqual({
      limit: 10,
      offset: 5,
    });
    expect(() => IpcMap['profit.listScenarios'].input.parse({ limit: 0 })).toThrow();
    expect(() => IpcMap['profit.listScenarios'].input.parse({ offset: -1 })).toThrow();
    expect(IpcMap['profit.listScenarios'].output.element).toBe(ProfitScenarioSchema);
    expect(IpcMap['profit.listScenarios'].output.parse([])).toEqual([]);

    expect(IpcMap['profit.deleteScenario'].input.parse({ id: 'scenario-1' })).toEqual({
      id: 'scenario-1',
    });
    expect(() => IpcMap['profit.deleteScenario'].input.parse({})).toThrow();
    expect(IpcMap['profit.deleteScenario'].output.parse({ deleted: true })).toEqual({
      deleted: true,
    });
  });

  it('exposes the sourcing supplier save and delete channels', () => {
    expect(Object.hasOwn(IpcMap, 'sourcing.saveSupplier')).toBe(true);
    expect(Object.hasOwn(IpcMap, 'sourcing.deleteSupplier')).toBe(true);

    const supplier = { name: 'Shenzhen Prints', verificationStatus: 'unverified' };
    expect(IpcMap['sourcing.saveSupplier'].input.parse(supplier)).toEqual(supplier);
    expect(
      IpcMap['sourcing.saveSupplier'].input.parse({
        ...supplier,
        id: 'supplier-1',
        minimumOrderQuantity: 50,
        metadata: { country: 'CN' },
      }),
    ).toMatchObject({ id: 'supplier-1', minimumOrderQuantity: 50 });
    expect(() => IpcMap['sourcing.saveSupplier'].input.parse({ name: 'No status' })).toThrow();
    expect(() => IpcMap['sourcing.saveSupplier'].input.parse({ ...supplier, name: '' })).toThrow();
    expect(() =>
      IpcMap['sourcing.saveSupplier'].input.parse({ ...supplier, minimumOrderQuantity: 0 }),
    ).toThrow();
    expect(IpcMap['sourcing.saveSupplier'].output).toBe(SupplierSchema);

    expect(IpcMap['sourcing.deleteSupplier'].input.parse({ id: 'supplier-1' })).toEqual({
      id: 'supplier-1',
    });
    expect(() => IpcMap['sourcing.deleteSupplier'].input.parse({ id: '' })).toThrow();
    expect(IpcMap['sourcing.deleteSupplier'].output.parse({ deleted: true })).toEqual({
      deleted: true,
    });
  });

  it('exposes the sourcing quote save and delete channels', () => {
    expect(Object.hasOwn(IpcMap, 'sourcing.saveQuote')).toBe(true);
    expect(Object.hasOwn(IpcMap, 'sourcing.deleteQuote')).toBe(true);

    const quote = {
      supplierId: 'supplier-1',
      unitPrice: 3.5,
      currency: 'USD',
      minimumOrderQuantity: 100,
    };
    expect(IpcMap['sourcing.saveQuote'].input.parse(quote)).toEqual(quote);
    expect(() =>
      IpcMap['sourcing.saveQuote'].input.parse({
        supplierId: 'supplier-1',
        unitPrice: 3.5,
        currency: 'USD',
      }),
    ).toThrow();
    expect(() => IpcMap['sourcing.saveQuote'].input.parse({ ...quote, unitPrice: -1 })).toThrow();
    expect(() =>
      IpcMap['sourcing.saveQuote'].input.parse({ ...quote, minimumOrderQuantity: 0 }),
    ).toThrow();
    expect(IpcMap['sourcing.saveQuote'].output).toBe(SupplierQuoteSchema);

    expect(IpcMap['sourcing.deleteQuote'].input.parse({ id: 'quote-1' })).toEqual({
      id: 'quote-1',
    });
    expect(() => IpcMap['sourcing.deleteQuote'].input.parse({})).toThrow();
    expect(IpcMap['sourcing.deleteQuote'].output.parse({ deleted: true })).toEqual({
      deleted: true,
    });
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
});

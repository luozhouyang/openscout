import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { backupDatabase } from './backup.ts';
import { createDatabase } from './client.ts';
import { CollectionChunkRepository } from './repositories/collection-chunk-repository.ts';
import { EvidenceRepository } from './repositories/evidence-repository.ts';
import { FtsRepository } from './repositories/fts-repository.ts';
import { ListingRepository } from './repositories/listing-repository.ts';
import { ObservationRepository } from './repositories/observation-repository.ts';
import { OpportunityRepository } from './repositories/opportunity-repository.ts';
import { PlatformRepository } from './repositories/platform-repository.ts';
import { ProfitRepository } from './repositories/profit-repository.ts';
import { ResearchReportRepository } from './repositories/research-report-repository.ts';
import { TaskJobRepository } from './repositories/task-job-repository.ts';
import { TaskJobStepRepository } from './repositories/task-job-step-repository.ts';
import { RESEARCH_COLLECTION_KIND } from './repositories/research-report-repository.ts';

let handle: ReturnType<typeof createDatabase>;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
});

afterEach(() => {
  handle.close();
});

describe('database', () => {
  it('enforces unique platform listing', () => {
    const platforms = new PlatformRepository(handle.db);
    platforms.upsert({ id: 'etsy', name: 'etsy', displayName: 'Etsy', enabled: true });

    const listings = new ListingRepository(handle.db);
    const input = {
      id: 'listing-1',
      platformId: 'etsy',
      externalId: '123',
      url: 'https://www.etsy.com/listing/123',
      title: 'Wall art',
      imageUrls: [],
      attributes: {},
      firstSeenAt: '2026-12-07T00:00:00.000Z',
      lastSeenAt: '2026-12-07T00:00:00.000Z',
    };
    listings.upsert(input);
    listings.upsert({ ...input, id: 'listing-2', title: 'Updated' });

    expect(listings.findByPlatformExternalId('etsy', '123')?.title).toBe('Updated');
    expect(listings.findByPlatformExternalId('etsy', '123')?.id).toBe('listing-1');
  });

  it('searches listing FTS', () => {
    const listings = new ListingRepository(handle.db);
    listings.upsert({
      id: 'listing-1',
      platformId: 'etsy',
      externalId: '123',
      url: 'https://www.etsy.com/listing/123',
      title: 'Minimalist wall art',
      description: 'Printable botanical poster',
      imageUrls: [],
      attributes: {},
      firstSeenAt: '2026-12-07T00:00:00.000Z',
      lastSeenAt: '2026-12-07T00:00:00.000Z',
    });

    expect(listings.search('botanical')).toHaveLength(1);
    expect(listings.search('"botanical"')).toHaveLength(1);
    expect(() => listings.search('botanical OR')).not.toThrow();
    expect(listings.search('nonexistent')).toHaveLength(0);
  });

  it('appends historical listing observations without overwriting', () => {
    const listings = new ListingRepository(handle.db);
    listings.upsert({
      id: 'listing-1',
      platformId: 'etsy',
      externalId: '123',
      url: 'https://www.etsy.com/listing/123',
      title: 'Wall art',
      imageUrls: [],
      attributes: {},
      firstSeenAt: '2026-12-01T00:00:00.000Z',
      lastSeenAt: '2026-12-07T00:00:00.000Z',
    });

    const observations = new ObservationRepository(handle.db);
    observations.insert({
      id: 'obs-1',
      listingId: 'listing-1',
      observedAt: '2026-12-01T00:00:00.000Z',
      price: 10,
      currency: 'USD',
      sourceId: 'etsy',
    });
    observations.insert({
      id: 'obs-2',
      listingId: 'listing-1',
      observedAt: '2026-12-07T00:00:00.000Z',
      price: 12,
      currency: 'USD',
      sourceId: 'etsy',
    });

    const history = observations.listByListing('listing-1');
    expect(history).toHaveLength(2);
    expect(history.map((entry) => entry.price)).toEqual([10, 12]);
    expect(observations.latestForListing('listing-1')?.price).toBe(12);
    expect(
      observations.listByListing('listing-1', { from: '2026-12-05T00:00:00.000Z' }),
    ).toHaveLength(1);
    expect(() =>
      observations.insert({
        id: 'obs-1',
        listingId: 'listing-1',
        observedAt: '2026-12-08T00:00:00.000Z',
        sourceId: 'etsy',
      }),
    ).toThrow();
  });

  it('batch-writes evidence and reads it back', () => {
    const evidence = new EvidenceRepository(handle.db);
    const inserted = evidence.insertMany([
      {
        id: 'ev-1',
        sourceType: 'marketplace',
        sourceId: 'etsy',
        sourceUrl: 'https://www.etsy.com/listing/123',
        collectedAt: '2026-12-07T00:00:00.000Z',
        fieldPath: 'price',
        rawValue: '$12.00',
        normalizedValue: '12.00',
        confidence: 0.9,
        metadata: { connector: 'etsy' },
      },
      {
        id: 'ev-2',
        sourceType: 'estimated',
        collectedAt: '2026-12-07T00:00:00.000Z',
        confidence: 0.4,
      },
    ]);

    expect(inserted).toHaveLength(2);
    expect(evidence.findByIds(inserted.map((entry) => entry.id))).toHaveLength(2);
  });

  it('manages research tasks, steps and reports', () => {
    const research = new ResearchReportRepository(handle.db);
    const jobs = new TaskJobRepository(handle.db);
    const steps = new TaskJobStepRepository(handle.db);
    jobs.createJob({
      id: 'task-1',
      kind: RESEARCH_COLLECTION_KIND,
      name: 'Find wall art niches',
      payload: {
        input: { goal: 'Find low competition wall art', platforms: ['etsy'] },
        platforms: ['etsy'],
      },
    });
    jobs.updateJob('task-1', { status: 'running', progress: 0.5 });
    steps.createStep({
      id: 'step-1',
      jobId: 'task-1',
      name: 'collect',
      input: { query: 'wall art' },
    });
    steps.updateStep('step-1', { status: 'completed', output: { count: 12 } });

    expect(jobs.findJob('task-1')?.status).toBe('running');
    expect(jobs.findJob('task-1')?.progress).toBe(0.5);
    expect(steps.listSteps('task-1')).toHaveLength(1);
    expect(steps.findStep('step-1')?.output).toEqual({ count: 12 });

    research.saveReport({
      id: 'report-1',
      taskId: 'task-1',
      opportunityIds: ['opp-1'],
      format: 'markdown',
      filePath: '/tmp/report.md',
      generatedAt: '2026-12-07T00:00:00.000Z',
      evidenceIds: ['ev-1'],
    });
    expect(research.listReports('task-1')).toHaveLength(1);
  });

  it('lists report records across tasks with filters, order and pagination', () => {
    const research = new ResearchReportRepository(handle.db);
    research.saveReport({
      id: 'report-a',
      taskId: 'task-1',
      opportunityIds: ['opp-1'],
      productIds: ['product-1'],
      format: 'markdown',
      filePath: '/tmp/report-a.md',
      generatedAt: '2026-12-01T00:00:00.000Z',
      evidenceIds: [],
    });
    research.saveReport({
      id: 'report-b',
      taskId: 'task-1',
      opportunityIds: ['opp-2'],
      productIds: ['product-2'],
      format: 'pdf',
      filePath: '/tmp/report-b.pdf',
      generatedAt: '2026-12-03T00:00:00.000Z',
      evidenceIds: ['ev-1'],
    });
    research.saveReport({
      id: 'report-c',
      taskId: 'task-2',
      opportunityIds: ['opp-1', 'opp-2'],
      productIds: ['product-1', 'product-2'],
      format: 'markdown',
      filePath: '/tmp/report-c.md',
      generatedAt: '2026-12-03T00:00:00.000Z',
      evidenceIds: [],
    });
    research.saveReport({
      id: 'report-d',
      taskId: 'task-2',
      opportunityIds: [],
      format: 'csv',
      filePath: '/tmp/report-d.csv',
      generatedAt: '2026-12-02T00:00:00.000Z',
      evidenceIds: [],
    });

    // Newest first, id desc breaks the `generatedAt` tie deterministically.
    expect(research.listReportRecords().map((record) => record.id)).toEqual([
      'report-c',
      'report-b',
      'report-d',
      'report-a',
    ]);
    expect(research.listReportRecords({ taskId: 'task-1' }).map((record) => record.id)).toEqual([
      'report-b',
      'report-a',
    ]);
    expect(research.listReportRecords({ format: 'markdown' }).map((record) => record.id)).toEqual([
      'report-c',
      'report-a',
    ]);
    expect(research.listReportRecords({ limit: 2, offset: 1 }).map((record) => record.id)).toEqual([
      'report-b',
      'report-d',
    ]);
    expect(
      research.listReportRecords({ productId: 'product-1' }).map((record) => record.id),
    ).toEqual(['report-c', 'report-a']);
    expect(
      research.listReportRecords({ productId: 'product-2' }).map((record) => record.id),
    ).toEqual(['report-c', 'report-b']);
    expect(research.findReport('report-c')?.productIds).toEqual(['product-1', 'product-2']);
    expect(research.findReport('report-d')?.productIds).toEqual([]);

    // The task-scoped MCP helper keeps its previous behavior.
    expect(research.listReports('task-1').map((record) => record.id)).toEqual([
      'report-b',
      'report-a',
    ]);
  });

  it('deletes a research task with its steps and reports', () => {
    const research = new ResearchReportRepository(handle.db);
    const jobs = new TaskJobRepository(handle.db);
    const steps = new TaskJobStepRepository(handle.db);
    for (const [id, name] of [
      ['task-1', 'Find wall art niches'],
      ['task-2', 'Keep me'],
    ] as const) {
      jobs.createJob({
        id,
        kind: RESEARCH_COLLECTION_KIND,
        name,
        payload: { input: { goal: name, platforms: ['etsy'] }, platforms: ['etsy'] },
      });
    }
    steps.createStep({ id: 'step-1', jobId: 'task-1', name: 'collect' });
    research.saveReport({
      id: 'report-1',
      taskId: 'task-1',
      opportunityIds: [],
      format: 'markdown',
      filePath: '/tmp/report-1.md',
      generatedAt: '2026-12-07T00:00:00.000Z',
      evidenceIds: [],
    });
    research.saveReport({
      id: 'report-2',
      taskId: 'task-2',
      opportunityIds: [],
      format: 'markdown',
      filePath: '/tmp/report-2.md',
      generatedAt: '2026-12-07T00:00:00.000Z',
      evidenceIds: [],
    });

    expect(research.deleteReportsForTask('task-1')).toBe(1);
    expect(jobs.deleteJob('task-1')).toBe(true);
    expect(jobs.findJob('task-1')).toBeUndefined();
    expect(steps.listSteps('task-1')).toEqual([]);
    expect(research.listReportRecords().map((record) => record.id)).toEqual(['report-2']);
    expect(jobs.findJob('task-2')).toBeDefined();
    expect(jobs.deleteJob('task-1')).toBe(false);
  });

  it('deletes one report record idempotently', () => {
    const research = new ResearchReportRepository(handle.db);
    research.saveReport({
      id: 'report-1',
      taskId: 'task-1',
      opportunityIds: [],
      format: 'markdown',
      filePath: '/tmp/report-1.md',
      generatedAt: '2026-12-07T00:00:00.000Z',
      evidenceIds: [],
    });

    expect(research.deleteReport('report-1')).toBe(true);
    expect(research.findReport('report-1')).toBeUndefined();
    expect(research.deleteReport('report-1')).toBe(false);
  });

  it('renames a platform without changing its enabled state', () => {
    const platforms = new PlatformRepository(handle.db);
    platforms.upsert({ id: 'etsy', name: 'etsy', displayName: 'Etsy', enabled: true });
    platforms.setEnabled('etsy', false);

    expect(platforms.updateDisplayName('etsy', 'Etsy US')?.displayName).toBe('Etsy US');
    expect(platforms.findById('etsy')).toMatchObject({
      displayName: 'Etsy US',
      enabled: false,
    });
    expect(platforms.updateDisplayName('missing', 'Nope')).toBeUndefined();
  });

  it('deletes suppliers with their quotes in one transaction', () => {
    const profit = new ProfitRepository(handle.db);
    profit.upsertSupplier({
      id: 'supplier-1',
      name: 'Printful',
      verificationStatus: 'verified',
      metadata: {},
    });
    profit.upsertSupplier({
      id: 'supplier-2',
      name: 'Printify',
      verificationStatus: 'verified',
      metadata: {},
    });
    profit.upsertQuote({
      id: 'quote-1',
      supplierId: 'supplier-1',
      unitPrice: 4.5,
      currency: 'USD',
      minimumOrderQuantity: 1,
    });
    profit.upsertQuote({
      id: 'quote-2',
      supplierId: 'supplier-2',
      unitPrice: 5,
      currency: 'USD',
      minimumOrderQuantity: 2,
    });

    expect(profit.deleteSupplier('supplier-1')).toBe(true);
    expect(profit.findSupplier('supplier-1')).toBeUndefined();
    expect(profit.listQuotes('supplier-1')).toEqual([]);
    expect(profit.findSupplier('supplier-2')).toBeDefined();
    expect(profit.listQuotes('supplier-2')).toHaveLength(1);
    expect(profit.deleteSupplier('supplier-1')).toBe(false);
  });

  it('deletes a quote idempotently', () => {
    const profit = new ProfitRepository(handle.db);
    profit.upsertSupplier({
      id: 'supplier-1',
      name: 'Printful',
      verificationStatus: 'verified',
      metadata: {},
    });
    profit.upsertQuote({
      id: 'quote-1',
      supplierId: 'supplier-1',
      unitPrice: 4.5,
      currency: 'USD',
      minimumOrderQuantity: 1,
    });

    expect(profit.deleteQuote('quote-1')).toBe(true);
    expect(profit.listQuotes('supplier-1')).toEqual([]);
    expect(profit.deleteQuote('quote-1')).toBe(false);
  });

  it('paginates and deletes profit scenarios', () => {
    const profit = new ProfitRepository(handle.db);
    const input = {
      sellingPrice: 24,
      quantity: 1,
      costs: {
        purchaseCost: 4.5,
        productionCost: 0,
        packagingCost: 0.5,
        inboundShipping: 0,
        outboundShipping: 3,
        platformFees: 0.5,
        paymentFees: 0.3,
        advertisingCost: 1,
        refundAllowance: 0.2,
        taxCost: 0.4,
        otherCosts: 0,
        currency: 'USD' as const,
      },
      feeRule: {
        platform: 'etsy',
        market: 'US',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
      },
    };
    const result = {
      revenue: 24,
      totalVariableCost: 10.4,
      grossProfit: 13.6,
      netProfit: 13.6,
      grossMargin: 0.5667,
      netMargin: 0.5667,
      breakEvenPrice: 10.4,
    };
    for (const [index, createdAt] of [
      '2026-12-01T00:00:00.000Z',
      '2026-12-02T00:00:00.000Z',
      '2026-12-03T00:00:00.000Z',
    ].entries()) {
      profit.saveScenario({
        id: `scenario-${index + 1}`,
        ...(index === 1 ? {} : { productId: 'product-1' }),
        name: `Scenario ${index + 1}`,
        input,
        result,
        createdAt,
      });
    }

    expect(profit.listScenarios(2, 1).map((scenario) => scenario.id)).toEqual([
      'scenario-2',
      'scenario-1',
    ]);
    expect(profit.listScenarios(50, 0, 'product-1').map((scenario) => scenario.id)).toEqual([
      'scenario-3',
      'scenario-1',
    ]);
    expect(profit.findScenario('scenario-1')?.productId).toBe('product-1');
    expect(profit.findScenario('scenario-2')?.productId).toBeUndefined();
    expect(profit.deleteScenario('scenario-2')).toBe(true);
    expect(profit.findScenario('scenario-2')).toBeUndefined();
    expect(profit.deleteScenario('scenario-2')).toBe(false);
  });

  it('inserts a platform when ensure finds no existing row', () => {
    const platforms = new PlatformRepository(handle.db);

    const created = platforms.ensure({ id: 'etsy', name: 'etsy', displayName: 'Etsy' });

    expect(created).toMatchObject({ id: 'etsy', name: 'etsy', displayName: 'Etsy', enabled: true });
    expect(platforms.list()).toHaveLength(1);
  });

  it('keeps an existing platform id and settings when ensured by name', () => {
    const platforms = new PlatformRepository(handle.db);
    platforms.upsert({ id: 'seed-etsy', name: 'etsy', displayName: 'Etsy E2E', enabled: false });

    const platform = platforms.ensure({ id: 'etsy', name: 'etsy', displayName: 'Etsy' });

    expect(platform).toMatchObject({ id: 'seed-etsy', displayName: 'Etsy E2E', enabled: false });
    expect(platforms.list()).toHaveLength(1);
  });

  it('preserves enabled state when platform metadata is upserted', () => {
    const platforms = new PlatformRepository(handle.db);
    platforms.upsert({ id: 'etsy', name: 'etsy', displayName: 'Etsy', enabled: true });
    platforms.setEnabled('etsy', false);

    platforms.upsert({ id: 'etsy', name: 'etsy', displayName: 'Etsy Updated' });

    expect(platforms.findById('etsy')?.displayName).toBe('Etsy Updated');
    expect(platforms.findById('etsy')?.enabled).toBe(false);

    platforms.upsert({ id: 'etsy', name: 'etsy', displayName: 'Etsy', enabled: true });
    expect(platforms.findById('etsy')?.enabled).toBe(true);
  });

  it('lists, updates and deletes data sources without clearing omitted fields', () => {
    const platforms = new PlatformRepository(handle.db);
    platforms.upsertDataSource({
      id: 'source-b',
      name: 'Beta',
      sourceType: 'marketplace',
      config: { endpoint: 'https://beta.example.com' },
    });
    platforms.upsertDataSource({
      id: 'source-a',
      name: 'Alpha',
      sourceType: 'schedule',
      enabled: false,
      config: { cron: '0 0 * * *' },
    });
    platforms.upsertDataSource({
      id: 'source-c',
      name: 'Alpha',
      sourceType: 'marketplace',
    });

    expect(platforms.listDataSources().map((source) => source.id)).toEqual([
      'source-a',
      'source-c',
      'source-b',
    ]);

    // Omitted enabled/config keep their stored values on update.
    platforms.upsertDataSource({
      id: 'source-a',
      name: 'Alpha renamed',
      sourceType: 'schedule',
    });
    expect(platforms.findDataSourceById('source-a')).toEqual({
      id: 'source-a',
      name: 'Alpha renamed',
      sourceType: 'schedule',
      enabled: false,
      config: { cron: '0 0 * * *' },
    });

    expect(platforms.deleteDataSource('source-a')).toBe(true);
    expect(platforms.findDataSourceById('source-a')).toBeUndefined();
    expect(platforms.deleteDataSource('source-a')).toBe(false);
    expect(platforms.listDataSources().map((source) => source.id)).toEqual([
      'source-c',
      'source-b',
    ]);
  });

  it('appends opportunity score history and reads latest per dimension', () => {
    const opportunities = new OpportunityRepository(handle.db);
    opportunities.upsert({
      id: 'opp-1',
      name: 'Botanical wall art',
      targetMarkets: ['US'],
      platforms: ['etsy'],
      status: 'scored',
      score: 78,
      confidence: 0.7,
      createdAt: '2026-12-07T00:00:00.000Z',
    });
    opportunities.saveScore({
      id: 'score-1',
      opportunityId: 'opp-1',
      dimension: 'demand',
      score: 80,
      confidence: 0.8,
      createdAt: '2026-12-07T00:00:00.000Z',
    });
    opportunities.saveScore({
      id: 'score-2',
      opportunityId: 'opp-1',
      dimension: 'demand',
      score: 85,
      createdAt: '2026-12-08T00:00:00.000Z',
    });
    opportunities.addEvidence({ opportunityId: 'opp-1', evidenceId: 'ev-1', dimension: 'demand' });
    opportunities.addEvidence({ opportunityId: 'opp-1', evidenceId: 'ev-1', dimension: 'demand' });

    expect(opportunities.listScores('opp-1')).toHaveLength(2);
    expect(opportunities.listScores('opp-1').map((score) => score.score)).toEqual([80, 85]);
    expect(opportunities.getLatestScores('opp-1')).toHaveLength(1);
    expect(opportunities.getLatestScores('opp-1')[0]?.score).toBe(85);
    expect(opportunities.listEvidence('opp-1')).toHaveLength(1);
  });

  it('lists opportunities with filters and deterministic pagination', () => {
    const opportunities = new OpportunityRepository(handle.db);
    const base = {
      name: 'Opportunity',
      targetMarkets: ['US'],
      platforms: ['etsy'],
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    opportunities.upsert({ ...base, id: 'opp-a', nicheId: 'niche-1', status: 'scored', score: 90 });
    opportunities.upsert({
      ...base,
      id: 'opp-b',
      nicheId: 'niche-1',
      status: 'new',
      score: 70,
      createdAt: '2026-12-03T00:00:00.000Z',
    });
    opportunities.upsert({
      ...base,
      id: 'opp-c',
      nicheId: 'niche-1',
      status: 'new',
      score: 70,
      createdAt: '2026-12-02T00:00:00.000Z',
    });
    opportunities.upsert({ ...base, id: 'opp-d', nicheId: 'niche-2', status: 'new' });
    opportunities.upsert({
      ...base,
      id: 'opp-e',
      nicheId: 'niche-2',
      status: 'scored',
      score: 95,
      createdAt: '2026-12-04T00:00:00.000Z',
    });

    expect(opportunities.list().map((entry) => entry.id)).toEqual([
      'opp-e',
      'opp-a',
      'opp-b',
      'opp-c',
      'opp-d',
    ]);
    expect(opportunities.list({ minScore: 70 }).map((entry) => entry.id)).toEqual([
      'opp-e',
      'opp-a',
      'opp-b',
      'opp-c',
    ]);
    expect(
      opportunities.list({ status: 'new', nicheId: 'niche-1' }).map((entry) => entry.id),
    ).toEqual(['opp-b', 'opp-c']);
    expect(opportunities.list({ limit: 2, offset: 1 }).map((entry) => entry.id)).toEqual([
      'opp-a',
      'opp-b',
    ]);
    expect(opportunities.list({ offset: 4 }).map((entry) => entry.id)).toEqual(['opp-d']);
  });

  it('lists every persisted listing newest first', () => {
    const listings = new ListingRepository(handle.db);
    const base = {
      platformId: 'etsy',
      url: 'https://www.etsy.com/listing/1',
      title: 'Wall art',
      imageUrls: [],
      attributes: {},
      firstSeenAt: '2026-12-01T00:00:00.000Z',
    };
    listings.upsert({
      ...base,
      id: 'listing-old',
      externalId: '1',
      lastSeenAt: '2026-12-01T00:00:00.000Z',
    });
    listings.upsert({
      ...base,
      id: 'listing-new',
      externalId: '2',
      lastSeenAt: '2026-12-05T00:00:00.000Z',
    });

    expect(listings.list().map((entry) => entry.id)).toEqual(['listing-new', 'listing-old']);
  });

  it('round-trips profit scenarios and profiles', () => {
    const profit = new ProfitRepository(handle.db);
    profit.upsertSupplier({
      id: 'supplier-1',
      name: 'Printful',
      verificationStatus: 'verified',
      metadata: {},
    });
    profit.upsertQuote({
      id: 'quote-1',
      supplierId: 'supplier-1',
      productId: 'product-1',
      unitPrice: 4.5,
      currency: 'USD',
      minimumOrderQuantity: 1,
    });
    profit.upsertCostProfile({
      id: 'cost-1',
      profile: {
        purchaseCost: 4.5,
        productionCost: 0,
        packagingCost: 0.5,
        inboundShipping: 0,
        outboundShipping: 3,
        platformFees: 0.5,
        paymentFees: 0.3,
        advertisingCost: 1,
        refundAllowance: 0.2,
        taxCost: 0.4,
        otherCosts: 0,
        currency: 'USD',
      },
    });
    profit.saveScenario({
      id: 'scenario-1',
      name: 'Base case',
      input: {
        sellingPrice: 24,
        quantity: 1,
        costs: {
          purchaseCost: 4.5,
          productionCost: 0,
          packagingCost: 0.5,
          inboundShipping: 0,
          outboundShipping: 3,
          platformFees: 0.5,
          paymentFees: 0.3,
          advertisingCost: 1,
          refundAllowance: 0.2,
          taxCost: 0.4,
          otherCosts: 0,
          currency: 'USD',
        },
        feeRule: { platform: 'etsy', market: 'US', effectiveFrom: '2026-01-01T00:00:00.000Z' },
      },
      result: {
        revenue: 24,
        totalVariableCost: 10.4,
        grossProfit: 13.6,
        netProfit: 13.6,
        grossMargin: 0.5667,
        netMargin: 0.5667,
        breakEvenPrice: 10.4,
      },
      createdAt: '2026-12-07T00:00:00.000Z',
    });

    expect(profit.findSupplier('supplier-1')?.name).toBe('Printful');
    expect(profit.listQuotes('supplier-1')).toHaveLength(1);
    expect(profit.listQuotesByProduct('product-1')).toHaveLength(1);
    expect(profit.listQuotesByProduct('missing')).toHaveLength(0);
    expect(profit.listAllQuotes()).toHaveLength(1);
    expect(profit.findCostProfile('cost-1')?.purchaseCost).toBe(4.5);
    expect(profit.findScenario('scenario-1')?.result.revenue).toBe(24);
  });

  it('keeps FTS in sync on update and delete', () => {
    const listings = new ListingRepository(handle.db);
    const input = {
      id: 'listing-1',
      platformId: 'etsy',
      externalId: '123',
      url: 'https://www.etsy.com/listing/123',
      title: 'Botanical wall art',
      description: 'Printable poster',
      imageUrls: [],
      attributes: {},
      firstSeenAt: '2026-12-07T00:00:00.000Z',
      lastSeenAt: '2026-12-07T00:00:00.000Z',
    };
    listings.upsert(input);

    listings.upsert({ ...input, title: 'Geometric wall art', description: 'Modern poster' });

    expect(listings.search('botanical')).toHaveLength(0);
    expect(listings.search('geometric')).toHaveLength(1);

    handle.sqlite.prepare('DELETE FROM platform_listings WHERE id = ?').run('listing-1');
    expect(listings.search('geometric')).toHaveLength(0);
  });

  it('indexes reviews, sellers, niches and keywords with FTS5', () => {
    handle.sqlite
      .prepare(
        `INSERT INTO sellers (id, platform, external_id, name, created_at, updated_at)
         VALUES ('seller-1', 'etsy', 'shop-1', 'Botanical Studio', '2026-12-07T00:00:00.000Z', '2026-12-07T00:00:00.000Z')`,
      )
      .run();
    handle.sqlite
      .prepare(
        `INSERT INTO niches (id, name, description, created_at)
         VALUES ('niche-1', 'Botanical wall art', 'Printable posters', '2026-12-07T00:00:00.000Z')`,
      )
      .run();
    handle.sqlite
      .prepare(
        `INSERT INTO keywords (id, term, normalized_term, created_at)
         VALUES ('kw-1', 'botanical print', 'botanical print', '2026-12-07T00:00:00.000Z')`,
      )
      .run();
    handle.sqlite
      .prepare(
        `INSERT INTO reviews (id, listing_id, external_id, rating, content, created_at, collected_at)
         VALUES ('review-1', 'listing-1', 'review-ext-1', 5, 'Beautiful botanical print', '2026-12-07T00:00:00.000Z', '2026-12-07T00:00:00.000Z')`,
      )
      .run();

    const fts = new FtsRepository(handle.db);
    expect(fts.searchSellers('botanical')).toHaveLength(1);
    expect(fts.searchNiches('posters')).toHaveLength(1);
    expect(fts.searchKeywords('botanical')).toHaveLength(1);
    expect(fts.searchReviews('beautiful')).toHaveLength(1);
    expect(fts.search('seller', 'missing')).toHaveLength(0);
  });

  it('creates every business table and FTS index', () => {
    const tables = handle.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => (row as { name: string }).name);

    const expected = [
      'agent_messages',
      'agent_sessions',
      'agent_tool_calls',
      'collection_result_chunks',
      'connector_configs',
      'cost_profiles',
      'data_sources',
      'discovery_runs',
      'evidence',
      'fee_profiles',
      'keyword_metric_estimates',
      'keyword_observations',
      'keyword_serp_results',
      'keyword_serp_snapshots',
      'keywords',
      'listing_observations',
      'markets',
      'niche_keywords',
      'niche_listings',
      'niches',
      'opportunities',
      'opportunity_dimension_assessments',
      'opportunity_evidence',
      'opportunity_scores',
      'platform_listings',
      'platforms',
      'product_categories',
      'product_competitors',
      'product_keywords',
      'product_matches',
      'product_opportunities',
      'product_tracking_settings',
      'products',
      'profit_scenarios',
      'research_artifacts',
      'research_events',
      'research_reports',
      'research_run_notes',
      'research_runs',
      'review_analysis_jobs',
      'review_aspect_extractions',
      'review_aspect_mentions',
      'reviews',
      'seller_observations',
      'sellers',
      'skill_executions',
      'social_authors',
      'social_comments',
      'social_ingest_runs',
      'social_post_listings',
      'social_post_metrics',
      'social_posts',
      'social_signals',
      'social_trend_points',
      'stored_images',
      'supplier_quotes',
      'suppliers',
      'task_job_events',
      'task_job_steps',
      'task_jobs',
      'trend_observations',
    ];

    const businessTables = tables
      .filter(
        (name) => !name.includes('_fts') && !name.startsWith('__') && !name.startsWith('sqlite_'),
      )
      .sort();
    expect(businessTables).toEqual([...expected].sort());

    const ftsTables = tables.filter((name) => name.endsWith('_fts'));
    expect(ftsTables.sort()).toEqual([
      'keyword_fts',
      'listing_fts',
      'niche_fts',
      'review_fts',
      'seller_fts',
      'social_comment_fts',
      'social_post_fts',
    ]);
  });

  it('stores collection chunks idempotently and tracks processing', () => {
    const chunks = new CollectionChunkRepository(handle.db);
    const payload = { records: [{ externalId: 'listing-1' }] };

    const first = chunks.save({
      id: 'chunk-1',
      taskId: 'task-1',
      pageIndex: 0,
      chunkIndex: 0,
      payload,
    });
    expect(first.inserted).toBe(true);
    expect(first.record.hash).toHaveLength(64);

    const duplicate = chunks.save({
      id: 'chunk-2',
      taskId: 'task-1',
      pageIndex: 0,
      chunkIndex: 0,
      payload,
    });
    expect(duplicate.inserted).toBe(false);
    expect(duplicate.record.id).toBe('chunk-1');
    expect(chunks.listByTask('task-1')).toHaveLength(1);

    expect(chunks.isProcessed('task-1', 0, 0)).toBe(false);
    expect(chunks.markProcessed('task-1', 0, 0, '2026-12-07T00:00:00.000Z')).toBe(true);
    expect(chunks.isProcessed('task-1', 0, 0)).toBe(true);
    expect(chunks.find('task-1', 0, 0)?.processedAt).toBe('2026-12-07T00:00:00.000Z');

    expect(chunks.purgeByTask('task-1')).toBe(1);
    expect(chunks.listByTask('task-1')).toEqual([]);
  });

  it('backs up a live database with the sqlite backup API', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'product-intelligence-'));
    const sourcePath = join(directory, 'source.sqlite');
    const backupPath = join(directory, 'backup.sqlite');
    const source = createDatabase({ path: sourcePath, runMigrations: true });

    try {
      new ListingRepository(source.db).upsert({
        id: 'listing-1',
        platformId: 'etsy',
        externalId: '123',
        url: 'https://www.etsy.com/listing/123',
        title: 'Backed up listing',
        imageUrls: [],
        attributes: {},
        firstSeenAt: '2026-12-07T00:00:00.000Z',
        lastSeenAt: '2026-12-07T00:00:00.000Z',
      });

      await backupDatabase(source, backupPath);

      const restored = createDatabase({ path: backupPath });
      try {
        expect(
          new ListingRepository(restored.db).findByPlatformExternalId('etsy', '123')?.title,
        ).toBe('Backed up listing');
        expect(restored.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
      } finally {
        restored.close();
      }
    } finally {
      source.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

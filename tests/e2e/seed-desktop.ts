import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
  createDatabase,
  AgentRepository,
  EvidenceRepository,
  ListingRepository,
  OpportunityRepository,
  PlatformRepository,
  ProfitRepository,
  ResearchReportRepository,
  RESEARCH_COLLECTION_KIND,
  TaskJobRepository,
  TaskJobStepRepository,
  type DatabaseHandle,
} from '@product-scout/database';
import { calculateProfit } from '@product-scout/profit-engine';

import { TEST_MIGRATIONS_FOLDER } from '../fixtures/database/seed.ts';

/**
 * Seeds a throwaway desktop user-data directory with the exact layout the
 * Electron app reads, so an E2E spec can launch against real persisted pages.
 *
 * Playwright usage:
 *
 *   const seed = await seedDesktopUserData(userDataDir);
 *   const app = await electron.launch({
 *     args: [MAIN_ENTRY, `--user-data-dir=${seed.userDataDir}`],
 *     env: { ...process.env, PI_USER_DATA_DIR: seed.userDataDir },
 *   });
 *
 * Everything here is deterministic and offline: stable ids, fixed timestamps
 * and no network calls. Files are overwritten and owned rows are replaced, so
 * running the helper twice against the same directory converges on the same
 * data instead of failing on unique constraints.
 */

/** Fixed clock for every seeded row. */
const SEED_NOW = '2026-12-01T00:00:00.000Z';

const DAY_MS = 24 * 60 * 60 * 1000;

function fixedDaysAgo(days: number): string {
  return new Date(Date.parse(SEED_NOW) - days * DAY_MS).toISOString();
}

export const SEED_DESKTOP_IDS = {
  platformEtsy: 'platform-e2e-etsy',
  platformTemu: 'platform-e2e-temu',
  task: 'task-e2e',
  report: 'report-e2e',
  opportunity: 'opp-e2e',
  evidence: 'evidence-e2e',
  supplier: 'supplier-e2e',
  quote: 'quote-e2e',
  scenario: 'scenario-e2e',
  keyword: 'keyword-e2e',
  keywordDe: 'keyword-e2e-de',
  listing: 'listing-e2e',
  review: 'review-e2e',
  supportingReview: 'review-e2e-supporting',
  provider: 'provider-e2e',
  session: 'session-e2e',
} as const;

export interface SeedDesktopIds {
  task: string;
  report: string;
  opportunity: string;
  evidence: string;
  supplier: string;
  quote: string;
  scenario: string;
  keyword: string;
  keywordDe: string;
  listing: string;
  provider: string;
  session: string;
}

export interface SeedDesktopResult {
  /** Absolute user-data directory, ready for `PI_USER_DATA_DIR`. */
  userDataDir: string;
  /** Absolute `<userDataDir>/database/product-intelligence.sqlite`. */
  databasePath: string;
  /** Absolute `<userDataDir>/files/reports/report-e2e.md`. */
  reportPath: string;
  ids: SeedDesktopIds;
}

const REPORT_MARKDOWN = `# Botanical Wall Art Opportunity

## Executive summary

Persisted E2E fixture for the desktop research workspace. Demand is steady and
the listing is priced comparably with the captured marketplace sample.

## Evidence

- Etsy listing observes 135 reviews, a 4.8 rating and a $24.50 price.
- Keyword interest is stable across four monthly observations.

## Recommendation

Keep the botanical print in the validation set and source quotes from the
verified supplier before committing to a production run.
`;

/** Provider metadata shape accepted by `AiProviderSettingsStore`. */
const AI_PROVIDERS_DOCUMENT = {
  version: 1,
  providers: [
    {
      id: SEED_DESKTOP_IDS.provider,
      name: 'E2E Provider',
      kind: 'openai',
      model: 'gpt-4o-mini',
      enabled: true,
    },
  ],
} as const;

interface SeededSupplierQuote {
  supplierId: string;
  unitPrice: number;
  currency: string;
  minimumOrderQuantity: number;
  leadTimeDays: number;
  sourceUrl: string;
}

function isExistingPlatformId(
  platforms: PlatformRepository,
  name: string,
  fallbackId: string,
): string {
  return platforms.findByName(name)?.id ?? fallbackId;
}

function deleteOwnedRows(handle: DatabaseHandle): void {
  const ids = SEED_DESKTOP_IDS;
  const statements = [
    ['opportunity_evidence', 'opportunity_id'],
    ['opportunity_scores', 'opportunity_id'],
    ['opportunities', 'id'],
    ['research_reports', 'task_id'],
    ['research_task_steps', 'task_id'],
    ['research_tasks', 'id'],
    ['skill_executions', 'session_id'],
    ['agent_tool_calls', 'session_id'],
    ['agent_messages', 'session_id'],
    ['agent_sessions', 'id'],
    ['keyword_observations', 'keyword_id'],
    ['trend_observations', 'keyword_id'],
    ['keywords', 'id'],
    ['reviews', 'id'],
    ['listing_observations', 'listing_id'],
    ['platform_listings', 'id'],
    ['supplier_quotes', 'id'],
    ['suppliers', 'id'],
    ['profit_scenarios', 'id'],
    ['evidence', 'id'],
  ] as const;

  const values = {
    opportunity_evidence: ids.opportunity,
    opportunity_scores: ids.opportunity,
    opportunities: ids.opportunity,
    research_reports: ids.task,
    research_task_steps: ids.task,
    research_tasks: ids.task,
    skill_executions: ids.session,
    agent_tool_calls: ids.session,
    agent_messages: ids.session,
    agent_sessions: ids.session,
    keyword_observations: ids.keyword,
    trend_observations: ids.keyword,
    keywords: ids.keyword,
    reviews: ids.review,
    listing_observations: ids.listing,
    platform_listings: ids.listing,
    supplier_quotes: ids.quote,
    suppliers: ids.supplier,
    profit_scenarios: ids.scenario,
    evidence: ids.evidence,
  } satisfies Record<(typeof statements)[number][0], string>;

  for (const [table, column] of statements) {
    if (table === 'reviews') {
      // The supporting review has its own id; delete both owned rows.
      handle.sqlite
        .prepare(`DELETE FROM reviews WHERE id IN (?, ?)`)
        .run(ids.review, ids.supportingReview);
      continue;
    }
    if (table === 'keyword_observations' || table === 'trend_observations') {
      // Two markets are seeded, each with its own keyword and trend points.
      handle.sqlite
        .prepare(`DELETE FROM ${table} WHERE ${column} IN (?, ?)`)
        .run(ids.keyword, ids.keywordDe);
      continue;
    }
    if (table === 'keywords') {
      handle.sqlite
        .prepare(`DELETE FROM keywords WHERE id IN (?, ?)`)
        .run(ids.keyword, ids.keywordDe);
      continue;
    }
    handle.sqlite.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(values[table]);
  }
}

function seedDatabase(handle: DatabaseHandle, reportPath: string): void {
  const platforms = new PlatformRepository(handle.db);
  const listings = new ListingRepository(handle.db);
  const opportunities = new OpportunityRepository(handle.db);
  const research = new ResearchReportRepository(handle.db);
  const jobs = new TaskJobRepository(handle.db);
  const steps = new TaskJobStepRepository(handle.db);
  const profit = new ProfitRepository(handle.db);
  const evidence = new EvidenceRepository(handle.db);
  const agents = new AgentRepository(handle.db);

  const seed = handle.sqlite.transaction(() => {
    deleteOwnedRows(handle);

    const etsy = platforms.upsert({
      id: isExistingPlatformId(platforms, 'etsy', SEED_DESKTOP_IDS.platformEtsy),
      name: 'etsy',
      displayName: 'Etsy',
      enabled: true,
      createdAt: SEED_NOW,
    });
    const temu = platforms.upsert({
      id: isExistingPlatformId(platforms, 'temu', SEED_DESKTOP_IDS.platformTemu),
      name: 'temu',
      displayName: 'Temu',
      enabled: true,
      createdAt: SEED_NOW,
    });

    evidence.insertMany([
      {
        id: SEED_DESKTOP_IDS.evidence,
        sourceType: 'marketplace',
        sourceId: 'etsy',
        sourceUrl: 'https://www.etsy.com/listing/1001',
        observedAt: SEED_NOW,
        collectedAt: SEED_NOW,
        fieldPath: 'price',
        rawValue: '$24.50',
        normalizedValue: '24.50',
        methodology: 'deterministic E2E fixture',
        confidence: 0.95,
        metadata: { connector: 'etsy', kind: 'listing' },
      },
    ]);

    const opportunity = opportunities.upsert({
      id: SEED_DESKTOP_IDS.opportunity,
      name: 'Botanical Wall Art Print Set',
      description: 'Three-print botanical set with steady demand and light competition.',
      targetMarkets: ['US'],
      platforms: ['etsy', 'temu'],
      status: 'validated',
      score: 78,
      confidence: 0.82,
      createdAt: SEED_NOW,
    });

    const scoreDimensions = [
      {
        id: 'score-e2e-demand',
        dimension: 'demand' as const,
        score: 82,
        explanation: 'Stable review growth.',
      },
      {
        id: 'score-e2e-growth',
        dimension: 'growth' as const,
        score: 71,
        explanation: 'Keyword trend is flat to positive.',
      },
      {
        id: 'score-e2e-competition',
        dimension: 'competition' as const,
        score: 68,
        explanation: 'Small seller set in the captured sample.',
      },
    ];
    for (const dimension of scoreDimensions) {
      opportunities.saveScore({
        ...dimension,
        opportunityId: opportunity.id,
        weight: 1,
        confidence: 0.8,
        evidenceIds: [SEED_DESKTOP_IDS.evidence],
        createdAt: SEED_NOW,
      });
    }
    opportunities.addEvidence({
      opportunityId: opportunity.id,
      evidenceId: SEED_DESKTOP_IDS.evidence,
      dimension: 'demand',
      weight: 0.9,
    });

    jobs.createJob({
      id: SEED_DESKTOP_IDS.task,
      kind: RESEARCH_COLLECTION_KIND,
      name: 'Botanical wall art validation',
      status: 'completed',
      payload: {
        input: {
          goal: 'Validate botanical wall art demand on Etsy and Temu',
          platforms: ['etsy', 'temu'],
          targetProfitMargin: 0.35,
          competitionPreference: 'medium',
        },
        platforms: ['etsy', 'temu'],
      },
      progress: 1,
      startedAt: fixedDaysAgo(1),
      completedAt: SEED_NOW,
      createdAt: fixedDaysAgo(2),
    });
    steps.createStep({
      id: 'step-e2e-collect',
      jobId: SEED_DESKTOP_IDS.task,
      name: 'Collect marketplace listings',
      status: 'completed',
      output: { listings: 1, platform: 'etsy' },
      startedAt: fixedDaysAgo(1),
      completedAt: fixedDaysAgo(1),
      createdAt: fixedDaysAgo(2),
    });
    steps.createStep({
      id: 'step-e2e-score',
      jobId: SEED_DESKTOP_IDS.task,
      name: 'Score opportunity',
      status: 'completed',
      output: { totalScore: 78, confidence: 0.82 },
      startedAt: fixedDaysAgo(1),
      completedAt: SEED_NOW,
      createdAt: fixedDaysAgo(1),
    });
    research.saveReport({
      id: SEED_DESKTOP_IDS.report,
      taskId: SEED_DESKTOP_IDS.task,
      opportunityIds: [opportunity.id],
      format: 'markdown',
      filePath: reportPath,
      generatedAt: SEED_NOW,
      evidenceIds: [SEED_DESKTOP_IDS.evidence],
      createdAt: SEED_NOW,
    });

    // A first-class agent session backs the research-history page. Its goal is
    // the name the E2E renames and deletes; the two messages let the selected
    // conversation render like a persisted run.
    agents.saveSession({
      id: SEED_DESKTOP_IDS.session,
      goal: 'Botanical wall art validation',
      status: 'completed',
      metadata: {},
      createdAt: fixedDaysAgo(2),
      updatedAt: SEED_NOW,
    });
    agents.saveMessage({
      id: 'message-e2e-user',
      sessionId: SEED_DESKTOP_IDS.session,
      role: 'user',
      content: 'Validate botanical wall art demand on Etsy and Temu.',
      parts: [{ type: 'text', text: 'Validate botanical wall art demand on Etsy and Temu.' }],
      createdAt: fixedDaysAgo(2),
    });
    agents.saveMessage({
      id: 'message-e2e-assistant',
      sessionId: SEED_DESKTOP_IDS.session,
      role: 'assistant',
      content: 'Seeded E2E conversation for the botanical wall art validation.',
      parts: [
        {
          type: 'text',
          text: 'Seeded E2E conversation for the botanical wall art validation.',
        },
      ],
      createdAt: fixedDaysAgo(1),
    });

    const listing = listings.upsert({
      id: SEED_DESKTOP_IDS.listing,
      platformId: etsy.id,
      externalId: 'etsy-e2e-1001',
      url: 'https://www.etsy.com/listing/1001',
      title: 'Botanical Wall Art Print Set',
      description: 'Set of three printable botanical posters for a gallery wall.',
      price: 24.5,
      currency: 'USD',
      sellerId: 'seller-e2e',
      category: 'art-prints',
      imageUrls: ['https://images.example.com/etsy/listing-1001.jpg'],
      attributes: { digital: true, pieceCount: 3 },
      firstSeenAt: fixedDaysAgo(30),
      lastSeenAt: SEED_NOW,
    });

    handle.sqlite
      .prepare(
        `INSERT OR REPLACE INTO listing_observations
           (id, listing_id, observed_at, price, currency, review_count, rating,
            sales_estimate, rank, stock_status, source_id, evidence_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'observation-e2e',
        listing.id,
        SEED_NOW,
        24.5,
        'USD',
        135,
        4.8,
        165,
        16,
        'in_stock',
        'etsy',
        SEED_DESKTOP_IDS.evidence,
        SEED_NOW,
      );

    handle.sqlite
      .prepare(
        `INSERT OR REPLACE INTO keywords
           (id, term, normalized_term, market_id, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(SEED_DESKTOP_IDS.keyword, 'botanical wall art', 'botanical wall art', 'US', SEED_NOW);

    const keywordObservation = handle.sqlite.prepare(
      `INSERT OR REPLACE INTO keyword_observations
         (id, keyword_id, observed_at, search_volume, trend_index, source_id, evidence_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const trendObservation = handle.sqlite.prepare(
      `INSERT OR REPLACE INTO trend_observations
         (id, keyword_id, period_start, period_end, value, source_id, evidence_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const [index, daysAgo] of [30, 20, 10, 0].entries()) {
      const observedAt = fixedDaysAgo(daysAgo);
      keywordObservation.run(
        `keyword-observation-e2e-${index}`,
        SEED_DESKTOP_IDS.keyword,
        observedAt,
        1200 + index * 150,
        52 + index * 3,
        'e2e-fixture',
        SEED_DESKTOP_IDS.evidence,
        SEED_NOW,
      );
      trendObservation.run(
        `trend-observation-e2e-${index}`,
        SEED_DESKTOP_IDS.keyword,
        observedAt,
        observedAt,
        48 + index * 4,
        'e2e-fixture',
        SEED_DESKTOP_IDS.evidence,
        SEED_NOW,
      );
    }

    // A second market keeps cross-market trend leakage detectable: the German
    // keyword carries two observations at different periods and values, so the
    // Trend page must show 4 observations for US and 2 for DE, never both.
    handle.sqlite
      .prepare(
        `INSERT OR REPLACE INTO keywords
           (id, term, normalized_term, market_id, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        SEED_DESKTOP_IDS.keywordDe,
        'botanische wandkunst',
        'botanische wandkunst',
        'DE',
        SEED_NOW,
      );
    for (const [index, daysAgo] of [25, 5].entries()) {
      const observedAt = fixedDaysAgo(daysAgo);
      trendObservation.run(
        `trend-observation-e2e-de-${index}`,
        SEED_DESKTOP_IDS.keywordDe,
        observedAt,
        observedAt,
        91 + index * 4,
        'e2e-fixture-de',
        SEED_DESKTOP_IDS.evidence,
        SEED_NOW,
      );
    }

    // Two grounded reviews are required for `extractReviewThemes` (minCount 2)
    // to report the "thin material" theme in customer analysis.
    const review = handle.sqlite.prepare(
      `INSERT OR REPLACE INTO reviews
         (id, listing_id, external_id, rating, content, language, country,
          created_at, collected_at, evidence_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    review.run(
      SEED_DESKTOP_IDS.review,
      listing.id,
      'etsy-e2e-review-1',
      2,
      'Thin material arrived creased; the thin material also tore while unrolling.',
      'en',
      'US',
      fixedDaysAgo(2),
      SEED_NOW,
      SEED_DESKTOP_IDS.evidence,
    );
    review.run(
      SEED_DESKTOP_IDS.supportingReview,
      listing.id,
      'etsy-e2e-review-2',
      1,
      'The thin material ripped on the first day and the thin material feels cheap.',
      'en',
      'US',
      fixedDaysAgo(1),
      SEED_NOW,
      SEED_DESKTOP_IDS.evidence,
    );

    const quote: SeededSupplierQuote = {
      supplierId: 'supplier-e2e',
      unitPrice: 4.25,
      currency: 'USD',
      minimumOrderQuantity: 25,
      leadTimeDays: 9,
      sourceUrl: 'https://suppliers.example.com/supplier-e2e/quote-1',
    };
    profit.upsertSupplier({
      id: SEED_DESKTOP_IDS.supplier,
      name: 'E2E Print Supplier',
      platform: 'alibaba',
      url: 'https://suppliers.example.com/supplier-e2e',
      country: 'CN',
      contact: 'sales@supplier-e2e.example',
      minimumOrderQuantity: 25,
      leadTimeDays: 9,
      verificationStatus: 'verified',
      verifiedAt: SEED_NOW,
      metadata: { material: 'paper' },
      createdAt: SEED_NOW,
    });
    profit.upsertQuote({
      id: SEED_DESKTOP_IDS.quote,
      supplierId: quote.supplierId,
      unitPrice: quote.unitPrice,
      currency: quote.currency,
      minimumOrderQuantity: quote.minimumOrderQuantity,
      leadTimeDays: quote.leadTimeDays,
      sourceUrl: quote.sourceUrl,
      verifiedAt: SEED_NOW,
      evidenceId: SEED_DESKTOP_IDS.evidence,
      createdAt: SEED_NOW,
    });

    const profitInput = {
      sellingPrice: 24.5,
      quantity: 100,
      costs: {
        productId: 'product-e2e',
        purchaseCost: 4.25,
        productionCost: 0,
        packagingCost: 0.75,
        inboundShipping: 0.6,
        outboundShipping: 1.1,
        platformFees: 0,
        paymentFees: 0,
        advertisingCost: 2.5,
        refundAllowance: 0.5,
        taxCost: 1.2,
        otherCosts: 0.3,
        currency: 'USD',
      },
      feeRule: {
        platform: 'etsy',
        market: 'US',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        transactionFeeRate: 0.065,
        paymentFeeRate: 0.03,
        fixedPaymentFee: 0.25,
        listingFee: 0.2,
        sourceUrl: 'https://www.etsy.com/legal/fees/',
        verifiedAt: SEED_NOW,
      },
    } as const;

    profit.saveScenario({
      id: SEED_DESKTOP_IDS.scenario,
      name: 'Botanical print unit economics',
      input: profitInput,
      result: calculateProfit(profitInput),
      createdAt: SEED_NOW,
    });

    return { etsy, temu };
  });

  seed();
}

/** Prepare `<userDataDir>` and return everything a Playwright spec needs. */
export async function seedDesktopUserData(userDataDir: string): Promise<SeedDesktopResult> {
  const absoluteUserDataDir = resolve(userDataDir);
  const databaseDir = join(absoluteUserDataDir, 'database');
  const reportsDir = join(absoluteUserDataDir, 'files', 'reports');
  const databasePath = join(databaseDir, 'product-intelligence.sqlite');
  const reportPath = join(reportsDir, `${SEED_DESKTOP_IDS.report}.md`);

  await mkdir(databaseDir, { recursive: true });
  await mkdir(reportsDir, { recursive: true });
  await writeFile(reportPath, REPORT_MARKDOWN, 'utf8');

  const handle = createDatabase({
    path: databasePath,
    runMigrations: true,
    migrationsFolder: TEST_MIGRATIONS_FOLDER,
  });
  try {
    seedDatabase(handle, reportPath);
  } finally {
    handle.close();
  }

  await writeFile(
    join(absoluteUserDataDir, 'ai-providers.json'),
    `${JSON.stringify(AI_PROVIDERS_DOCUMENT, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600 },
  );

  return {
    userDataDir: absoluteUserDataDir,
    databasePath,
    reportPath,
    ids: {
      task: SEED_DESKTOP_IDS.task,
      report: SEED_DESKTOP_IDS.report,
      opportunity: SEED_DESKTOP_IDS.opportunity,
      evidence: SEED_DESKTOP_IDS.evidence,
      supplier: SEED_DESKTOP_IDS.supplier,
      quote: SEED_DESKTOP_IDS.quote,
      scenario: SEED_DESKTOP_IDS.scenario,
      keyword: SEED_DESKTOP_IDS.keyword,
      keywordDe: SEED_DESKTOP_IDS.keywordDe,
      listing: SEED_DESKTOP_IDS.listing,
      provider: SEED_DESKTOP_IDS.provider,
      session: SEED_DESKTOP_IDS.session,
    },
  };
}

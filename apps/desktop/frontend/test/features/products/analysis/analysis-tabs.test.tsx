import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../../src/i18n';
import { CompetitionTab } from '../../../../src/features/products/analysis/competition-tab';
import { CustomerTab } from '../../../../src/features/products/analysis/customer-tab';
import { DemandTab } from '../../../../src/features/products/analysis/demand-tab';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));
vi.mock('../../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../../../src/lib/ipc', () => ({ invokeIpc: vi.fn() }));
vi.mock('../../../../src/lib/api-client', async () => {
  const ipc = await import('../../../../src/lib/ipc');
  const invoke = (ipc as { invokeIpc?: (channel: string, ...args: unknown[]) => unknown })
    .invokeIpc;
  const createProxy = (path: string[] = []): unknown =>
    new Proxy(() => undefined, {
      get(_target, property) {
        if (typeof property !== 'string' || property === 'then') return undefined;
        return createProxy([...path, property]);
      },
      apply(_target, _thisArg, args: unknown[]) {
        return invoke?.(path.join('.'), ...args);
      },
    });
  return { apiClient: createProxy() };
});

const PERIOD = { start: '2026-09-01T00:00:00.000Z', end: '2026-12-01T00:00:00.000Z' };

function mockDemand(data: unknown) {
  useIpcQueryMock.mockReturnValue({ data, isLoading: false, error: null });
}

afterEach(() => {
  useIpcQueryMock.mockReset();
});

describe('DemandTab', () => {
  it('renders insufficient data warnings instead of zero metrics', () => {
    mockDemand({
      status: 'insufficient_data',
      marketId: 'US',
      period: PERIOD,
      trendPoints: [],
      warnings: ['product.keywordsMissing'],
      evidenceIds: [],
    });
    render(
      <I18nProvider initialLocale="en">
        <DemandTab productId="p1" marketId="US" period={PERIOD} />
      </I18nProvider>,
    );
    expect(
      screen.getByText('Confirm product keywords to enable demand analysis'),
    ).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('omits warnings that belong to other tabs', () => {
    mockDemand({
      status: 'insufficient_data',
      marketId: 'US',
      period: PERIOD,
      trendPoints: [],
      warnings: ['product.keywordsMissing', 'product.competitorsMissing'],
      evidenceIds: [],
    });
    render(
      <I18nProvider initialLocale="en">
        <DemandTab productId="p1" marketId="US" period={PERIOD} />
      </I18nProvider>,
    );
    expect(
      screen.getByText('Confirm product keywords to enable demand analysis'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Confirm competitor listings to enable competition analysis'),
    ).not.toBeInTheDocument();
  });

  it('falls back to the raw code for an unknown warning', () => {
    mockDemand({
      status: 'insufficient_data',
      marketId: 'US',
      period: PERIOD,
      trendPoints: [],
      warnings: ['product.futureWarning'],
      evidenceIds: [],
    });
    render(
      <I18nProvider initialLocale="en">
        <DemandTab productId="p1" marketId="US" period={PERIOD} />
      </I18nProvider>,
    );
    expect(screen.getByText('product.futureWarning')).toBeInTheDocument();
  });

  it('renders observation-backed trend metrics and their warnings', () => {
    mockDemand({
      status: 'partial',
      marketId: 'US',
      period: PERIOD,
      observedTrend: {
        status: 'ok',
        observationPoints: 2,
        reviewVelocity: {
          value: 5,
          confidence: 1,
          evidenceIds: ['ev-o1', 'ev-o2'],
          method: 'listing_observation_proxy',
        },
        reviewGrowthRate: {
          value: 0.5,
          confidence: 1,
          evidenceIds: ['ev-o1', 'ev-o2'],
          method: 'listing_observation_proxy',
        },
        warnings: ['observed-trend warning'],
        evidenceIds: ['ev-o1', 'ev-o2'],
      },
      trendPoints: [],
      warnings: ['product.keywordsMissing'],
      evidenceIds: ['ev-o1', 'ev-o2'],
    });
    render(
      <I18nProvider initialLocale="en">
        <DemandTab productId="p1" marketId="US" period={PERIOD} />
      </I18nProvider>,
    );
    expect(
      screen.getByRole('heading', { name: 'Observed growth (review proxy)' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Observation points: 2')).toBeInTheDocument();
    expect(screen.getByText('Review velocity: 5 / day')).toBeInTheDocument();
    expect(screen.getByText('Review growth rate: 0.5')).toBeInTheDocument();
    expect(screen.getByText('observed-trend warning')).toBeInTheDocument();
  });

  it('renders one evidence button for all analysis evidence ids and opens the drawer list', async () => {
    const user = userEvent.setup();
    const data = {
      status: 'partial',
      marketId: 'US',
      period: PERIOD,
      trendPoints: [],
      warnings: [],
      evidenceIds: ['ev-1', 'ev-2'],
    };
    useIpcQueryMock.mockImplementation((channel: string, input?: { evidenceId?: string }) =>
      channel === 'evidence.get'
        ? {
            data: {
              id: input?.evidenceId ?? 'ev-1',
              sourceType: 'marketplace',
              sourceId: 'listing-1',
              collectedAt: '2026-12-01T00:00:00.000Z',
              fieldPath: 'listing.price',
              metadata: {},
            },
            isLoading: false,
            error: null,
          }
        : { data, isLoading: false, error: null },
    );
    render(
      <I18nProvider initialLocale="en">
        <DemandTab productId="p1" marketId="US" period={PERIOD} />
      </I18nProvider>,
    );

    const buttons = screen.getAllByRole('button', { name: 'Evidence' });
    expect(buttons).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /View evidence/ })).not.toBeInTheDocument();

    await user.click(buttons[0]!);
    expect(screen.getByRole('list', { name: 'Evidence list' })).toBeInTheDocument();
    expect(screen.getAllByText('ev-1').length).toBeGreaterThan(0);
    expect(screen.getAllByText('ev-2').length).toBeGreaterThan(0);
    expect(useIpcQueryMock).toHaveBeenCalledWith('evidence.get', { evidenceId: 'ev-1' });
  });

  it('localizes known warnings inside the Chinese UI', () => {
    mockDemand({
      status: 'insufficient_data',
      marketId: 'US',
      period: PERIOD,
      trendPoints: [],
      warnings: ['product.keywordsMissing'],
      evidenceIds: [],
    });
    render(
      <I18nProvider initialLocale="zh-CN">
        <DemandTab productId="p1" marketId="US" period={PERIOD} />
      </I18nProvider>,
    );
    expect(screen.getByText('确认产品关键词后才能进行需求分析')).toBeInTheDocument();
  });
});

describe('CompetitionTab', () => {
  it('renders the missing-competitor warning instead of zero metrics', () => {
    mockDemand({
      status: 'insufficient_data',
      marketId: 'US',
      competitorSource: 'none',
      competitorCount: 0,
      topProducts: [],
      topSellers: [],
      differentiationOpportunities: [],
      confidence: 0,
      warnings: ['product.competitorsMissing'],
      evidenceIds: [],
    });
    render(
      <I18nProvider initialLocale="en">
        <CompetitionTab productId="p1" marketId="US" />
      </I18nProvider>,
    );
    expect(
      screen.getByText('Confirm competitor listings to enable competition analysis'),
    ).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
    expect(screen.queryByText(/Evidence source/)).not.toBeInTheDocument();
  });
});

describe('CustomerTab', () => {
  it('renders the missing-review warning instead of an empty persona', () => {
    mockDemand({
      status: 'insufficient_data',
      marketId: 'US',
      segments: [],
      painPoints: [],
      motivations: [],
      confidence: 0,
      warnings: ['product.reviewsMissing', 'product.reviewsWithoutEvidence'],
      evidenceIds: [],
    });
    render(
      <I18nProvider initialLocale="en">
        <CustomerTab productId="p1" marketId="US" />
      </I18nProvider>,
    );
    expect(screen.getByText('Collect own reviews to enable customer analysis')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Some reviews carry no evidence id and cannot ground a theme; they were excluded.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('renders evidence source, reviewer countries and separate social themes', () => {
    mockDemand({
      status: 'partial',
      marketId: 'US',
      segments: [{ name: 'Review-driven customer segment' }],
      painPoints: [],
      motivations: [],
      countryDistribution: [{ country: 'GB', count: 2, evidenceIds: ['ev-1', 'ev-2'] }],
      socialThemes: [{ theme: 'cozy gift', count: 2, evidenceIds: ['ev-c1', 'ev-c2'] }],
      evidenceSource: 'competitor_reviews',
      confidence: 0.5,
      warnings: ['product.customerCompetitorCohort', 'product.socialCommentsIncluded'],
      evidenceIds: ['ev-1', 'ev-2', 'ev-c1', 'ev-c2'],
    });
    render(
      <I18nProvider initialLocale="en">
        <CustomerTab productId="p1" marketId="US" />
      </I18nProvider>,
    );
    expect(screen.getByText(/Competitor reviews \(separate cohort\)/)).toBeInTheDocument();
    expect(screen.getByText('Reviewer country distribution')).toBeInTheDocument();
    expect(screen.getByText('GB')).toBeInTheDocument();
    expect(screen.getByText('2 reviews')).toBeInTheDocument();
    expect(screen.getByText('Social comment themes')).toBeInTheDocument();
    expect(screen.getByText('cozy gift')).toBeInTheDocument();
    expect(
      screen.getByText(/customer analysis uses confirmed competitor reviews as a separate cohort/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Social comment themes were included as a separate source/),
    ).toBeInTheDocument();
  });

  it('shows the empty country state and tolerates missing new fields', () => {
    mockDemand({
      status: 'partial',
      marketId: 'US',
      segments: [{ name: 'Review-driven sample' }],
      painPoints: [],
      motivations: [],
      evidenceSource: 'own_reviews',
      confidence: 0.5,
      warnings: [],
      evidenceIds: [],
    });
    render(
      <I18nProvider initialLocale="en">
        <CustomerTab productId="p1" marketId="US" />
      </I18nProvider>,
    );
    expect(
      screen.getByText('No country distribution yet (reviews carry no country information)'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Social comment themes')).not.toBeInTheDocument();
  });
});

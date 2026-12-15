import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../i18n';
import { CompetitionTab } from './competition-tab';
import { CustomerTab } from './customer-tab';
import { DemandTab } from './demand-tab';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));
vi.mock('../../../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../../lib/ipc', () => ({ invokeIpc: vi.fn() }));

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
});

import type { TrendObservation } from '@openscout/contracts';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import {
  MARKET_OPTIONS,
  MarketSelector,
  MarketWarnings,
  buildTrendSeries,
  formatConfidence,
  formatCount,
  formatObservedPeriod,
  formatPrice,
  marketCurrency,
  marketName,
  normalizeMarketError,
} from '../../../src/features/market/market-charts';

const OBSERVATIONS: readonly TrendObservation[] = [
  {
    id: 'obs-1',
    keywordId: 'kw-b',
    periodStart: '2026-02-01T00:00:00.000Z',
    periodEnd: '2026-02-28T23:59:59.000Z',
    value: 20,
    sourceId: 'source-1',
  },
  {
    id: 'obs-2',
    keywordId: 'kw-a',
    periodStart: '2026-01-01T00:00:00.000Z',
    periodEnd: '2026-01-31T23:59:59.000Z',
    value: 5,
    sourceId: 'source-1',
  },
  {
    id: 'obs-3',
    keywordId: 'kw-a',
    periodStart: '2026-02-01T00:00:00.000Z',
    periodEnd: '2026-02-28T23:59:59.000Z',
    value: 12,
    sourceId: 'source-1',
  },
  {
    id: 'obs-4',
    keywordId: 'kw-a',
    periodStart: '2026-02-01T00:00:00.000Z',
    periodEnd: '2026-02-28T23:59:59.000Z',
    value: 14,
    sourceId: 'source-2',
  },
];

describe('MarketSelector', () => {
  it('shows the selected market on a combobox and emits the chosen country code', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <I18nProvider initialLocale="en">
        <MarketSelector value="US" onChange={onChange} />
      </I18nProvider>,
    );

    const trigger = screen.getByRole('combobox', { name: /^Select market/ });
    expect(trigger).toHaveTextContent('US — United States');
    expect(screen.queryByRole('group')).not.toBeInTheDocument();

    await user.click(trigger);
    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(7);
    expect(screen.getByRole('option', { name: 'US — United States' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    await user.click(screen.getByRole('option', { name: 'UK — United Kingdom' }));
    expect(onChange).toHaveBeenCalledWith('UK');
  });

  it('localizes the selector label while keeping market names', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="zh-CN">
        <MarketSelector value="US" onChange={vi.fn()} />
      </I18nProvider>,
    );

    const trigger = screen.getByRole('combobox', { name: /^选择市场/ });
    expect(trigger).toHaveTextContent('US — United States');

    await user.click(trigger);
    expect(await screen.findByRole('option', { name: 'DE — Germany' })).toBeInTheDocument();
  });
});

describe('MarketWarnings', () => {
  const CUSTOMER_WARNINGS = [
    {
      code: 'customer.reviewerDistribution',
      message: 'Raw backend reviewer distribution message.',
    },
    {
      code: 'customer.countryDistributionUnavailable',
      message: 'Raw backend country distribution unavailable message.',
    },
  ] as const;

  it('resolves customer warning codes to localized text in Chinese', () => {
    render(
      <I18nProvider initialLocale="zh-CN">
        <MarketWarnings warnings={CUSTOMER_WARNINGS} />
      </I18nProvider>,
    );

    expect(
      screen.getByText('国家分布描述的是留下已持久化评论的评论者，而非该市场的全部买家。'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        '已有持久化评论，但没有任何评论带有可规范化的国家字段；国家分布保持不可用。',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Raw backend reviewer distribution message.'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('Raw backend country distribution unavailable message.'),
    ).not.toBeInTheDocument();
  });

  it('resolves customer warning codes to localized text in English', () => {
    render(
      <I18nProvider initialLocale="en">
        <MarketWarnings warnings={CUSTOMER_WARNINGS} />
      </I18nProvider>,
    );

    expect(
      screen.getByText(
        'Country distribution describes reviewers who left persisted reviews, not all buyers of the market.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Reviews are persisted but none carry a normalizable country field; country distribution stays unavailable.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Raw backend reviewer distribution message.'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('Raw backend country distribution unavailable message.'),
    ).not.toBeInTheDocument();
  });
});

describe('buildTrendSeries', () => {
  it('keeps separate per-source series for the same keyword and period', () => {
    const series = buildTrendSeries(OBSERVATIONS);

    expect(series.observationCount).toBe(4);
    expect(series.keywords).toEqual([
      {
        id: 'kw-a:source-1',
        dataKey: 'keyword_0',
        label: 'Keyword kw-a · source-1',
        color: 'var(--chart-1)',
      },
      {
        id: 'kw-a:source-2',
        dataKey: 'keyword_1',
        label: 'Keyword kw-a · source-2',
        color: 'var(--chart-2)',
      },
      {
        id: 'kw-b:source-1',
        dataKey: 'keyword_2',
        label: 'Keyword kw-b · source-1',
        color: 'var(--chart-3)',
      },
    ]);
    expect(series.points).toEqual([
      { period: '2026-01-01T00:00:00.000Z', keyword_0: 5 },
      {
        period: '2026-02-01T00:00:00.000Z',
        keyword_0: 12,
        keyword_1: 14,
        keyword_2: 20,
      },
    ]);
  });

  it('keeps the latest duplicate within the same keyword and source', () => {
    const series = buildTrendSeries([
      OBSERVATIONS[2]!,
      {
        ...OBSERVATIONS[2]!,
        id: 'obs-5',
        value: 13,
      },
    ]);

    expect(series.observationCount).toBe(1);
    expect(series.points).toEqual([{ period: '2026-02-01T00:00:00.000Z', keyword_0: 13 }]);
  });

  it('does not fill a missing period with zero or an inferred value', () => {
    const series = buildTrendSeries(OBSERVATIONS);
    const january = series.points[0];

    expect(january).toBeDefined();
    expect(january).not.toHaveProperty('keyword_1');
    expect(january).not.toHaveProperty('keyword_2');
  });

  it('returns an empty series for no observations', () => {
    expect(buildTrendSeries([])).toEqual({ points: [], keywords: [], observationCount: 0 });
  });
});

describe('market formatting helpers', () => {
  it('formats counts, confidence, prices and periods from supplied values', () => {
    expect(formatCount(1234)).toBe('1,234');
    expect(formatConfidence(0.7)).toBe('70%');
    expect(formatPrice(19.99, 'USD')).toBe('$19.99');
    expect(formatPrice(19.99)).toBe('19.99');
    expect(formatObservedPeriod('2026-02-01T00:00:00.000Z')).toBe('Feb 2026');
    expect(formatObservedPeriod('2026-02-01T00:00:00.000Z', 'zh-CN')).toBe('2026年2月');
    expect(formatObservedPeriod('not-a-date')).toBe('not-a-date');
  });

  it('maps selector metadata without inventing market data', () => {
    expect(marketName('UK')).toBe('United Kingdom');
    expect(marketName('ZZ')).toBe('ZZ');
    expect(marketCurrency('AU')).toBe('AUD');
    expect(MARKET_OPTIONS).toContainEqual({ id: 'SG', name: 'Singapore', currency: 'SGD' });
    expect(marketCurrency('SG')).toBe('SGD');
    expect(marketCurrency('ZZ')).toBeUndefined();
  });

  it('normalizes IPC errors while preserving code and message', () => {
    expect(normalizeMarketError(null)).toBeNull();
    expect(normalizeMarketError({ code: 'NOT_IMPLEMENTED', message: 'Not wired.' })).toEqual({
      code: 'NOT_IMPLEMENTED',
      message: 'Not wired.',
    });
    expect(normalizeMarketError({})).toEqual({
      message: 'The market data could not be loaded.',
    });
  });
});

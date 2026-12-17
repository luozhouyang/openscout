import type { TrendMarketView, TrendSourceDescriptor } from '@openscout/contracts';
import { render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { TrendAnalysis } from '../../../src/features/market/trend-analysis';

const VIEW: TrendMarketView = {
  status: 'ok',
  marketId: 'US',
  series: [
    {
      keywordId: 'kw-mug',
      keyword: 'ceramic mug',
      sourceId: 'manual',
      sourceType: 'user_provided',
      unit: 'trendIndex',
      points: [
        { at: '2026-01-01T00:00:00.000Z', endAt: '2026-01-07T00:00:00.000Z', value: 40 },
        { at: '2026-02-01T00:00:00.000Z', endAt: '2026-02-07T00:00:00.000Z', value: 80 },
      ],
    },
    {
      keywordId: 'kw-mug',
      keyword: 'ceramic mug',
      sourceId: 'third_party_csv',
      sourceType: 'third_party',
      unit: 'searchVolume',
      points: [
        { at: '2026-01-01T00:00:00.000Z', value: 1200 },
        { at: '2026-02-01T00:00:00.000Z', value: 1500 },
      ],
    },
  ],
  sources: [
    {
      sourceId: 'manual',
      sourceType: 'user_provided',
      units: ['trendIndex'],
      keywordCount: 1,
      pointCount: 2,
      earliestAt: '2026-01-01T00:00:00.000Z',
      latestAt: '2026-02-01T00:00:00.000Z',
    },
    {
      sourceId: 'third_party_csv',
      sourceType: 'third_party',
      units: ['searchVolume'],
      keywordCount: 1,
      pointCount: 2,
      earliestAt: '2026-01-01T00:00:00.000Z',
      latestAt: '2026-02-01T00:00:00.000Z',
    },
  ],
  consensus: [
    {
      keywordId: 'kw-mug',
      keyword: 'ceramic mug',
      direction: 'mixed',
      agreement: 'insufficient_data',
      sourceCount: 2,
      signals: [
        {
          sourceId: 'manual',
          sourceType: 'user_provided',
          unit: 'trendIndex',
          direction: 'rising',
          pointCount: 2,
          latestAt: '2026-02-01T00:00:00.000Z',
          evidenceIds: ['ev-1'],
        },
        {
          sourceId: 'third_party_csv',
          sourceType: 'third_party',
          unit: 'searchVolume',
          direction: 'declining',
          pointCount: 2,
          latestAt: '2026-02-01T00:00:00.000Z',
          evidenceIds: ['ev-2'],
        },
      ],
      warnings: ['source units disagree; confidence is limited'],
      evidenceIds: ['ev-1', 'ev-2'],
    },
  ],
  coverage: {
    keywordCount: 1,
    seriesCount: 2,
    pointCount: 4,
    earliestAt: '2026-01-01T00:00:00.000Z',
    latestAt: '2026-02-01T00:00:00.000Z',
  },
  warnings: [],
};

const SOURCES: TrendSourceDescriptor[] = [
  {
    id: 'manual',
    label: 'Manual import',
    kind: 'import',
    subjectKinds: ['keyword'],
    capabilities: { search: false, history: true, refresh: false },
    authRequired: false,
    units: ['searchVolume', 'trendIndex'],
    status: 'available',
  },
];

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

describe('TrendAnalysis', () => {
  it('shows an empty state and the import panel when no view exists', () => {
    renderEn(<TrendAnalysis />);

    expect(screen.getByText('No trend observations yet')).toBeInTheDocument();
    expect(screen.getByText('Import trend data')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Keyword trend line chart' })).not.toBeInTheDocument();
  });

  it('shows an empty state and draws no line for an empty view', () => {
    renderEn(
      <TrendAnalysis
        view={{
          ...VIEW,
          status: 'insufficient_data',
          series: [],
          sources: [],
          consensus: [],
        }}
      />,
    );

    expect(screen.getByText('No trend observations yet')).toBeInTheDocument();
    expect(screen.getByText('Import trend data')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Keyword trend line chart' })).not.toBeInTheDocument();
  });

  it('renders source badges and consensus cards for a populated view', () => {
    renderEn(<TrendAnalysis view={VIEW} sources={SOURCES} />);

    expect(screen.getByText('manual · trendIndex · 2')).toBeInTheDocument();
    expect(screen.getByText('third_party_csv · searchVolume · 2')).toBeInTheDocument();
    expect(screen.getByText('Manual import · available')).toBeInTheDocument();
    expect(screen.getByText('insufficient_data · mixed')).toBeInTheDocument();
    expect(screen.getByText('manual trendIndex: rising (2)')).toBeInTheDocument();
    expect(screen.getByText('third_party_csv searchVolume: declining (2)')).toBeInTheDocument();
    expect(screen.getByText('source units disagree; confidence is limited')).toBeInTheDocument();
  });

  it('renders units in separate cards and draws no synthetic line for mixed/insufficient_data', () => {
    renderEn(<TrendAnalysis view={VIEW} />);

    expect(screen.getByText('Relative trend index')).toBeInTheDocument();
    expect(screen.getByText('Search volume (absolute)')).toBeInTheDocument();
    expect(screen.getAllByRole('img', { name: 'Keyword trend line chart' })).toHaveLength(2);
  });

  it('renders warnings when present and source catalog badges in the empty state', () => {
    renderEn(
      <TrendAnalysis
        view={{
          ...VIEW,
          status: 'insufficient_data',
          series: [],
          sources: [],
          consensus: [],
          warnings: ['coverage_mismatch:kw-mug'],
        }}
        sources={SOURCES}
      />,
    );

    expect(screen.getByText('coverage_mismatch:kw-mug')).toBeInTheDocument();
    expect(screen.getByText('Manual import · available')).toBeInTheDocument();
    expect(screen.getByText('No trend observations yet')).toBeInTheDocument();
  });

  it('renders view warnings for a populated view', () => {
    renderEn(<TrendAnalysis view={{ ...VIEW, warnings: ['coverage_mismatch:kw-mug'] }} />);

    expect(screen.getByText('coverage_mismatch:kw-mug')).toBeInTheDocument();
  });

  it('keeps per-source series separate for the same keyword, unit and periods', () => {
    renderEn(
      <TrendAnalysis
        view={{
          ...VIEW,
          series: [
            {
              keywordId: 'kw-mug',
              keyword: 'ceramic mug',
              sourceId: 'manual',
              sourceType: 'user_provided',
              unit: 'trendIndex',
              points: [
                { at: '2026-01-01T00:00:00.000Z', value: 40 },
                { at: '2026-02-01T00:00:00.000Z', value: 80 },
              ],
            },
            {
              keywordId: 'kw-mug',
              keyword: 'ceramic mug',
              sourceId: 'third_party_csv',
              sourceType: 'third_party',
              unit: 'trendIndex',
              points: [
                { at: '2026-01-01T00:00:00.000Z', value: 30 },
                { at: '2026-02-01T00:00:00.000Z', value: 70 },
              ],
            },
          ],
          sources: [
            {
              sourceId: 'manual',
              sourceType: 'user_provided',
              units: ['trendIndex'],
              keywordCount: 1,
              pointCount: 2,
              earliestAt: '2026-01-01T00:00:00.000Z',
              latestAt: '2026-02-01T00:00:00.000Z',
            },
            {
              sourceId: 'third_party_csv',
              sourceType: 'third_party',
              units: ['trendIndex'],
              keywordCount: 1,
              pointCount: 2,
              earliestAt: '2026-01-01T00:00:00.000Z',
              latestAt: '2026-02-01T00:00:00.000Z',
            },
          ],
          consensus: [],
        }}
      />,
    );

    expect(screen.getAllByRole('img', { name: 'Keyword trend line chart' })).toHaveLength(1);
    expect(screen.getByText('ceramic mug · manual')).toBeInTheDocument();
    expect(screen.getByText('ceramic mug · third_party_csv')).toBeInTheDocument();
    expect(
      screen.getByText(
        '4 observations across 2 keywords. Periods without an observation are left blank; no values are interpolated.',
      ),
    ).toBeInTheDocument();
  });

  it('renders loading and error states honestly', () => {
    const { rerender } = renderEn(<TrendAnalysis isLoading />);
    expect(screen.getByText('Loading trend observations…')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <TrendAnalysis
          error={{ code: 'NOT_IMPLEMENTED', message: 'Trend analysis is not available yet.' }}
        />
      </I18nProvider>,
    );
    expect(screen.getByText('Trend analysis is not available yet')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Keyword trend line chart' })).not.toBeInTheDocument();
  });
});

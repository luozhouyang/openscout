import type { MarketOverview as MarketOverviewData } from '@openscout/contracts';
import { render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { MarketOverview } from '../../../src/features/market/market-overview';

const OVERVIEW: MarketOverviewData = {
  market: {
    id: 'market-us',
    countryCode: 'US',
    name: 'United States',
    currency: 'USD',
  },
  available: true,
  listingCount: 1234,
  sellerCount: 56,
  keywordCount: 78,
  averagePrice: 19.99,
  confidence: 0.72,
  warnings: [],
};

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

describe('MarketOverview', () => {
  it('renders the supplied market metrics', () => {
    renderEn(<MarketOverview overview={OVERVIEW} />);

    expect(screen.getByRole('heading', { name: 'Listings' })).toBeInTheDocument();
    expect(screen.getByText('1,234')).toBeInTheDocument();
    expect(screen.getByText('56')).toBeInTheDocument();
    expect(screen.getByText('78')).toBeInTheDocument();
    expect(screen.getByText('$19.99')).toBeInTheDocument();
    expect(screen.getByText('72%')).toBeInTheDocument();
    expect(screen.getByText('United States (US)')).toBeInTheDocument();
  });

  it('never renders a zero for missing sales metrics', () => {
    renderEn(<MarketOverview overview={OVERVIEW} />);

    expect(screen.getByText('Estimated sales unavailable')).toBeInTheDocument();
    expect(
      screen.getByText(/does not expose sales estimates; no zero is inferred/),
    ).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('keeps the sales caveat in Chinese', () => {
    render(
      <I18nProvider initialLocale="zh-CN">
        <MarketOverview overview={OVERVIEW} />
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { name: '刊登数' })).toBeInTheDocument();
    expect(screen.getByText('预估销量不可用')).toBeInTheDocument();
    expect(screen.getByText(/不会推断为零/)).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('labels a missing average price as unavailable instead of zero', () => {
    const { averagePrice: _averagePrice, ...withoutPrice } = OVERVIEW;
    renderEn(<MarketOverview overview={withoutPrice} />);

    expect(screen.getByText('Price unavailable')).toBeInTheDocument();
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('shows warnings and source caveats', () => {
    renderEn(
      <MarketOverview
        overview={{
          ...OVERVIEW,
          warnings: [{ code: 'test.unknownWarning', message: 'Only 12 listings were collected.' }],
        }}
      />,
    );

    expect(screen.getByText('Only 12 listings were collected.')).toBeInTheDocument();
    expect(screen.getByText(/Counts reflect collected listings/)).toBeInTheDocument();
  });

  it('localizes known warning codes inside the Chinese UI', () => {
    render(
      <I18nProvider initialLocale="zh-CN">
        <MarketOverview
          overview={{
            ...OVERVIEW,
            warnings: [
              {
                code: 'localCorpus',
                message:
                  'Listing and seller counts come from listings persisted in the local database.',
              },
            ],
          }}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByText('刊登与卖家计数来自本地数据库中的已采集刊登，而非平台全量数据。'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/persisted in the local database/)).not.toBeInTheDocument();
  });

  it('does not present unconfirmed counts as zero when data is unavailable', () => {
    renderEn(
      <MarketOverview
        overview={{
          ...OVERVIEW,
          available: false,
          listingCount: 0,
          sellerCount: 0,
          keywordCount: 0,
          averagePrice: undefined,
          warnings: [],
        }}
      />,
    );

    expect(screen.getByText('Market data unavailable')).toBeInTheDocument();
    expect(screen.getAllByText('Unavailable')).toHaveLength(4);
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('hints at the SG/SGD market when no local listing matches the currency', () => {
    const unavailable = {
      ...OVERVIEW,
      available: false,
      listingCount: 0,
      sellerCount: 0,
      keywordCount: 0,
      averagePrice: undefined,
      warnings: [],
    };
    const { unmount } = renderEn(<MarketOverview overview={unavailable} />);
    expect(
      screen.getByText(
        "No local listings match this market's currency. If you collected Etsy Singapore, switch to SG/SGD.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/\$0\.00/)).not.toBeInTheDocument();
    unmount();

    render(
      <I18nProvider initialLocale="zh-CN">
        <MarketOverview overview={unavailable} />
      </I18nProvider>,
    );
    expect(
      screen.getByText(
        '当前市场没有对应币种的本地 Listing。若采集的是 Etsy Singapore，请切换到 SG/SGD。',
      ),
    ).toBeInTheDocument();
  });

  it('renders loading, empty and error states honestly', () => {
    const { rerender } = renderEn(<MarketOverview isLoading />);
    expect(screen.getByText('Loading market overview…')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <MarketOverview />
      </I18nProvider>,
    );
    expect(screen.getByText('No market overview yet')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <MarketOverview
          error={{ code: 'NOT_IMPLEMENTED', message: 'Market overview is not available yet.' }}
        />
      </I18nProvider>,
    );
    expect(screen.getByText('Market overview is not available yet')).toBeInTheDocument();
    expect(screen.getByText('Market overview is not available yet.')).toBeInTheDocument();
  });
});

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  Evidence,
  Opportunity,
  OpportunityDetail,
  OpportunityScore,
} from '@openscout/contracts';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { OpportunityExplorerPage } from '../../../src/routes/discovery/opportunities';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  isIpcClientError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
}));
vi.mock('../../../src/lib/api-client', async () => {
  const ipc = await import('../../../src/lib/ipc');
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

interface QueryResult {
  data: unknown;
  isLoading: boolean;
  error: unknown;
  refetch?: ReturnType<typeof vi.fn>;
}

const IDLE: QueryResult = { data: undefined, isLoading: false, error: null };

function mockQueries(results: { list: QueryResult; detail?: QueryResult; evidence?: QueryResult }) {
  useIpcQueryMock.mockImplementation((channel: string) => {
    if (channel === 'opportunities.list') {
      return results.list;
    }
    if (channel === 'opportunities.get') {
      return results.detail ?? IDLE;
    }
    if (channel === 'evidence.get') {
      return results.evidence ?? IDLE;
    }
    throw new Error(`Unexpected IPC channel ${channel}`);
  });
}

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

function withEn(ui: ReactElement) {
  return <I18nProvider initialLocale="en">{ui}</I18nProvider>;
}

const OPPORTUNITY: Opportunity = {
  id: 'opp-1',
  name: 'Portable blender',
  description: 'A rechargeable blender for travel.',
  targetMarkets: ['US'],
  platforms: ['etsy'],
  status: 'scored',
  score: 82,
  confidence: 0.8,
  createdAt: '2026-12-01T10:00:00.000Z',
};

const SECOND: Opportunity = {
  ...OPPORTUNITY,
  id: 'opp-2',
  name: 'Low score idea',
  platforms: ['temu'],
  score: 20,
  confidence: 0.3,
};

const SCORE: OpportunityScore = {
  opportunityId: 'opp-1',
  totalScore: 82,
  dimensions: { demand: 80, growth: 70, competition: 60, profitability: 90 },
  evidenceConfidence: 0.72,
  missingData: ['entryFeasibility'],
  scoreVersion: 'opportunity-v1',
  coverage: 0.8,
  status: 'scored',
};

const DETAIL: OpportunityDetail = {
  opportunity: OPPORTUNITY,
  score: SCORE,
  linkedProductIds: [],
  evidence: [
    { opportunityId: 'opp-1', evidenceId: 'ev-1', dimension: 'demand', weight: 0.8 },
    { opportunityId: 'opp-1', evidenceId: 'ev-2', dimension: 'demand', weight: 0.4 },
  ],
};

const EVIDENCE: Evidence = {
  id: 'ev-1',
  sourceType: 'marketplace',
  sourceUrl: 'https://www.etsy.com/listing/123',
  observedAt: '2026-12-01T10:00:00.000Z',
  collectedAt: '2026-12-02T11:00:00.000Z',
  rawValue: '$24.99',
  normalizedValue: '24.99',
  methodology: 'Listing price read from the product page.',
  confidence: 0.72,
  metadata: {},
};

describe('OpportunityExplorerPage', () => {
  beforeEach(() => {
    useIpcQueryMock.mockReset();
    invokeIpcMock.mockReset();
    window.location.hash = '';
  });

  it('loads opportunities through the list IPC and renders the required columns', () => {
    mockQueries({
      list: { data: [OPPORTUNITY], isLoading: false, error: null },
    });

    renderEn(<OpportunityExplorerPage />);

    expect(useIpcQueryMock).toHaveBeenCalledWith('opportunities.list', { limit: 50 });
    expect(screen.getByText('Portable blender')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Opportunities' });
    for (const heading of [
      'Product opportunity',
      'Platform',
      'Demand',
      'Growth',
      'Competition',
      'Profitability',
      'Confidence',
    ]) {
      expect(within(table).getByText(heading)).toBeInTheDocument();
    }
  });

  it('renders the discovery screen in Chinese by default', () => {
    mockQueries({
      list: { data: [OPPORTUNITY], isLoading: false, error: null },
    });

    render(
      <I18nProvider initialLocale="zh-CN">
        <OpportunityExplorerPage />
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { name: '机会探索器' })).toBeInTheDocument();
    expect(screen.getByText('Portable blender')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: '机会' });
    for (const heading of ['商品机会', '平台', '需求', '增长', '竞争', '利润', '可信度']) {
      expect(within(table).getByText(heading)).toBeInTheDocument();
    }
    expect(screen.getByLabelText('最低评分')).toBeInTheDocument();
  });

  it('shows honest loading, empty and error states', () => {
    mockQueries({ list: { data: undefined, isLoading: true, error: null } });
    const { rerender } = renderEn(<OpportunityExplorerPage />);
    expect(screen.getByText('Loading opportunities…')).toBeInTheDocument();

    mockQueries({ list: { data: [], isLoading: false, error: null } });
    rerender(withEn(<OpportunityExplorerPage />));
    expect(screen.getByText('No opportunities yet')).toBeInTheDocument();

    mockQueries({
      list: {
        data: undefined,
        isLoading: false,
        error: Object.assign(new Error('opportunities.list is not implemented yet'), {
          code: 'NOT_IMPLEMENTED',
        }),
      },
    });
    rerender(withEn(<OpportunityExplorerPage />));
    expect(screen.getByText('Opportunity data is not available yet')).toBeInTheDocument();
    expect(screen.getByText('NOT_IMPLEMENTED')).toBeInTheDocument();
    expect(screen.getByText('opportunities.list is not implemented yet')).toBeInTheDocument();
  });

  it('filters the visible rows without dropping the table', async () => {
    const user = userEvent.setup();
    mockQueries({
      list: { data: [OPPORTUNITY, SECOND], isLoading: false, error: null },
    });

    renderEn(<OpportunityExplorerPage />);
    expect(screen.getByText('Low score idea')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Minimum score'), '50');

    await waitFor(() => expect(screen.queryByText('Low score idea')).not.toBeInTheDocument());
    expect(screen.getByText('Portable blender')).toBeInTheDocument();
    expect(screen.getByText('Product opportunity')).toBeInTheDocument();
  });

  it('opens the inline detail panel and loads evidence into the drawer', async () => {
    const user = userEvent.setup();
    mockQueries({
      list: { data: [OPPORTUNITY], isLoading: false, error: null },
      detail: { data: DETAIL, isLoading: false, error: null },
      evidence: { data: EVIDENCE, isLoading: false, error: null },
    });

    renderEn(<OpportunityExplorerPage />);
    await user.click(screen.getByRole('row', { name: 'Open Portable blender' }));

    expect(useIpcQueryMock).toHaveBeenCalledWith('opportunities.get', { id: 'opp-1' });
    expect(await screen.findByRole('region', { name: 'Opportunity detail' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Overview' })).toBeInTheDocument();
    expect(screen.getByText('opportunity-v1')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Demand Evidence' }));

    expect(useIpcQueryMock).toHaveBeenCalledWith('evidence.get', { evidenceId: 'ev-1' });
    expect(await screen.findByText('https://www.etsy.com/listing/123')).toBeInTheDocument();
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('72%')).toBeInTheDocument();
    const list = within(drawer).getByRole('list', { name: 'Evidence list' });
    expect(within(list).getByText('ev-1')).toBeInTheDocument();
    expect(within(list).getByText('ev-2')).toBeInTheDocument();
    expect(within(list).getByText('Demand · Linked evidence weight 80%')).toBeInTheDocument();
    expect(within(list).getByText('Demand · Linked evidence weight 40%')).toBeInTheDocument();
  });

  it('reports an unimplemented detail endpoint without fabricating tabs', async () => {
    const user = userEvent.setup();
    mockQueries({
      list: { data: [OPPORTUNITY], isLoading: false, error: null },
      detail: {
        data: undefined,
        isLoading: false,
        error: Object.assign(new Error('opportunities.get is not implemented yet'), {
          code: 'NOT_IMPLEMENTED',
        }),
      },
    });

    renderEn(<OpportunityExplorerPage />);
    await user.click(screen.getByRole('row', { name: 'Open Portable blender' }));

    expect(await screen.findByText('Opportunity detail is not available yet')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Overview' })).not.toBeInTheDocument();
  });

  it('links the empty state to the manual discovery runner', () => {
    mockQueries({ list: { data: [], isLoading: false, error: null } });

    renderEn(<OpportunityExplorerPage />);

    const link = screen.getByRole('link', { name: 'Run discovery' });
    expect(link).toHaveAttribute('href', '#/discovery/niches?run=1');
  });

  it('filters opportunities by the nicheId in the hash and shows the filter bar', () => {
    window.location.hash = '#/discovery/opportunities?nicheId=niche-1';
    mockQueries({
      list: { data: [OPPORTUNITY], isLoading: false, error: null },
      detail: { data: DETAIL, isLoading: false, error: null },
    });

    renderEn(<OpportunityExplorerPage />);

    expect(useIpcQueryMock).toHaveBeenCalledWith('opportunities.list', {
      limit: 50,
      nicheId: 'niche-1',
    });
    expect(screen.getByText(/Showing only this niche/i)).toBeInTheDocument();
    const clear = screen.getByRole('link', { name: /Clear niche filter/i });
    expect(clear).toHaveAttribute('href', '#/discovery/opportunities');
  });
});

describe('OpportunityExplorerPage recompute', () => {
  beforeEach(() => {
    useIpcQueryMock.mockReset();
    invokeIpcMock.mockReset();
    window.location.hash = '';
  });

  it('recomputes the selected opportunity score and refetches its detail', async () => {
    const user = userEvent.setup();
    const refetch = vi.fn().mockResolvedValue(undefined);
    mockQueries({
      list: { data: [OPPORTUNITY], isLoading: false, error: null },
      detail: { data: DETAIL, isLoading: false, error: null, refetch },
    });
    invokeIpcMock.mockResolvedValue(DETAIL);

    renderEn(<OpportunityExplorerPage />);
    await user.click(screen.getByRole('row', { name: 'Open Portable blender' }));

    const button = await screen.findByRole('button', { name: 'Recompute score' });
    expect(button).toBeEnabled();
    await user.click(button);

    expect(invokeIpcMock).toHaveBeenCalledWith('opportunities.recomputeScore', { id: 'opp-1' });
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Score recomputed.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Opportunity detail' })).toBeInTheDocument();
  });

  it('shows a redacted error when recompute fails', async () => {
    const user = userEvent.setup();
    const refetch = vi.fn().mockResolvedValue(undefined);
    mockQueries({
      list: { data: [OPPORTUNITY], isLoading: false, error: null },
      detail: { data: DETAIL, isLoading: false, error: null, refetch },
    });
    invokeIpcMock.mockRejectedValue(
      new Error('recompute failed with Bearer secret-token-123 and api_key=sk-live-abc'),
    );

    renderEn(<OpportunityExplorerPage />);
    await user.click(screen.getByRole('row', { name: 'Open Portable blender' }));
    await user.click(await screen.findByRole('button', { name: 'Recompute score' }));

    expect(await screen.findByText('Could not recompute the score.')).toBeInTheDocument();
    expect(screen.getByText(/Bearer \[REDACTED\]/)).toBeInTheDocument();
    expect(screen.queryByText(/secret-token-123/)).not.toBeInTheDocument();
    expect(screen.queryByText(/sk-live-abc/)).not.toBeInTheDocument();
    expect(refetch).not.toHaveBeenCalled();
  });
});

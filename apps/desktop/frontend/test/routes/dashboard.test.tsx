import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DashboardPage } from '../../src/routes/dashboard';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));

vi.mock('../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

function mockSummary(summary: unknown, options: { isLoading?: boolean; error?: unknown } = {}) {
  useIpcQueryMock.mockReturnValue({
    data: summary,
    isLoading: options.isLoading ?? false,
    error: options.error ?? null,
    refetch: vi.fn(),
  });
}

const emptySummary = {
  available: true,
  counts: {
    platforms: 0,
    listings: 0,
    sellers: 0,
    reviews: 0,
    opportunities: 0,
    researchTasks: 0,
  },
  recentTasks: [],
  newOpportunities: [],
  growingNiches: [],
  competitionChanges: [],
  profitableOpportunities: [],
  topOpportunities: [],
  collectionStatus: { connected: false, pendingTasks: 0 },
  warnings: [],
};

describe('DashboardPage', () => {
  beforeEach(() => {
    useIpcQueryMock.mockReset();
    window.localStorage.clear();
  });

  it('queries the dashboard summary through the IPC contract', () => {
    mockSummary(emptySummary);
    render(<DashboardPage />);
    expect(useIpcQueryMock).toHaveBeenCalledWith(['dashboard', 'getSummary'], expect.any(Function));
  });

  it('shows empty states alongside real zero counts', () => {
    mockSummary(emptySummary);
    render(<DashboardPage />);

    expect(screen.getByText('暂无任务记录')).toBeInTheDocument();
    expect(screen.getByText('暂无机会')).toBeInTheDocument();
    expect(screen.getByText('暂无增长中的细分市场')).toBeInTheDocument();
    expect(screen.getByText('暂无竞争变化')).toBeInTheDocument();
    expect(screen.getByText('暂无高利润机会')).toBeInTheDocument();
    expect(screen.getByText('采集器未连接')).toBeInTheDocument();
    expect(screen.getByText('数据概览')).toBeInTheDocument();
    expect(screen.getAllByText('0').length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { level: 2, name: '最近的任务' })).toBeInTheDocument();
  });

  it('links the connected collection card to captured listings', () => {
    mockSummary({
      ...emptySummary,
      collectionStatus: { connected: true, pendingTasks: 3, activeTasks: 2 },
    });
    render(<DashboardPage />);
    expect(screen.getByRole('link', { name: '查看采集结果' })).toHaveAttribute(
      'href',
      '#/listings',
    );
    expect(screen.getByText('待处理任务 3 个')).toBeInTheDocument();
    expect(screen.getByText('进行中任务 2 个')).toBeInTheDocument();
  });

  it('links the disconnected collection card to extension settings', () => {
    mockSummary(emptySummary);
    render(<DashboardPage />);
    expect(screen.getByRole('link', { name: '配置浏览器扩展' })).toHaveAttribute(
      'href',
      '#/settings/extension',
    );
  });

  it('renders counts from the dashboard summary payload', () => {
    mockSummary({
      ...emptySummary,
      counts: {
        ...emptySummary.counts,
        products: 3,
        listings: 987654,
        opportunities: 987655,
        researchTasks: 12,
      },
    });
    render(<DashboardPage />);

    expect(screen.getByText('产品')).toBeInTheDocument();
    expect(screen.getByText('Listing')).toBeInTheDocument();
    expect(screen.getByText('机会')).toBeInTheDocument();
    expect(screen.getByText('采集任务')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('987654')).toBeInTheDocument();
    expect(screen.getByText('987655')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
  });

  it('shows counts as unavailable when the summary omits them', () => {
    const { counts: _counts, ...withoutCounts } = emptySummary;
    mockSummary(withoutCounts);
    render(<DashboardPage />);

    expect(screen.getByText('计数数据不可用')).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('shows real pending/active tasks when the connection state is unknown', () => {
    mockSummary({
      ...emptySummary,
      collectionStatus: { pendingTasks: 2, activeTasks: 1 },
    });
    render(<DashboardPage />);

    expect(screen.getByText('采集器连接状态不可用')).toBeInTheDocument();
    expect(screen.getByText('待处理任务 2 个')).toBeInTheDocument();
    expect(screen.getByText('进行中任务 1 个')).toBeInTheDocument();
  });

  it('labels ranked top opportunities honestly when discovery data is absent', () => {
    const { newOpportunities: _newOpportunities, ...withoutNewOpportunities } = emptySummary;
    mockSummary(withoutNewOpportunities);
    render(<DashboardPage />);

    expect(screen.getByText('热门机会')).toBeInTheDocument();
    expect(screen.queryByText('新发现的机会')).not.toBeInTheDocument();
  });

  it('shows a loading state without rendering counts', () => {
    mockSummary(undefined, { isLoading: true });
    render(<DashboardPage />);

    expect(screen.getByText('正在加载仪表盘…')).toBeInTheDocument();
    expect(screen.queryByText('暂无任务记录')).not.toBeInTheDocument();
  });

  it('renders an honest unavailable state when aggregation is not implemented', () => {
    mockSummary(undefined, {
      error: { code: 'NOT_IMPLEMENTED', message: 'Dashboard aggregation is not available yet.' },
    });
    render(<DashboardPage />);

    expect(screen.getByText('仪表盘不可用')).toBeInTheDocument();
    expect(
      screen.getByText('Dashboard aggregation is not available yet.', { exact: false }),
    ).toBeInTheDocument();
    expect(screen.getByText('暂无任务记录')).toBeInTheDocument();
    expect(screen.getByText('采集器状态不可用')).toBeInTheDocument();
  });

  it('renders the generic error branch for non-NOT_IMPLEMENTED failures', () => {
    mockSummary(undefined, {
      error: { code: 'INTERNAL_ERROR', message: 'Capture pipeline exploded.' },
    });
    render(<DashboardPage />);

    expect(screen.getByText('无法加载仪表盘')).toBeInTheDocument();
    expect(screen.getByText('Capture pipeline exploded.')).toBeInTheDocument();
  });

  it('keeps warnings visible but never invents data', () => {
    mockSummary({
      ...emptySummary,
      available: false,
      warnings: ['Dashboard aggregation is not available yet.'],
    });
    render(<DashboardPage />);

    expect(screen.getByText('仪表盘数据尚不可用')).toBeInTheDocument();
    expect(screen.getByText('暂无任务记录')).toBeInTheDocument();
  });
});

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ResearchReport } from '@openscout/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider, type Locale } from '../../src/i18n';
import { ReportsPage } from '../../src/routes/reports';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  isIpcClientError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
}));
vi.mock('../../src/lib/api-client', async () => {
  const ipc = await import('../../src/lib/ipc');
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

const REPORT: ResearchReport = {
  id: 'report-1',
  taskId: 'task-1',
  opportunityIds: ['opp-1'],
  format: 'markdown',
  filePath: '/reports/report-1.md',
  generatedAt: '2026-12-05T10:00:00.000Z',
  evidenceIds: ['e1', 'e2'],
};

const PDF_REPORT: ResearchReport = {
  id: 'report-2',
  taskId: 'task-2',
  opportunityIds: ['opp-2'],
  format: 'pdf',
  filePath: '/reports/report-2.pdf',
  generatedAt: '2026-12-06T10:00:00.000Z',
  evidenceIds: ['e3'],
};

function mockList(
  data: ResearchReport[] | undefined,
  options: { isLoading?: boolean; error?: Error | null } = {},
) {
  const refetch = vi.fn();
  useIpcQueryMock.mockReturnValue({
    data,
    isLoading: options.isLoading ?? false,
    error: options.error ?? null,
    refetch,
  });
  return refetch;
}

function renderPage(locale: Locale = 'zh-CN') {
  return render(
    <I18nProvider initialLocale={locale}>
      <ReportsPage />
    </I18nProvider>,
  );
}

function reportRow(reportId: string): HTMLElement {
  const listItem = screen.getByText(reportId).closest('li');
  if (listItem === null) {
    throw new Error(`No row found for ${reportId}`);
  }
  return listItem;
}

describe('ReportsPage', () => {
  beforeEach(() => {
    useIpcQueryMock.mockReset();
    invokeIpcMock.mockReset();
    window.localStorage.clear();
  });

  it('loads report history through the IPC contract', () => {
    mockList([REPORT]);

    renderPage();

    expect(useIpcQueryMock).toHaveBeenCalledWith('reports.list', { limit: 50 });
    expect(screen.getByText('opp-1')).toBeInTheDocument();
    expect(screen.getByText('2 条证据')).toBeInTheDocument();
    expect(screen.getByText('/reports/report-1.md')).toBeInTheDocument();
  });

  it('exports a report and shows the real output path', async () => {
    const user = userEvent.setup();
    mockList([REPORT]);
    invokeIpcMock.mockResolvedValue({ ...REPORT, filePath: '/reports/regenerated-report-1.md' });

    renderPage();
    await user.click(screen.getByRole('button', { name: '导出 Markdown' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('reports.export', {
        reportId: 'report-1',
        format: 'markdown',
      }),
    );
    expect(await screen.findByText('报告已导出')).toBeInTheDocument();
    expect(screen.getByText('/reports/regenerated-report-1.md')).toBeInTheDocument();
    expect(screen.getByText(/导出耗时 \d+ ms。/)).toBeInTheDocument();
  });

  it('describes the page as listing and re-exporting, not generating', () => {
    mockList([REPORT]);

    renderPage();

    expect(
      screen.getByText('查看已生成的研究报告，并按已保存的格式重新导出。'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Generate and export/)).not.toBeInTheDocument();
  });

  it('tracks pending state per report so one export cannot corrupt another', async () => {
    const user = userEvent.setup();
    mockList([REPORT, PDF_REPORT]);
    let resolveExport: ((value: ResearchReport) => void) | undefined;
    invokeIpcMock.mockReturnValue(
      new Promise<ResearchReport>((resolve) => {
        resolveExport = resolve;
      }),
    );

    renderPage();
    await user.click(screen.getByRole('button', { name: '导出 Markdown' }));

    expect(await screen.findByRole('button', { name: '正在导出…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '导出 PDF' })).toBeEnabled();

    resolveExport?.({ ...REPORT, filePath: '/reports/regenerated-report-1.md' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '导出 Markdown' })).toBeEnabled(),
    );
  });

  it('redacts a failed export and never claims success', async () => {
    const user = userEvent.setup();
    mockList([REPORT]);
    invokeIpcMock.mockRejectedValue({
      code: 'RATE_LIMITED',
      message: 'Bearer super-secret-token was rejected while rendering',
    });

    renderPage();
    await user.click(screen.getByRole('button', { name: '导出 Markdown' }));

    expect(await screen.findByText('RATE_LIMITED')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    expect(screen.getByText(/Bearer \[REDACTED\]/)).toBeInTheDocument();
    expect(screen.queryByText('报告已导出')).not.toBeInTheDocument();
  });

  it('requires confirmation before deleting, then refetches the list', async () => {
    const user = userEvent.setup();
    const refetch = mockList([REPORT]);
    invokeIpcMock.mockResolvedValue({ deleted: true });

    renderPage();
    await user.click(screen.getByRole('button', { name: '删除' }));

    expect(invokeIpcMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '确认删除' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('reports.delete', { reportId: 'report-1' }),
    );
    expect(await screen.findByText('报告已删除')).toBeInTheDocument();
    expect(screen.getByText('已删除报告 report-1。')).toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('keeps delete pending state on the row and disables its actions', async () => {
    const user = userEvent.setup();
    mockList([REPORT, PDF_REPORT]);
    let resolveDelete: ((value: { deleted: boolean }) => void) | undefined;
    invokeIpcMock.mockReturnValue(
      new Promise<{ deleted: boolean }>((resolve) => {
        resolveDelete = resolve;
      }),
    );

    renderPage();
    const firstRow = reportRow('report-1');
    await user.click(within(firstRow).getByRole('button', { name: '删除' }));
    await user.click(within(firstRow).getByRole('button', { name: '确认删除' }));

    const pending = await within(firstRow).findByRole('button', { name: '正在删除…' });
    expect(pending).toBeDisabled();
    expect(within(firstRow).getByRole('button', { name: '导出 Markdown' })).toBeDisabled();
    expect(within(firstRow).getByRole('button', { name: '打开' })).toBeDisabled();
    expect(within(reportRow('report-2')).getByRole('button', { name: '删除' })).toBeEnabled();

    resolveDelete?.({ deleted: true });
    await waitFor(() =>
      expect(within(firstRow).getByRole('button', { name: '删除' })).toBeEnabled(),
    );
  });

  it('reports a delete that did not happen without claiming success', async () => {
    const user = userEvent.setup();
    mockList([REPORT]);
    invokeIpcMock.mockResolvedValue({ deleted: false });

    renderPage();
    await user.click(screen.getByRole('button', { name: '删除' }));
    await user.click(screen.getByRole('button', { name: '确认删除' }));

    expect(await screen.findByText('报告未能删除。')).toBeInTheDocument();
    expect(screen.queryByText('报告已删除')).not.toBeInTheDocument();
  });

  it('opens a report through the IPC contract', async () => {
    const user = userEvent.setup();
    mockList([REPORT]);
    invokeIpcMock.mockResolvedValue({ opened: true });

    renderPage();
    await user.click(screen.getByRole('button', { name: '打开' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('reports.open', { reportId: 'report-1' }),
    );
    expect(screen.queryByText('打开失败')).not.toBeInTheDocument();
  });

  it('shows an error when the report was not opened', async () => {
    const user = userEvent.setup();
    mockList([REPORT]);
    invokeIpcMock.mockResolvedValue({ opened: false });

    renderPage();
    await user.click(screen.getByRole('button', { name: '打开' }));

    expect(await screen.findByText('报告未能打开。')).toBeInTheDocument();
  });

  it('keeps open pending state on the row', async () => {
    const user = userEvent.setup();
    mockList([REPORT, PDF_REPORT]);
    let resolveOpen: ((value: { opened: boolean }) => void) | undefined;
    invokeIpcMock.mockReturnValue(
      new Promise<{ opened: boolean }>((resolve) => {
        resolveOpen = resolve;
      }),
    );

    renderPage();
    const firstRow = reportRow('report-1');
    await user.click(within(firstRow).getByRole('button', { name: '打开' }));

    expect(await within(firstRow).findByRole('button', { name: '正在打开…' })).toBeDisabled();
    expect(within(firstRow).getByRole('button', { name: '删除' })).toBeDisabled();
    expect(within(reportRow('report-2')).getByRole('button', { name: '打开' })).toBeEnabled();

    resolveOpen?.({ opened: true });
    await waitFor(() =>
      expect(within(firstRow).getByRole('button', { name: '打开' })).toBeEnabled(),
    );
  });

  it('shows honest loading, empty and error states', () => {
    mockList(undefined, { isLoading: true });
    const { rerender } = renderPage();
    expect(screen.getByText('正在加载报告…')).toBeInTheDocument();

    mockList([]);
    rerender(
      <I18nProvider initialLocale="zh-CN">
        <ReportsPage />
      </I18nProvider>,
    );
    expect(screen.getByText('暂无报告')).toBeInTheDocument();

    mockList(undefined, { error: new Error('Reports database is offline') });
    rerender(
      <I18nProvider initialLocale="zh-CN">
        <ReportsPage />
      </I18nProvider>,
    );
    expect(screen.getByText('报告不可用')).toBeInTheDocument();
    expect(screen.getByText('Reports database is offline')).toBeInTheDocument();
  });

  it('renders the page chrome and actions in English', () => {
    mockList([REPORT]);

    renderPage('en');

    expect(screen.getByRole('heading', { name: 'Reports' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Review generated research reports and re-export them in their stored format.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export Markdown' })).toBeInTheDocument();
    expect(screen.getByText('2 evidence items')).toBeInTheDocument();
  });
});

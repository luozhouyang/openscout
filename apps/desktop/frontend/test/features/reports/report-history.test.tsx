import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ResearchReport } from '@openscout/contracts';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider, translate, type Locale } from '../../../src/i18n';
import {
  ReportHistory,
  formatEvidenceCount,
  formatGeneratedAt,
  reportFormatLabel,
} from '../../../src/features/reports/report-history';

const MARKDOWN_REPORT: ResearchReport = {
  id: 'report-1',
  taskId: 'task-1',
  opportunityIds: ['opp-1', 'opp-2'],
  format: 'markdown',
  filePath: '/reports/report-1.md',
  generatedAt: '2026-12-05T10:00:00.000Z',
  evidenceIds: ['e1', 'e2', 'e3'],
};

const PDF_REPORT: ResearchReport = {
  id: 'report-2',
  taskId: 'task-2',
  opportunityIds: ['opp-3'],
  format: 'pdf',
  filePath: '/reports/report-2.pdf',
  generatedAt: '2026-12-06T12:30:00.000Z',
  evidenceIds: ['e4'],
};

const enT = (key: string, params?: Record<string, string | number>): string =>
  translate('en', key, params);

function renderHistory(props: ComponentProps<typeof ReportHistory>, locale: Locale = 'zh-CN') {
  return render(
    <I18nProvider initialLocale={locale}>
      <ReportHistory {...props} />
    </I18nProvider>,
  );
}

describe('ReportHistory', () => {
  it('lists format, generation time, opportunities and evidence counts', () => {
    renderHistory({ reports: [MARKDOWN_REPORT, PDF_REPORT] });

    const list = screen.getByRole('list', { name: '报告' });
    expect(within(list).getByText('Markdown')).toBeInTheDocument();
    expect(within(list).getByText('PDF')).toBeInTheDocument();
    expect(screen.getByText(formatGeneratedAt(MARKDOWN_REPORT.generatedAt))).toBeInTheDocument();
    expect(screen.getByText('opp-1, opp-2')).toBeInTheDocument();
    expect(screen.getByText('3 条证据')).toBeInTheDocument();
    expect(screen.getByText('1 条证据')).toBeInTheDocument();
    expect(screen.getByText('/reports/report-1.md')).toBeInTheDocument();
  });

  it('filters reports by stored format', async () => {
    const user = userEvent.setup();
    renderHistory({ reports: [MARKDOWN_REPORT, PDF_REPORT] });

    await user.click(screen.getByRole('button', { name: 'PDF' }));

    expect(screen.getByText('report-2')).toBeInTheDocument();
    expect(screen.queryByText('report-1')).not.toBeInTheDocument();
    expect(screen.getByText('opp-3')).toBeInTheDocument();
    expect(screen.queryByText('opp-1, opp-2')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'CSV' }));
    expect(screen.getByText('该格式暂无报告')).toBeInTheDocument();
  });

  it('calls the export callback with the selected report', async () => {
    const user = userEvent.setup();
    const onExport = vi.fn();
    renderHistory({ reports: [MARKDOWN_REPORT], onExport });

    await user.click(screen.getByRole('button', { name: '导出 Markdown' }));

    expect(onExport).toHaveBeenCalledWith(MARKDOWN_REPORT);
  });

  it('disables and labels only the exporting row', () => {
    renderHistory({
      reports: [MARKDOWN_REPORT, PDF_REPORT],
      pendingReportIds: new Set(['report-1']),
      onExport: vi.fn(),
    });

    expect(screen.getByRole('button', { name: '正在导出…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '导出 PDF' })).toBeEnabled();
  });

  it('requires an explicit confirmation before deleting', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    renderHistory({ reports: [MARKDOWN_REPORT], onDelete });

    await user.click(screen.getByRole('button', { name: '删除' }));
    expect(onDelete).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '确认删除' }));
    expect(onDelete).toHaveBeenCalledWith(MARKDOWN_REPORT);
  });

  it('cancels a pending delete confirmation', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    renderHistory({ reports: [MARKDOWN_REPORT], onDelete });

    await user.click(screen.getByRole('button', { name: '删除' }));
    await user.click(screen.getByRole('button', { name: '取消' }));

    expect(screen.queryByRole('button', { name: '确认删除' })).not.toBeInTheDocument();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('calls the open callback with the selected report', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    renderHistory({ reports: [MARKDOWN_REPORT], onOpen });

    await user.click(screen.getByRole('button', { name: '打开' }));

    expect(onOpen).toHaveBeenCalledWith(MARKDOWN_REPORT);
  });

  it('keeps delete and open pending state per row', () => {
    renderHistory({
      reports: [MARKDOWN_REPORT, PDF_REPORT],
      deletingReportIds: new Set(['report-1']),
      openingReportIds: new Set(['report-2']),
      onDelete: vi.fn(),
      onOpen: vi.fn(),
    });

    const rows = screen.getAllByRole('listitem');
    const firstRow = rows[0];
    const secondRow = rows[1];
    if (firstRow === undefined || secondRow === undefined) {
      throw new Error('expected two report rows');
    }
    expect(within(firstRow).getByRole('button', { name: '正在删除…' })).toBeDisabled();
    expect(within(firstRow).getByRole('button', { name: '打开' })).toBeDisabled();
    expect(within(secondRow).getByRole('button', { name: '正在打开…' })).toBeDisabled();
    expect(within(secondRow).getByRole('button', { name: '删除' })).toBeDisabled();
  });

  it('shows loading, empty and error states honestly', () => {
    const { rerender } = renderHistory({ reports: [], isLoading: true });
    expect(screen.getByText('正在加载报告…')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh-CN">
        <ReportHistory reports={[]} />
      </I18nProvider>,
    );
    expect(screen.getByText('暂无报告')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh-CN">
        <ReportHistory reports={[]} error="The reports database is offline." />
      </I18nProvider>,
    );
    expect(screen.getByText('报告不可用')).toBeInTheDocument();
    expect(screen.getByText('The reports database is offline.')).toBeInTheDocument();
  });

  it('renders labels and empty copy in English', () => {
    renderHistory(
      {
        reports: [MARKDOWN_REPORT, PDF_REPORT],
        onExport: vi.fn(),
        onDelete: vi.fn(),
        onOpen: vi.fn(),
      },
      'en',
    );

    expect(screen.getByRole('group', { name: 'Filter reports by format' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Reports' })).toBeInTheDocument();
    expect(screen.getAllByText('Task')).toHaveLength(2);
    expect(screen.getAllByText('Opportunities')).toHaveLength(2);
    expect(screen.getAllByText('Evidence')).toHaveLength(2);
    expect(screen.getByText('3 evidence items')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export Markdown' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Open' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(2);
  });

  it('formats labels without inventing data', () => {
    expect(reportFormatLabel('markdown')).toBe('Markdown');
    expect(reportFormatLabel('xlsx')).toBe('XLSX');
    expect(formatEvidenceCount(0, enT)).toBe('0 evidence items');
    expect(formatEvidenceCount(1, enT)).toBe('1 evidence item');
    expect(formatEvidenceCount(3, enT)).toBe('3 evidence items');
    expect(formatGeneratedAt('not-a-date')).toBe('not-a-date');
  });
});

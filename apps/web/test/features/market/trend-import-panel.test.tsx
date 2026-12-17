import type { TrendImportResult } from '@openscout/contracts';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { TrendImportPanel } from '../../../src/features/market/trend-import-panel';

const { invokeIpcMock } = vi.hoisted(() => ({ invokeIpcMock: vi.fn() }));

vi.mock('../../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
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

const JSON_CONTENT = JSON.stringify({ version: 1, series: [] });

const RESULT: TrendImportResult = {
  status: 'ok',
  sourceId: 'manual',
  seriesProcessed: 1,
  keywordsCreated: 1,
  keywordObservations: { inserted: 1, updated: 0, unchanged: 0, skipped: 0 },
  trendObservations: { inserted: 0, updated: 0, unchanged: 0, skipped: 0 },
  errors: [],
  warnings: [],
};

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

beforeEach(() => {
  invokeIpcMock.mockReset();
});

describe('TrendImportPanel', () => {
  it('uploads a JSON file, invokes trends.import with its content and renders the result', async () => {
    invokeIpcMock.mockResolvedValue(RESULT);
    const onImported = vi.fn();
    const { container } = renderEn(<TrendImportPanel onImported={onImported} />);

    const fileInput = container.querySelector('input[type="file"]');
    expect(fileInput).not.toBeNull();
    const file = new File([JSON_CONTENT], 'trend.json', { type: 'application/json' });
    await userEvent.upload(fileInput as HTMLInputElement, file);

    expect(await screen.findByText('trend.json')).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Import' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('trends.import', {
        format: 'json',
        content: JSON_CONTENT,
        source: { id: 'manual', type: 'user_provided' },
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Status ok: inserted 1, unchanged 0, errors 0',
    );
    expect(onImported).toHaveBeenCalledTimes(1);
  });

  it('does not notify on import when the result failed', async () => {
    invokeIpcMock.mockResolvedValue({
      ...RESULT,
      status: 'failed',
      errors: [{ message: 'Invalid JSON trend import file' }],
    });
    const onImported = vi.fn();
    const { container } = renderEn(<TrendImportPanel onImported={onImported} />);

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(
      fileInput,
      new File([JSON_CONTENT], 'trend.json', { type: 'application/json' }),
    );
    const button = screen.getByRole('button', { name: 'Import' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Status failed: inserted 1, unchanged 0, errors 1',
    );
    expect(screen.getByText('Invalid JSON trend import file')).toBeInTheDocument();
    expect(onImported).not.toHaveBeenCalled();
  });

  it('shows import warnings and error messages beside the result counts', async () => {
    invokeIpcMock.mockResolvedValue({
      ...RESULT,
      status: 'partial',
      warnings: ['no valid trend points were imported'],
      errors: [{ row: 2, message: 'Missing value at row 2' }],
    });
    const { container } = renderEn(<TrendImportPanel />);

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(
      fileInput,
      new File([JSON_CONTENT], 'trend.json', { type: 'application/json' }),
    );
    const button = screen.getByRole('button', { name: 'Import' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Status partial: inserted 1, unchanged 0, errors 1',
    );
    expect(screen.getByText('no valid trend points were imported')).toBeInTheDocument();
    expect(screen.getByText('Missing value at row 2')).toBeInTheDocument();
  });

  it('clears the previous result when a new submit starts', async () => {
    let resolveSecond: ((value: TrendImportResult) => void) | undefined;
    invokeIpcMock.mockResolvedValueOnce(RESULT).mockImplementationOnce(
      () =>
        new Promise<TrendImportResult>((resolve) => {
          resolveSecond = resolve;
        }),
    );
    const { container } = renderEn(<TrendImportPanel />);

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(
      fileInput,
      new File([JSON_CONTENT], 'trend.json', { type: 'application/json' }),
    );
    const button = screen.getByRole('button', { name: 'Import' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    expect(await screen.findByRole('status')).toHaveTextContent('Status ok:');

    await userEvent.click(button);
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());

    resolveSecond?.({
      ...RESULT,
      status: 'failed',
      errors: [{ message: 'Second attempt failed' }],
    });
    expect(await screen.findByText('Second attempt failed')).toBeInTheDocument();
  });

  it('converts a Google Trends export into canonical CSV before importing', async () => {
    invokeIpcMock.mockResolvedValue(RESULT);
    const { container } = renderEn(<TrendImportPanel />);

    await userEvent.selectOptions(screen.getByLabelText('Import preset'), 'google-trends');
    await userEvent.type(screen.getByLabelText('Keyword'), 'ceramic mug');
    await userEvent.type(screen.getByLabelText('Market (optional)'), 'US');

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(
      fileInput,
      new File(['Week,mug\n2026-01-04,42\n2026-01-11,55\n'], 'trends.csv', {
        type: 'text/csv',
      }),
    );

    const button = screen.getByRole('button', { name: 'Import' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('trends.import', {
        format: 'csv',
        content: [
          'kind,keyword,market,observedAt,periodStart,periodEnd,searchVolume,trendIndex,value',
          'keyword,"ceramic mug",US,2026-01-04T00:00:00.000Z,,,,"42",',
          'keyword,"ceramic mug",US,2026-01-11T00:00:00.000Z,,,,"55",',
        ].join('\n'),
        source: {
          id: 'google-trends-export',
          type: 'third_party',
          methodology: expect.stringContaining('Google Trends'),
        },
      }),
    );
  });

  it('shows an error for a Google Trends export with an unrecognized header', async () => {
    const { container } = renderEn(<TrendImportPanel />);

    await userEvent.selectOptions(screen.getByLabelText('Import preset'), 'google-trends');
    await userEvent.type(screen.getByLabelText('Keyword'), 'ceramic mug');

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(
      fileInput,
      new File(['foo,bar\n1,2\n'], 'unknown.csv', { type: 'text/csv' }),
    );

    expect(await screen.findByText(/Google Trends CSV header/)).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('converts a Keyword Planner export with the configured source id and observed date', async () => {
    invokeIpcMock.mockResolvedValue(RESULT);
    const { container } = renderEn(<TrendImportPanel />);

    await userEvent.selectOptions(screen.getByLabelText('Import preset'), 'keyword-planner');
    expect(screen.getByLabelText('Source ID')).toHaveValue('keyword-planner-export');
    fireEvent.change(screen.getByLabelText('Observed at'), {
      target: { value: '2026-12-15' },
    });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(
      fileInput,
      new File(
        ['"Keyword","Avg. monthly searches","Competition"\n"ceramic mug","1,200","Low"\n'],
        'planner.csv',
        { type: 'text/csv' },
      ),
    );

    const button = screen.getByRole('button', { name: 'Import' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('trends.import', {
        format: 'csv',
        content: [
          'kind,keyword,market,observedAt,periodStart,periodEnd,searchVolume,trendIndex,value',
          'keyword,"ceramic mug",,2026-12-15T00:00:00.000Z,,,"1200",,',
        ].join('\n'),
        source: {
          id: 'keyword-planner-export',
          type: 'third_party',
          methodology: expect.stringContaining('Keyword Planner'),
        },
      }),
    );
  });

  it('shows an error state when the selected file cannot be read', async () => {
    const textMock = vi
      .spyOn(File.prototype, 'text')
      .mockRejectedValueOnce(new Error('Unable to read selected file'));
    try {
      const { container } = renderEn(<TrendImportPanel />);
      const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
      await userEvent.upload(
        fileInput,
        new File([JSON_CONTENT], 'broken.json', { type: 'application/json' }),
      );

      expect(await screen.findByText('Unable to read selected file')).toBeInTheDocument();
      expect(invokeIpcMock).not.toHaveBeenCalled();
    } finally {
      textMock.mockRestore();
    }
  });
});

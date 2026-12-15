import type { TrendImportResult } from '@product-scout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../i18n';
import { TrendImportPanel } from './trend-import-panel';

const { invokeIpcMock } = vi.hoisted(() => ({ invokeIpcMock: vi.fn() }));

vi.mock('../../lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
}));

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
    expect(onImported).not.toHaveBeenCalled();
  });
});

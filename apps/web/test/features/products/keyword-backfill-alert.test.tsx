import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { KeywordBackfillAlert } from '../../../src/features/products/keyword-backfill-alert';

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

const stats = {
  tasksScanned: 4,
  tasksWithChunks: 3,
  listingsScanned: 8,
  keywordsCreated: 2,
  linksCreated: 5,
  linksConfirmed: 4,
  linksProposed: 1,
  warnings: ['invalid_chunk_payload'],
};

function renderAlert(onCompleted = vi.fn()) {
  render(
    <I18nProvider initialLocale="en">
      <KeywordBackfillAlert onCompleted={onCompleted} />
    </I18nProvider>,
  );
  return { onCompleted };
}

beforeEach(() => {
  invokeIpcMock.mockReset();
});

describe('KeywordBackfillAlert', () => {
  it('enables only preview initially and enables execute after a preview', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue(stats);
    renderAlert();

    const preview = screen.getByRole('button', { name: 'Preview backfill' });
    const execute = screen.getByRole('button', { name: 'Execute backfill' });
    expect(preview).toBeEnabled();
    expect(execute).toBeDisabled();

    await user.click(preview);
    expect(invokeIpcMock).toHaveBeenCalledWith('products.backfillKeywords', { dryRun: true });
    expect(await screen.findByText('Scanned tasks: 4')).toBeInTheDocument();
    expect(screen.getByText('Keywords created: 2')).toBeInTheDocument();
    expect(screen.getByText('invalid_chunk_payload')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Execute backfill' })).toBeEnabled();
  });

  it('requires confirmation with a backup warning before executing and cancelling writes nothing', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValueOnce(stats).mockResolvedValueOnce(stats);
    const { onCompleted } = renderAlert();

    await user.click(screen.getByRole('button', { name: 'Preview backfill' }));
    await screen.findByText('Scanned tasks: 4');
    await user.click(screen.getByRole('button', { name: 'Execute backfill' }));

    expect(screen.getByText(/back up the database/i)).toBeInTheDocument();
    expect(screen.getByText(/mode=search/i)).toBeInTheDocument();
    expect(invokeIpcMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/back up the database/i)).not.toBeInTheDocument();
    expect(invokeIpcMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Execute backfill' }));
    await user.click(screen.getByRole('button', { name: 'Confirm backfill' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('products.backfillKeywords', { dryRun: false });
    });
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it('shows a redacted error when preview or execution fails', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockRejectedValue(
      new Error(
        'Backfill failed: Bearer topsecret at /Users/demo/secret.db\n    at handler (/Users/demo/app.js:1:1)',
      ),
    );
    renderAlert();

    await user.click(screen.getByRole('button', { name: 'Preview backfill' }));

    const alert = await screen.findByText(/Backfill failed/);
    expect(alert.textContent).toContain('Bearer [REDACTED]');
    expect(alert.textContent).not.toContain('topsecret');
    expect(alert.textContent).not.toContain('/Users/demo');
  });
});

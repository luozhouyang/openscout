import type {
  SocialImportResult,
  SocialPostsListResult,
  SocialPostSummary,
} from '@product-scout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../i18n';
import { SocialImportPage } from './import';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  isIpcClientError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
}));

const POST: SocialPostSummary = {
  id: 'post-1',
  platform: 'tiktok',
  externalId: 'tt-1',
  kind: 'video',
  url: 'https://www.tiktok.com/@example/video/1',
  title: 'Acrylic wall art',
  text: 'A short caption',
  authorHandle: 'example',
  publishedAt: '2026-12-01T00:00:00.000Z',
  lastSeenAt: '2026-12-10T00:00:00.000Z',
};

const COMPLETED: SocialImportResult = {
  runId: 'run-1',
  status: 'completed',
  recordCount: 3,
  importedCount: 2,
  updatedCount: 1,
  skippedCount: 0,
  errorCount: 0,
  warnings: [],
  errors: [],
  postIds: ['post-1', 'post-2'],
};

interface QueryState {
  data?: SocialPostsListResult | undefined;
  isLoading?: boolean;
  error?: Error | null;
}

function mockPosts(state: QueryState = {}): { refetch: ReturnType<typeof vi.fn> } {
  const refetch = vi.fn().mockResolvedValue(undefined);
  useIpcQueryMock.mockImplementation((channel: unknown) => {
    if (channel !== 'social.listPosts') {
      throw new Error(`unexpected channel: ${String(channel)}`);
    }
    return {
      data: 'data' in state ? state.data : { items: [POST], total: 1, warnings: [] },
      isLoading: state.isLoading ?? false,
      error: state.error ?? null,
      refetch,
    };
  });
  return { refetch };
}

function renderPage(locale: 'zh-CN' | 'en' = 'en'): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale={locale}>
      <SocialImportPage />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
});

describe('SocialImportPage', () => {
  it('loads recent posts through social.listPosts', () => {
    mockPosts();

    renderPage();

    expect(useIpcQueryMock).toHaveBeenCalledWith('social.listPosts', { limit: 20 });
    expect(screen.getByRole('heading', { name: 'Recent social posts' })).toBeInTheDocument();
    expect(screen.getByText('Acrylic wall art')).toBeInTheDocument();
    expect(screen.getByText('@example')).toBeInTheDocument();
    expect(screen.getByText('TikTok')).toBeInTheDocument();
    expect(screen.getByText('1 posts')).toBeInTheDocument();
  });

  it('defaults to Chinese copy', () => {
    mockPosts();

    renderPage('zh-CN');

    expect(screen.getByRole('heading', { name: '社媒导入' })).toBeInTheDocument();
    expect(screen.getByLabelText('NDJSON 文件路径')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '最近的社媒内容', level: 2 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '开始导入' })).toBeInTheDocument();
    expect(screen.getByText('共 1 条')).toBeInTheDocument();
  });

  it('renders an honest empty feed', () => {
    mockPosts({ data: { items: [], total: 0, warnings: [] } });

    renderPage();

    expect(screen.getByText('No social posts yet')).toBeInTheDocument();
    expect(screen.queryByText('Acrylic wall art')).not.toBeInTheDocument();
  });

  it('shows the feed loading state', () => {
    mockPosts({ data: undefined, isLoading: true });

    renderPage();

    expect(screen.getByText('Loading social posts…')).toBeInTheDocument();
  });

  it('reports a NOT_IMPLEMENTED backend and retries', async () => {
    const user = userEvent.setup();
    const error = Object.assign(new Error('social is not wired'), { code: 'NOT_IMPLEMENTED' });
    const { refetch } = mockPosts({ error });

    renderPage();

    expect(screen.getByText('Social import is not available yet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('imports a file and shows the result counts', async () => {
    const user = userEvent.setup();
    const { refetch } = mockPosts();
    invokeIpcMock.mockResolvedValue(COMPLETED);

    renderPage();

    await user.type(screen.getByLabelText('NDJSON file path'), '/tmp/export.ndjson');
    await user.click(screen.getByRole('button', { name: 'Start import' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('social.importExport', {
        filePath: '/tmp/export.ndjson',
      }),
    );
    expect(await screen.findByText('Import completed')).toBeInTheDocument();
    expect(screen.getByText('Import result')).toBeInTheDocument();
    expect(screen.getByText('Lines read').nextElementSibling).toHaveTextContent('3');
    expect(screen.getByText('Imported').nextElementSibling).toHaveTextContent('2');
    expect(screen.getByText('Updated').nextElementSibling).toHaveTextContent('1');
    expect(screen.getByText('run-1')).toBeInTheDocument();
    await waitFor(() => expect(refetch).toHaveBeenCalled());
  });

  it('forwards a subject when both type and id are set', async () => {
    const user = userEvent.setup();
    mockPosts();
    invokeIpcMock.mockResolvedValue(COMPLETED);

    renderPage();

    await user.type(screen.getByLabelText('NDJSON file path'), '/tmp/export.ndjson');
    await user.selectOptions(screen.getByLabelText('Subject type (optional)'), 'listing');
    await user.type(screen.getByLabelText('Subject ID'), 'listing-1');
    await user.click(screen.getByRole('button', { name: 'Start import' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('social.importExport', {
        filePath: '/tmp/export.ndjson',
        subject: { type: 'listing', id: 'listing-1' },
      }),
    );
  });

  it('disables the submit button while the import is running', async () => {
    const user = userEvent.setup();
    mockPosts();
    let resolveImport: (result: SocialImportResult) => void = () => undefined;
    invokeIpcMock.mockImplementation(
      () =>
        new Promise<SocialImportResult>((resolve) => {
          resolveImport = resolve;
        }),
    );

    renderPage();

    await user.type(screen.getByLabelText('NDJSON file path'), '/tmp/export.ndjson');
    await user.click(screen.getByRole('button', { name: 'Start import' }));

    const busy = screen.getByRole('button', { name: 'Importing…' });
    expect(busy).toBeDisabled();
    resolveImport(COMPLETED);
    expect(await screen.findByText('Import completed')).toBeInTheDocument();
  });

  it('shows partial results with warnings and line errors', async () => {
    const user = userEvent.setup();
    mockPosts();
    invokeIpcMock.mockResolvedValue({
      ...COMPLETED,
      status: 'partial',
      errorCount: 1,
      warnings: ['line 2: missing title'],
      errors: [{ code: 'INVALID_LINE', message: 'bad json', line: 3 }],
    } satisfies SocialImportResult);

    renderPage();

    await user.type(screen.getByLabelText('NDJSON file path'), '/tmp/export.ndjson');
    await user.click(screen.getByRole('button', { name: 'Start import' }));

    expect(await screen.findByText('Import partially completed')).toBeInTheDocument();
    expect(screen.getByText('line 2: missing title')).toBeInTheDocument();
    expect(screen.getByText('L3 INVALID_LINE: bad json')).toBeInTheDocument();
  });

  it('shows a failed import without claiming success', async () => {
    const user = userEvent.setup();
    mockPosts();
    invokeIpcMock.mockResolvedValue({
      ...COMPLETED,
      status: 'failed',
      importedCount: 0,
      updatedCount: 0,
      postIds: [],
      errorCount: 1,
      errors: [{ code: 'UNKNOWN_PLATFORM', message: 'unsupported platform', line: 1 }],
    } satisfies SocialImportResult);

    renderPage();

    await user.type(screen.getByLabelText('NDJSON file path'), '/tmp/export.ndjson');
    await user.click(screen.getByRole('button', { name: 'Start import' }));

    expect(await screen.findByText('Import failed')).toBeInTheDocument();
    expect(
      screen.getByText('Nothing was imported. Check the errors below and the file format.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Import completed')).not.toBeInTheDocument();
  });

  it('rejects an empty file path before calling IPC', async () => {
    const user = userEvent.setup();
    mockPosts();

    renderPage();

    await user.click(screen.getByRole('button', { name: 'Start import' }));

    expect(screen.getByText('Enter the path of the NDJSON file to import.')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('requires both a subject type and an ID', async () => {
    const user = userEvent.setup();
    mockPosts();

    renderPage();

    await user.type(screen.getByLabelText('NDJSON file path'), '/tmp/export.ndjson');
    await user.selectOptions(screen.getByLabelText('Subject type (optional)'), 'product');
    await user.click(screen.getByRole('button', { name: 'Start import' }));

    expect(screen.getByText('A subject needs both a type and an ID.')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Subject ID')).not.toBeDisabled();

    await user.selectOptions(screen.getByLabelText('Subject type (optional)'), '');
    expect(screen.getByLabelText('Subject ID')).toBeDisabled();
  });

  it('surfaces an IPC import error with its code and a redacted message', async () => {
    const user = userEvent.setup();
    mockPosts();
    invokeIpcMock.mockRejectedValue(
      Object.assign(new Error('Bearer super-secret-token was rejected'), {
        code: 'INVALID_INPUT',
      }),
    );

    renderPage();

    await user.type(screen.getByLabelText('NDJSON file path'), '/tmp/export.ndjson');
    await user.click(screen.getByRole('button', { name: 'Start import' }));

    expect(await screen.findByText('INVALID_INPUT')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] was rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    expect(screen.queryByText('Import result')).not.toBeInTheDocument();
  });

  it('displays list warnings without inventing posts', () => {
    mockPosts({
      data: {
        items: [],
        total: 0,
        warnings: [
          'Only the most recent 20 matching posts were read; older posts are not counted.',
        ],
      },
    });

    renderPage();

    expect(screen.getByText('Data caveats')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Only the most recent 20 matching posts were read; older posts are not counted.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('No social posts yet')).toBeInTheDocument();
  });
});

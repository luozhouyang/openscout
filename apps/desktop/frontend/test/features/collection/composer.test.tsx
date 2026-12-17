import '@testing-library/jest-dom/vitest';

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';
import { CollectionComposer } from '../../../src/features/collection/composer';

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

function renderComposer(onStarted = vi.fn(), onViewTask = vi.fn()): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale="en">
      <CollectionComposer onStarted={onStarted} onViewTask={onViewTask} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  invokeIpcMock.mockReset();
});

describe('CollectionComposer', () => {
  it('defaults to a marketplace keyword search with the market selector', () => {
    renderComposer();

    expect(screen.getByRole('button', { name: 'Etsy' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Keyword')).toBeInTheDocument();
    expect(screen.getByLabelText('Keyword market')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Advanced settings/ })).not.toBeInTheDocument();
  });

  it('swaps in social fields and starts a social capture', async () => {
    const user = userEvent.setup();
    const onStarted = vi.fn();
    invokeIpcMock.mockResolvedValue({ id: 'run-1' });
    renderComposer(onStarted);

    await user.click(screen.getByRole('button', { name: 'TikTok' }));

    expect(screen.queryByLabelText('Keyword market')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Subject type')).toBeInTheDocument();
    expect(screen.getByLabelText('Subject ID')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Advanced settings/ })).toBeInTheDocument();

    await user.type(screen.getByLabelText('Search keyword'), '#ceramicmug');
    await user.type(screen.getByLabelText('Subject ID'), 'ceramic mug');
    await user.click(screen.getByRole('button', { name: 'Start collection' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('social.startCapture', {
        platform: 'tiktok',
        target: { kind: 'search', query: '#ceramicmug' },
        depth: 'posts',
        subject: { type: 'keyword', id: 'ceramic mug' },
      });
    });
    expect(onStarted).toHaveBeenCalledWith('social:run-1');
  });

  it('selects the marketplace from a pasted listing link', async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole('button', { name: 'Listing link' }));
    await user.type(screen.getByLabelText('Listing link'), 'https://www.amazon.de/dp/B0001');

    expect(screen.getByRole('button', { name: 'Amazon' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Detected from the link: Amazon')).toBeInTheDocument();
  });

  it('selects the social platform from a pasted URL', async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole('button', { name: 'Reddit' }));
    await user.click(screen.getByRole('button', { name: 'Specific URL' }));
    await user.type(screen.getByLabelText('Page URL'), 'https://www.reddit.com/r/pottery');

    expect(screen.getByRole('button', { name: 'Reddit' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Detected from the link: Reddit')).toBeInTheDocument();
  });

  it('keeps the keyword and reports the started task', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue({ id: 'task-1' });
    renderComposer();

    await user.type(screen.getByLabelText('Keyword'), 'ceramic mug');
    await user.click(screen.getByRole('button', { name: 'Start collection' }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Collection task task-1 started.');
    });
    expect(screen.getByLabelText('Keyword')).toHaveValue('ceramic mug');
  });

  it('links the confirmation to the row it created', async () => {
    const user = userEvent.setup();
    const onStarted = vi.fn();
    const onViewTask = vi.fn();
    invokeIpcMock.mockResolvedValue({ id: 'task-1' });
    renderComposer(onStarted, onViewTask);

    await user.type(screen.getByLabelText('Keyword'), 'ceramic mug');
    await user.click(screen.getByRole('button', { name: 'Start collection' }));

    await user.click(await screen.findByRole('button', { name: 'View task' }));

    expect(onStarted).toHaveBeenCalledWith('marketplace:task-1');
    expect(onViewTask).toHaveBeenCalledWith('marketplace:task-1');
  });

  it('summarises changed advanced values in the trigger', async () => {
    const user = userEvent.setup();
    renderComposer();

    await user.click(screen.getByRole('button', { name: 'TikTok' }));
    await user.click(screen.getByRole('button', { name: /Advanced settings/ }));
    await chooseOption(user, screen.getByLabelText('Capture depth'), 'Posts + metrics');

    expect(screen.getByRole('button', { name: /Advanced settings · / })).toBeInTheDocument();
  });
});

import '@testing-library/jest-dom/vitest';

import type { SocialCaptureRunSummary } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';
import { CAP_LIMITS, SocialCaptureForm } from '../../../src/features/social/capture-form';

const { invokeIpcMock } = vi.hoisted(() => ({
  invokeIpcMock: vi.fn(),
}));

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

const RUN: SocialCaptureRunSummary = {
  id: 'run-9',
  platform: 'youtube',
  mode: 'task',
  status: 'pending',
  query: 'ceramic mug',
  subject: { type: 'listing', id: 'listing-9' },
  postCount: 0,
  commentCount: 0,
  errorCount: 0,
  warnings: [],
  errors: [],
  createdAt: '2026-12-12T00:00:00.000Z',
};

function renderForm(locale: 'zh-CN' | 'en' = 'en'): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale={locale}>
      <SocialCaptureForm />
    </I18nProvider>,
  );
}

async function fillMinimalSearch(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.type(screen.getByLabelText('Search keyword'), 'ceramic mug');
  await user.type(screen.getByLabelText('Subject ID'), 'keyword-1');
}

beforeEach(() => {
  invokeIpcMock.mockReset();
});

describe('SocialCaptureForm', () => {
  it('sends every typed cap and the listing subject', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue(RUN);

    renderForm();

    await chooseOption(user, screen.getByLabelText('Platform'), 'YouTube');
    await chooseOption(user, screen.getByLabelText('Target type'), 'Specific URL');
    await user.type(screen.getByLabelText('Page URL'), 'https://www.youtube.com/watch?v=abc');
    await chooseOption(user, screen.getByLabelText('Capture depth'), 'Posts + metrics + comments');
    await user.type(screen.getByLabelText('Maximum posts'), '25');
    await user.type(screen.getByLabelText('Maximum search pages'), '3');
    await user.type(screen.getByLabelText('Maximum detail pages'), '7');
    await user.type(screen.getByLabelText('Maximum comments per post'), '40');
    await user.type(screen.getByLabelText('Maximum comments in total'), '200');
    await chooseOption(user, screen.getByLabelText('Subject type'), 'Listing');
    await user.type(screen.getByLabelText('Subject ID'), 'listing-9');

    await user.click(screen.getByRole('button', { name: 'Start capture' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledTimes(1);
    });
    expect(invokeIpcMock).toHaveBeenCalledWith('social.startCapture', {
      platform: 'youtube',
      target: { kind: 'url', url: 'https://www.youtube.com/watch?v=abc' },
      depth: 'posts_metrics_comments',
      subject: { type: 'listing', id: 'listing-9' },
      maxItems: 25,
      maxPages: 3,
      maxDetailPosts: 7,
      maxCommentsPerPost: 40,
      maxComments: 200,
    });
    expect(await screen.findByText('Capture run-9 started.')).toBeInTheDocument();
  });

  it('requests a user-assisted session and shows the extension notice', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue({ requestId: 'session-request-1' });

    renderForm();
    await fillMinimalSearch(user);
    await user.click(screen.getByRole('button', { name: 'Start a session in the browser' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledTimes(1);
    });
    expect(invokeIpcMock).toHaveBeenCalledWith('social.startSession', {
      platform: 'tiktok',
      query: 'ceramic mug',
      subject: { type: 'keyword', id: 'keyword-1' },
    });
    expect(
      await screen.findByText(
        'Extension permission requested. Confirm it in the browser extension popup and keep the social tab open.',
      ),
    ).toBeInTheDocument();
  });

  it('keeps the session button disabled until a keyword and subject are entered', async () => {
    const user = userEvent.setup();
    renderForm();

    const sessionButton = screen.getByRole('button', {
      name: 'Start a session in the browser',
    });
    expect(sessionButton).toBeDisabled();

    await user.type(screen.getByLabelText('Search keyword'), 'ceramic mug');
    expect(sessionButton).toBeDisabled();

    await user.type(screen.getByLabelText('Subject ID'), 'keyword-1');
    expect(sessionButton).toBeEnabled();
  });

  it('uses the contract maxima and rejects values above them', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue(RUN);

    renderForm();
    await fillMinimalSearch(user);

    expect(CAP_LIMITS).toEqual({
      maxItems: 100,
      maxPages: 5,
      maxDetailPosts: 30,
      maxCommentsPerPost: 100,
      maxComments: 500,
    });
    expect(screen.getByLabelText('Maximum posts')).toHaveAttribute('max', '100');
    expect(screen.getByLabelText('Maximum detail pages')).toHaveAttribute('max', '30');

    await user.type(screen.getByLabelText('Maximum posts'), '101');
    await user.type(screen.getByLabelText('Maximum detail pages'), '31');
    await user.click(screen.getByRole('button', { name: 'Start capture' }));

    expect(screen.getByText('Enter a whole number from 1 to 100.')).toBeInTheDocument();
    expect(screen.getByText('Enter a whole number from 1 to 30.')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('disables product subjects and states why', async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByLabelText('Subject type'));
    expect(await screen.findByRole('option', { name: 'Product (unavailable)' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(
      screen.getByText(
        /Product subjects are unavailable until the data pipeline creates canonical products/,
      ),
    ).toBeInTheDocument();
  });

  it('disables the start button while the start request is pending', async () => {
    const user = userEvent.setup();
    let resolveStart: ((run: SocialCaptureRunSummary) => void) | undefined;
    invokeIpcMock.mockReturnValue(
      new Promise<SocialCaptureRunSummary>((resolve) => {
        resolveStart = resolve;
      }),
    );

    renderForm();
    await fillMinimalSearch(user);
    await user.click(screen.getByRole('button', { name: 'Start capture' }));

    expect(await screen.findByRole('button', { name: 'Starting…' })).toBeDisabled();

    await act(async () => {
      resolveStart?.(RUN);
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start capture' })).toBeEnabled();
    });
  });

  it('reports a start failure with its stable code', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockRejectedValue(
      Object.assign(new Error('extension is not connected'), { code: 'EXTENSION_OFFLINE' }),
    );

    renderForm();
    await fillMinimalSearch(user);
    await user.click(screen.getByRole('button', { name: 'Start capture' }));

    expect(await screen.findByText('Could not start the capture')).toBeInTheDocument();
    expect(screen.getByText('EXTENSION_OFFLINE: extension is not connected')).toBeInTheDocument();
  });
});

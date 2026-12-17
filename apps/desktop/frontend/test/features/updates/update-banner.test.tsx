import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { UpdateBanner } from '../../../src/features/updates/update-banner';

const { updateMock, installMock } = vi.hoisted(() => ({
  updateMock: vi.fn(),
  installMock: vi.fn(),
}));

vi.mock('../../../src/features/updates/use-update-status', () => ({
  useUpdateStatus: () => updateMock(),
}));

function renderBanner() {
  return render(
    <I18nProvider initialLocale="en">
      <UpdateBanner />
    </I18nProvider>,
  );
}

beforeEach(() => {
  updateMock.mockReset();
  installMock.mockReset();
  installMock.mockResolvedValue(undefined);
});

const IDLE = {
  status: { state: 'idle', currentVersion: '0.1.0', installable: false, channel: 'stable' },
  error: undefined,
  pending: false,
  check: vi.fn(),
  install: installMock,
  openReleasePage: vi.fn(),
};

describe('UpdateBanner', () => {
  it('renders nothing for idle and up-to-date states', () => {
    updateMock.mockReturnValue(IDLE);
    const { container } = renderBanner();
    expect(container).toBeEmptyDOMElement();
  });

  it('shows download progress', () => {
    updateMock.mockReturnValue({
      ...IDLE,
      status: {
        ...IDLE.status,
        state: 'downloading',
        availableVersion: '0.2.0',
        progress: { percent: 42, transferred: 42, total: 100, bytesPerSecond: 1 },
      },
    });
    renderBanner();

    expect(screen.getByText(/Downloading version 0.2.0/)).toBeInTheDocument();
    expect(screen.getByText('42%')).toBeInTheDocument();
  });

  it('dismisses the downloading banner for the session', async () => {
    updateMock.mockReturnValue({
      ...IDLE,
      status: {
        ...IDLE.status,
        state: 'downloading',
        availableVersion: '0.2.0',
        progress: { percent: 42, transferred: 42, total: 100, bytesPerSecond: 1 },
      },
    });
    renderBanner();

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss update notice' }));
    expect(screen.queryByText(/Downloading version 0.2.0/)).not.toBeInTheDocument();
  });

  it('offers restart and later when downloaded', async () => {
    updateMock.mockReturnValue({
      ...IDLE,
      status: {
        ...IDLE.status,
        state: 'downloaded',
        availableVersion: '0.2.0',
        installable: true,
      },
    });
    renderBanner();

    expect(screen.getByText(/Version 0.2.0 is ready/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Restart and install' }));
    expect(installMock).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByText(/Version 0.2.0 is ready/)).not.toBeInTheDocument();
  });
});

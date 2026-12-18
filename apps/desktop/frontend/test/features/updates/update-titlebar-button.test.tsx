import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UpdateTitlebarButton } from '../../../src/features/updates/update-titlebar-button';
import { I18nProvider } from '../../../src/i18n';

const { updateMock, installMock } = vi.hoisted(() => ({
  updateMock: vi.fn(),
  installMock: vi.fn(),
}));

vi.mock('../../../src/features/updates/use-update-status', () => ({
  useUpdateStatus: () => updateMock(),
}));

function renderButton() {
  return render(
    <I18nProvider initialLocale="en">
      <UpdateTitlebarButton />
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

describe('UpdateTitlebarButton', () => {
  it('renders nothing for idle and up-to-date states', () => {
    updateMock.mockReturnValue(IDLE);
    const { container } = renderButton();
    expect(container).toBeEmptyDOMElement();

    updateMock.mockReturnValue({
      ...IDLE,
      status: { ...IDLE.status, state: 'up-to-date' },
    });
    const { container: upToDateContainer } = renderButton();
    expect(upToDateContainer).toBeEmptyDOMElement();
  });

  it('shows a dismissible progress button while downloading', async () => {
    const user = userEvent.setup();
    updateMock.mockReturnValue({
      ...IDLE,
      status: {
        ...IDLE.status,
        state: 'downloading',
        availableVersion: '0.2.0',
        progress: { percent: 42, transferred: 42, total: 100, bytesPerSecond: 1 },
      },
    });
    renderButton();

    const trigger = screen.getByRole('button', { name: /Downloading version 0.2.0/ });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger.style.getPropertyValue('--wails-draggable')).toBe('no-drag');
    expect(screen.getAllByText('42%').length).toBeGreaterThan(0);

    await user.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const panel = screen.getByRole('dialog');
    expect(panel).toBeInTheDocument();
    expect(panel.style.getPropertyValue('--wails-draggable')).toBe('no-drag');
    expect(screen.getByText(/Downloading version 0.2.0/)).toBeInTheDocument();
    expect(
      screen.getByRole('progressbar', { name: 'Update download progress' }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Dismiss update notice' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/Downloading version 0.2.0/)).not.toBeInTheDocument();
  });

  it('offers restart and later in a popover when downloaded', async () => {
    const user = userEvent.setup();
    updateMock.mockReturnValue({
      ...IDLE,
      status: {
        ...IDLE.status,
        state: 'downloaded',
        availableVersion: '0.2.0',
        installable: true,
      },
    });
    renderButton();

    const trigger = screen.getByRole('button', { name: /Version 0.2.0 is ready/ });
    expect(trigger.style.getPropertyValue('--wails-draggable')).toBe('no-drag');
    await user.click(trigger);

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/Version 0.2.0 is ready/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restart and install' }));
    expect(installMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Version 0.2.0 is ready/ }),
    ).not.toBeInTheDocument();
  });
});

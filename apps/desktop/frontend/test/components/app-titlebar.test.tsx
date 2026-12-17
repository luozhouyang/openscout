import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SidebarProvider } from '@openscout/ui/components/sidebar';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppTitlebar } from '../../src/components/app-titlebar';
import { I18nProvider } from '../../src/i18n';

const { windowMock, eventsMock, systemMock, updateMock } = vi.hoisted(() => ({
  windowMock: {
    IsMaximised: vi.fn(),
    IsFullscreen: vi.fn(),
    ToggleMaximise: vi.fn(),
    Minimise: vi.fn(),
    Close: vi.fn(),
  },
  eventsMock: {
    On: vi.fn(),
  },
  systemMock: {
    IsMac: vi.fn(() => false),
    IsWindows: vi.fn(() => false),
    IsLinux: vi.fn(() => false),
  },
  updateMock: vi.fn(),
}));

vi.mock('@wailsio/runtime', () => ({
  Events: eventsMock,
  System: systemMock,
  Window: windowMock,
}));

vi.mock('../../src/features/updates/use-update-status', () => ({
  useUpdateStatus: () => updateMock(),
}));

const eventHandlers = new Map<string, () => void>();

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

function renderTitlebar(platform: 'macos' | 'windows' | 'linux' | 'web') {
  return render(
    <I18nProvider initialLocale="en">
      <SidebarProvider>
        <AppTitlebar title="Dashboard" platform={platform} />
      </SidebarProvider>
    </I18nProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  eventHandlers.clear();
  windowMock.IsMaximised.mockReset().mockResolvedValue(false);
  windowMock.IsFullscreen.mockReset().mockResolvedValue(false);
  windowMock.ToggleMaximise.mockReset().mockResolvedValue(undefined);
  windowMock.Minimise.mockReset().mockResolvedValue(undefined);
  windowMock.Close.mockReset().mockResolvedValue(undefined);
  eventsMock.On.mockReset().mockImplementation((name: string, handler: () => void) => {
    eventHandlers.set(name, handler);
    return () => {};
  });
  updateMock.mockReset().mockReturnValue({
    status: { state: 'idle', currentVersion: '0.1.0', installable: false, channel: 'stable' },
    error: undefined,
    pending: false,
    check: vi.fn(),
    install: vi.fn(),
    openReleasePage: vi.fn(),
  });
});

describe('AppTitlebar', () => {
  it('keeps the native traffic-light inset on macOS without custom window controls', async () => {
    renderTitlebar('macos');

    const header = screen.getByRole('banner');
    expect(header).toHaveAttribute('data-platform', 'macos');
    expect(header.style.paddingLeft).toBe('84px');
    expect(header.style.getPropertyValue('--wails-draggable')).toBe('drag');
    expect(screen.queryByRole('button', { name: 'Minimize window' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Maximize window' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close window' })).not.toBeInTheDocument();
    expect(screen.getByText('Dashboard')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Switch to dark theme' })).toBeInTheDocument();

    await waitFor(() => expect(windowMock.IsFullscreen).toHaveBeenCalled());
    await act(async () => {
      eventHandlers.get('common:WindowFullscreen')?.();
    });
    expect(header.style.paddingLeft).toBe('8px');
  });

  it('renders custom controls on Windows, marks non-client regions and calls Wails window APIs', async () => {
    const user = userEvent.setup();
    renderTitlebar('windows');

    const header = screen.getByRole('banner');
    expect(header).toHaveAttribute('data-platform', 'windows');
    const dragRegion = document.querySelector('[data-slot="titlebar-drag-region"]');
    expect(dragRegion).not.toBeNull();
    expect((dragRegion as HTMLElement).style.getPropertyValue('--wails-non-client-region')).toBe(
      'caption',
    );

    const minimize = screen.getByRole('button', { name: 'Minimize window' });
    const maximize = screen.getByRole('button', { name: 'Maximize window' });
    const close = screen.getByRole('button', { name: 'Close window' });
    expect(minimize.style.getPropertyValue('--wails-draggable')).toBe('no-drag');
    expect(minimize.style.getPropertyValue('--wails-non-client-region')).toBe('minimize');
    expect(maximize.style.getPropertyValue('--wails-non-client-region')).toBe('maximize');
    expect(close.style.getPropertyValue('--wails-non-client-region')).toBe('close');

    await user.click(minimize);
    expect(windowMock.Minimise).toHaveBeenCalledTimes(1);
    await user.click(maximize);
    expect(windowMock.ToggleMaximise).toHaveBeenCalledTimes(1);
    await user.click(close);
    expect(windowMock.Close).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(windowMock.IsMaximised).toHaveBeenCalled());
    await act(async () => {
      eventHandlers.get('common:WindowMaximise')?.();
    });
    expect(screen.getByRole('button', { name: 'Restore window' })).toBeInTheDocument();
    await act(async () => {
      eventHandlers.get('common:WindowUnMaximise')?.();
    });
    expect(screen.getByRole('button', { name: 'Maximize window' })).toBeInTheDocument();
  });

  it('uses JS window controls and double-click maximize on Linux', async () => {
    const user = userEvent.setup();
    renderTitlebar('linux');

    const minimize = screen.getByRole('button', { name: 'Minimize window' });
    const maximize = screen.getByRole('button', { name: 'Maximize window' });
    const close = screen.getByRole('button', { name: 'Close window' });
    expect(minimize.style.getPropertyValue('--wails-non-client-region')).toBe('');
    expect(maximize.style.getPropertyValue('--wails-non-client-region')).toBe('');
    expect(close.style.getPropertyValue('--wails-non-client-region')).toBe('');

    await user.click(minimize);
    expect(windowMock.Minimise).toHaveBeenCalledTimes(1);
    await user.click(maximize);
    expect(windowMock.ToggleMaximise).toHaveBeenCalledTimes(1);
    await user.click(close);
    expect(windowMock.Close).toHaveBeenCalledTimes(1);

    const dragRegion = document.querySelector('[data-slot="titlebar-drag-region"]') as HTMLElement;
    fireEvent.doubleClick(dragRegion);
    expect(windowMock.ToggleMaximise).toHaveBeenCalledTimes(2);
  });

  it('hides custom window controls in a plain web environment', () => {
    renderTitlebar('web');
    expect(screen.queryByRole('button', { name: 'Minimize window' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close window' })).not.toBeInTheDocument();
    expect(windowMock.IsMaximised).not.toHaveBeenCalled();
  });
});

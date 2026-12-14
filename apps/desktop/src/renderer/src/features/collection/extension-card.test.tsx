import '@testing-library/jest-dom/vitest';

import type { ExtensionStatus } from '@product-scout/contracts';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../i18n';
import { ExtensionStatusCard } from './extension-card';

const { useIpcQueryMock, useIpcEventMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  useIpcEventMock: vi.fn(),
}));

vi.mock('../../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../hooks/use-ipc-event', () => ({
  useIpcEvent: (...args: unknown[]) => useIpcEventMock(...args),
}));

function renderCard(status: ExtensionStatus | undefined): void {
  useIpcQueryMock.mockReturnValue({
    data: status,
    isLoading: status === undefined,
    error: null,
    refetch: vi.fn(),
  });
  render(
    <I18nProvider initialLocale="en">
      <ExtensionStatusCard />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  useIpcEventMock.mockReset();
});

describe('ExtensionStatusCard', () => {
  it('reports a connected channel', () => {
    renderCard({
      installed: true,
      connected: true,
      auth: 'paired',
      extensionVersion: '1.2.3',
      lastSeenAt: '2026-12-14T08:00:00.000Z',
    });

    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('Version 1.2.3')).toBeInTheDocument();
  });

  it('shows a pending pairing approval without claiming installation', () => {
    renderCard({ installed: false, connected: false, auth: 'pending' });

    expect(screen.getByText('Approval pending')).toBeInTheDocument();
    expect(screen.queryByText(/installed/i)).not.toBeInTheDocument();
  });

  it('reports a paired extension that is offline', () => {
    // The channel contract's legacy `installed` field means "paired".
    renderCard({ installed: true, connected: false, auth: 'paired' });

    expect(screen.getByText('Paired, not connected')).toBeInTheDocument();
  });

  it('reports an unpaired channel without claiming the extension is missing', () => {
    renderCard({ installed: false, connected: false, auth: 'unpaired' });

    expect(screen.getByText('Not paired')).toBeInTheDocument();
    expect(screen.queryByText(/not installed/i)).not.toBeInTheDocument();
  });
});

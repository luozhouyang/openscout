import '@testing-library/jest-dom/vitest';

import type { ExtensionStatus } from '@openscout/contracts';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ExtensionBanner } from '../../../src/features/collection/extension-banner';

const { useIpcQueryMock, useIpcEventMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  useIpcEventMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../../src/hooks/use-wails-event', () => ({
  useWailsEvent: (...args: unknown[]) => useIpcEventMock(...args),
  subscribeWailsEvent: vi.fn(() => vi.fn()),
}));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock(() => undefined);
});

function mockStatus(data: ExtensionStatus | undefined): void {
  useIpcQueryMock.mockReturnValue({ data, isLoading: false, error: null, refetch: vi.fn() });
}

function renderBanner(): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale="en">
      <ExtensionBanner />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  useIpcEventMock.mockReset();
});

describe('ExtensionBanner', () => {
  it('renders nothing while connected', () => {
    mockStatus({ installed: true, connected: true });

    renderBanner();

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('explains that tasks wait for the browser when paired but offline', () => {
    mockStatus({ installed: true, connected: false, auth: 'paired' });

    renderBanner();

    expect(screen.getByRole('status')).toHaveTextContent('paired but disconnected');
    expect(screen.getByRole('link', { name: 'Extension settings' })).toHaveAttribute(
      'href',
      '#/settings/extension',
    );
  });

  it('asks for pairing when the extension was never paired', () => {
    mockStatus({ installed: false, connected: false });

    renderBanner();

    expect(screen.getByRole('status')).toHaveTextContent('No browser extension paired yet');
  });
});

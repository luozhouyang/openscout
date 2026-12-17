import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { RootLayout } from '../../src/routes/__root';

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

beforeEach(() => {
  window.localStorage.clear();
  window.openscout = {
    on: vi.fn(() => vi.fn()),
    invoke: vi.fn(),
  } as unknown as Window['openscout'];
});

describe('RootLayout', () => {
  it('renders a single main landmark around routed content', () => {
    render(
      <RootLayout path="/dashboard">
        <p>route content</p>
      </RootLayout>,
    );

    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByText('route content')).toBeInTheDocument();
  });

  it('renders Chinese shell copy by default and switches to English', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider>
        <RootLayout path="/dashboard">
          <p>route content</p>
        </RootLayout>
      </I18nProvider>,
    );

    expect(screen.getAllByText('仪表盘').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '切换到深色主题' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'English' }));

    expect(screen.getAllByText('Dashboard').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Switch to dark theme' })).toBeInTheDocument();
    expect(window.localStorage.getItem('pi.locale')).toBe('en');
  });
});

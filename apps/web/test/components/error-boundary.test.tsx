import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider, type Locale } from '../../src/i18n';
import { ErrorBoundary, buildErrorDiagnostics } from '../../src/components/error-boundary';

const writeText = vi.fn<(text: string) => Promise<void>>();

function BrokenPage(): never {
  throw Object.assign(new Error('secret token from page content'), {
    code: 'EXTRACTION_FAILED',
  });
}

function renderBoundary(
  locale: Locale,
  children: ReactNode,
  resetKey = '/research/running',
): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale={locale}>
      <ErrorBoundary resetKey={resetKey}>{children}</ErrorBoundary>
    </I18nProvider>,
  );
}

beforeEach(() => {
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ErrorBoundary', () => {
  it('renders the Chinese fallback with a stable error code but never the raw message', () => {
    renderBoundary('zh-CN', <BrokenPage />);

    expect(screen.getByText('此页面出现问题')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '复制诊断信息' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(screen.getByText('EXTRACTION_FAILED')).toBeInTheDocument();
    expect(screen.queryByText(/secret token from page content/)).not.toBeInTheDocument();
  });

  it('renders the English fallback copy', () => {
    renderBoundary('en', <BrokenPage />);

    expect(screen.getByText('Something went wrong on this page')).toBeInTheDocument();
    expect(screen.getByText(/The page could not be rendered/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy diagnostics' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('copies redacted diagnostics containing the code and route only', async () => {
    renderBoundary('en', <BrokenPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));

    expect(writeText).toHaveBeenCalledTimes(1);
    const diagnostics = JSON.parse(writeText.mock.calls[0]?.[0] ?? '{}') as Record<string, unknown>;
    expect(diagnostics).toMatchObject({
      code: 'EXTRACTION_FAILED',
      route: '/research/running',
    });
    expect(JSON.stringify(diagnostics)).not.toContain('secret token');
    expect(JSON.stringify(diagnostics)).not.toContain('stack');
    expect(await screen.findByText('Diagnostics copied.')).toBeInTheDocument();
  });

  it('reports a localized copy failure', async () => {
    writeText.mockRejectedValue(new Error('clipboard denied'));
    renderBoundary('zh-CN', <BrokenPage />);

    fireEvent.click(screen.getByRole('button', { name: '复制诊断信息' }));

    expect(await screen.findByText('无法复制诊断信息。')).toBeInTheDocument();
  });

  it('builds an unknown-error fallback without leaking internals', () => {
    const diagnostics = JSON.parse(
      buildErrorDiagnostics('a raw crash value', {
        route: '/dashboard',
        now: new Date('2026-12-07T00:00:00.000Z'),
      }),
    ) as Record<string, unknown>;

    expect(diagnostics).toEqual({
      code: 'RENDER_ERROR',
      name: 'Error',
      route: '/dashboard',
      timestamp: '2026-12-07T00:00:00.000Z',
    });
    expect(JSON.stringify(diagnostics)).not.toContain('raw crash value');
  });

  it('clears the error when resetKey changes', async () => {
    let shouldThrow = true;
    function MaybeBroken(): ReactNode {
      if (shouldThrow) {
        throw Object.assign(new Error('route failed'), { code: 'ROUTE_FAILED' });
      }
      return <p>Recovered page</p>;
    }

    const { rerender } = renderBoundary('zh-CN', <MaybeBroken />);
    expect(screen.getByText('ROUTE_FAILED')).toBeInTheDocument();

    shouldThrow = false;
    rerender(
      <I18nProvider initialLocale="zh-CN">
        <ErrorBoundary resetKey="/research/history">
          <MaybeBroken />
        </ErrorBoundary>
      </I18nProvider>,
    );

    expect(await screen.findByText('Recovered page')).toBeInTheDocument();
  });
});

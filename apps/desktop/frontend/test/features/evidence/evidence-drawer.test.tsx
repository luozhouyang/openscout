import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Evidence } from '@openscout/contracts';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import {
  EvidenceDrawer,
  formatEvidenceConfidence,
  formatEvidenceTime,
} from '../../../src/features/evidence/evidence-drawer';

const { useIpcQueryMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

const EVIDENCE: Evidence = {
  id: 'ev-1',
  sourceType: 'marketplace',
  sourceId: 'listing-1',
  sourceUrl: 'https://www.etsy.com/listing/123',
  observedAt: '2026-12-01T10:00:00.000Z',
  collectedAt: '2026-12-02T11:00:00.000Z',
  fieldPath: 'listing.price',
  rawValue: '$24.99',
  normalizedValue: '24.99',
  methodology: 'Listing price read from the product page.',
  confidence: 0.72,
  metadata: {},
};

function mockQuery(
  data: Evidence | undefined,
  options: { isLoading?: boolean; error?: unknown } = {},
) {
  useIpcQueryMock.mockReturnValue({
    data,
    isLoading: options.isLoading ?? false,
    error: options.error ?? null,
  });
}

describe('EvidenceDrawer', () => {
  beforeEach(() => {
    useIpcQueryMock.mockReset();
  });

  it('loads evidence.get for the selected id and shows every source field', () => {
    mockQuery(EVIDENCE);

    renderEn(<EvidenceDrawer open evidenceId="ev-1" onOpenChange={vi.fn()} />);

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['evidence', 'get', { evidenceId: 'ev-1' }],
      expect.any(Function),
    );
    expect(screen.getByText('marketplace')).toBeInTheDocument();
    expect(screen.getByText('https://www.etsy.com/listing/123')).toBeInTheDocument();
    expect(screen.getByText('$24.99')).toBeInTheDocument();
    expect(screen.getByText('24.99')).toBeInTheDocument();
    expect(screen.getByText('Listing price read from the product page.')).toBeInTheDocument();
    expect(screen.getByText('72%')).toBeInTheDocument();
    expect(screen.getAllByText('ev-1').length).toBeGreaterThan(0);
    expect(screen.getByText('Observed at')).toBeInTheDocument();
    expect(screen.getByText('Collected at')).toBeInTheDocument();
  });

  it('does not query while the drawer is closed', () => {
    mockQuery(undefined);

    renderEn(<EvidenceDrawer open={false} evidenceId="ev-1" onOpenChange={vi.fn()} />);

    expect(useIpcQueryMock).not.toHaveBeenCalled();
  });

  it('shows loading and no-selection states honestly', () => {
    mockQuery(undefined, { isLoading: true });
    const { rerender } = renderEn(<EvidenceDrawer open evidenceId="ev-1" onOpenChange={vi.fn()} />);
    expect(screen.getByText('Loading evidence…')).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <EvidenceDrawer open evidenceId={undefined} onOpenChange={vi.fn()} />
      </I18nProvider>,
    );
    expect(screen.getByText('No evidence selected')).toBeInTheDocument();
  });

  it('redacts an evidence load failure', () => {
    mockQuery(undefined, {
      error: Object.assign(new Error('Bearer super-secret-token was rejected'), {
        code: 'RATE_LIMITED',
      }),
    });

    renderEn(<EvidenceDrawer open evidenceId="ev-1" onOpenChange={vi.fn()} />);

    expect(screen.getByText('RATE_LIMITED')).toBeInTheDocument();
    expect(screen.getByText('Evidence unavailable')).toBeInTheDocument();
    expect(screen.getByText(/Bearer \[REDACTED\]/)).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
  });

  it('names NOT_IMPLEMENTED as not implemented', () => {
    mockQuery(undefined, {
      error: Object.assign(new Error('evidence.get is not implemented yet'), {
        code: 'NOT_IMPLEMENTED',
      }),
    });

    renderEn(<EvidenceDrawer open evidenceId="ev-1" onOpenChange={vi.fn()} />);

    expect(screen.getByText('NOT_IMPLEMENTED')).toBeInTheDocument();
    expect(screen.getByText('Evidence retrieval is not implemented')).toBeInTheDocument();
  });

  it('lists multiple evidence items and loads the selected detail', async () => {
    useIpcQueryMock.mockImplementation((queryKey: unknown[]) => {
      const input = queryKey[2] as { evidenceId: string };
      return {
        data:
          input.evidenceId === 'ev-2'
            ? { ...EVIDENCE, id: 'ev-2', sourceType: 'manual-note', sourceUrl: undefined }
            : EVIDENCE,
        isLoading: false,
        error: null,
      };
    });
    const user = userEvent.setup();

    renderEn(
      <EvidenceDrawer
        open
        items={[
          { evidenceId: 'ev-1', context: 'Demand · 80%' },
          { evidenceId: 'ev-2', context: 'Growth · 60%' },
        ]}
        onOpenChange={vi.fn()}
      />,
    );

    expect(screen.getByRole('list', { name: 'Evidence list' })).toBeInTheDocument();
    expect(screen.getByText('Demand · 80%')).toBeInTheDocument();
    expect(screen.getByText('Growth · 60%')).toBeInTheDocument();
    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['evidence', 'get', { evidenceId: 'ev-1' }],
      expect.any(Function),
    );
    expect(screen.getByRole('button', { name: /ev-1/ })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: /ev-2/ }));

    expect(screen.getByRole('button', { name: /ev-2/ })).toHaveAttribute('aria-pressed', 'true');
    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['evidence', 'get', { evidenceId: 'ev-2' }],
      expect.any(Function),
    );
    expect(screen.getByText('manual-note')).toBeInTheDocument();
  });

  it('does not query while a multi-item drawer is closed', () => {
    mockQuery(undefined);

    renderEn(
      <EvidenceDrawer
        open={false}
        items={[{ evidenceId: 'ev-1' }, { evidenceId: 'ev-2' }]}
        onOpenChange={vi.fn()}
      />,
    );

    expect(useIpcQueryMock).not.toHaveBeenCalled();
  });

  it('formats timestamps and confidence without inventing values', () => {
    expect(formatEvidenceTime(undefined)).toBe('—');
    expect(formatEvidenceTime('not-a-date')).toBe('not-a-date');
    expect(formatEvidenceTime('2026-12-01T10:00:00.000Z')).toContain('2026');
    expect(formatEvidenceConfidence(undefined)).toBe('Not reported');
    expect(formatEvidenceConfidence(0.72)).toBe('72%');
    expect(formatEvidenceConfidence(0)).toBe('0%');
  });
});

import { render, screen } from '@testing-library/react';
import type { Evidence } from '@openscout/contracts';
import type { ReactElement } from 'react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { EvidenceButton } from '../../../src/features/evidence/evidence-button';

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
  collectedAt: '2026-12-02T11:00:00.000Z',
  fieldPath: 'listing.price',
  metadata: {},
};

describe('EvidenceButton', () => {
  beforeEach(() => {
    useIpcQueryMock.mockReset();
    useIpcQueryMock.mockImplementation((queryKey: unknown[]) => {
      const input = queryKey[2] as { evidenceId: string };
      return {
        data: { ...EVIDENCE, id: input.evidenceId },
        isLoading: false,
        error: null,
      };
    });
  });

  it('renders one button for multiple evidence items and opens a list-plus-detail drawer', async () => {
    const user = userEvent.setup();
    renderEn(
      <EvidenceButton
        ariaLabel="Demand evidence"
        items={[
          { evidenceId: 'ev-1', context: 'Demand · 80%' },
          { evidenceId: 'ev-2', context: 'Growth · 60%' },
          { evidenceId: 'ev-3', context: 'Demand · 40%' },
        ]}
      />,
    );

    const buttons = screen.getAllByRole('button', { name: 'Demand evidence' });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveTextContent('Evidence');
    expect(useIpcQueryMock).not.toHaveBeenCalled();

    await user.click(buttons[0]!);

    expect(screen.getByRole('heading', { name: 'Evidence' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Evidence list' })).toBeInTheDocument();
    expect(screen.getAllByText('ev-1').length).toBeGreaterThan(0);
    expect(screen.getByText('Demand · 80%')).toBeInTheDocument();
    expect(screen.getByText('Growth · 60%')).toBeInTheDocument();
    expect(screen.getByText('Demand · 40%')).toBeInTheDocument();
    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['evidence', 'get', { evidenceId: 'ev-1' }],
      expect.any(Function),
    );
  });

  it('disables the button when there are no evidence items', () => {
    renderEn(<EvidenceButton items={[]} ariaLabel="Demand evidence" title="No linked evidence" />);

    const button = screen.getByRole('button', { name: 'Demand evidence' });
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('Evidence');
    expect(useIpcQueryMock).not.toHaveBeenCalled();
  });
});

import type { ProductOpportunityLink } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { OpportunityLinksCard } from '../../../src/features/products/opportunity-links-card';

const { invokeIpcMock, useIpcQueryMock } = vi.hoisted(() => ({
  invokeIpcMock: vi.fn(),
  useIpcQueryMock: vi.fn(),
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

vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

const LINK: ProductOpportunityLink = {
  productId: 'p1',
  opportunityId: 'op-1',
  name: 'Linen organizer',
  score: 82,
  status: 'validated',
  origin: 'derived',
};

const OPPORTUNITIES = [
  {
    id: 'op-1',
    name: 'Linen organizer',
    targetMarkets: ['US'],
    platforms: ['etsy'],
    status: 'validated',
    score: 82,
    createdAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'op-2',
    name: 'Canvas pouch',
    targetMarkets: ['US'],
    platforms: ['etsy'],
    status: 'candidate',
    score: 65,
    createdAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'op-3',
    name: 'Travel wallet',
    targetMarkets: ['US'],
    platforms: ['etsy'],
    status: 'candidate',
    createdAt: '2026-12-01T00:00:00.000Z',
  },
];

function mockQuery(
  opportunities:
    | typeof OPPORTUNITIES
    | {
        data: unknown;
        isLoading?: boolean;
        error?: Error | null;
        refetch?: () => void;
      } = OPPORTUNITIES,
) {
  useIpcQueryMock.mockImplementation((channel: string) => {
    if (channel !== 'opportunities.list') {
      return { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    }
    if (!Array.isArray(opportunities)) {
      return {
        data: opportunities.data,
        isLoading: opportunities.isLoading ?? false,
        error: opportunities.error ?? null,
        refetch: opportunities.refetch ?? vi.fn(),
      };
    }
    return { data: opportunities, isLoading: false, error: null, refetch: vi.fn() };
  });
}

function renderCard(props: Partial<ComponentProps<typeof OpportunityLinksCard>> = {}) {
  return render(
    <I18nProvider initialLocale="en">
      <OpportunityLinksCard
        productId="p1"
        opportunities={[LINK]}
        onChanged={() => undefined}
        {...props}
      />
    </I18nProvider>,
  );
}

beforeEach(() => {
  invokeIpcMock.mockReset();
  invokeIpcMock.mockResolvedValue([]);
  useIpcQueryMock.mockReset();
  mockQuery();
});

describe('OpportunityLinksCard', () => {
  it('shows an honest unlinked state with a discovery link when nothing is linked', () => {
    renderCard({ opportunities: [] });

    expect(screen.getByText('Not linked to any opportunity')).toBeInTheDocument();
    expect(screen.queryByText('—')).not.toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'View opportunities' });
    expect(link).toHaveAttribute('href', '#/discovery/opportunities');
    expect(link.className).toContain('cursor-pointer');
  });

  it('shows Unrated (insufficient data) when a linked opportunity has no score', () => {
    renderCard({
      opportunities: [
        {
          productId: 'p1',
          opportunityId: 'op-1',
          name: 'Linen organizer',
          status: 'validated',
          origin: 'derived',
        },
      ],
    });

    expect(screen.getByText('Linen organizer')).toBeInTheDocument();
    expect(screen.getByText('Validated')).toBeInTheDocument();
    expect(screen.getByText('Derived')).toBeInTheDocument();
    expect(screen.getByText('Unrated (insufficient data)')).toBeInTheDocument();
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('lists unlinked opportunities, filters by search and adds the chosen one', async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    renderCard({ onChanged });

    await user.click(screen.getByRole('button', { name: 'Link opportunity' }));

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      'opportunities.list',
      { limit: 100 },
      expect.anything(),
    );
    const search = screen.getByLabelText('Search opportunities');
    expect(screen.getByText('Canvas pouch')).toBeInTheDocument();
    expect(screen.getByText('Travel wallet')).toBeInTheDocument();
    expect(screen.getByText('Unrated (insufficient data)')).toBeInTheDocument();
    // The already linked opportunity is filtered out of the picker list.
    expect(screen.getAllByText('Linen organizer')).toHaveLength(1);

    await user.type(search, 'pouch');
    expect(screen.getByText('Canvas pouch')).toBeInTheDocument();
    expect(screen.getByText('65')).toBeInTheDocument();
    expect(screen.queryByText('Travel wallet')).not.toBeInTheDocument();
    expect(screen.queryByText('Unrated (insufficient data)')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Canvas pouch/ }));

    expect(invokeIpcMock).toHaveBeenCalledWith('products.updateOpportunities', {
      productId: 'p1',
      add: ['op-2'],
    });
    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByLabelText('Search opportunities')).not.toBeInTheDocument();
  });

  it('removes a linked opportunity through products.updateOpportunities', async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    renderCard({ onChanged });

    await user.click(screen.getByRole('button', { name: 'Remove' }));

    expect(invokeIpcMock).toHaveBeenCalledWith('products.updateOpportunities', {
      productId: 'p1',
      remove: ['op-1'],
    });
    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledTimes(1);
    });
  });

  it('hides link and remove controls for an archived or read-only product', () => {
    renderCard({ readOnly: true });

    expect(screen.queryByRole('button', { name: 'Link opportunity' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    expect(screen.getByText('Linen organizer')).toBeInTheDocument();
  });

  it('shows a redacted error alert when an update fails', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockRejectedValue(new Error('Bearer secret-token-123 failed'));
    renderCard();

    await user.click(screen.getByRole('button', { name: 'Remove' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not update opportunity links.');
    expect(alert).toHaveTextContent('Bearer [REDACTED] failed');
    expect(alert).not.toHaveTextContent('secret-token-123');
  });

  it('shows loading, empty and redacted load-error states for the picker', async () => {
    const user = userEvent.setup();
    mockQuery({ data: undefined, isLoading: true });
    const { unmount } = renderCard();

    await user.click(screen.getByRole('button', { name: 'Link opportunity' }));
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    unmount();

    mockQuery({ data: [], isLoading: false, error: null });
    const second = renderCard();
    await user.click(screen.getByRole('button', { name: 'Link opportunity' }));
    expect(screen.getByText('No unlinked opportunities match.')).toBeInTheDocument();
    second.unmount();

    mockQuery({
      data: undefined,
      isLoading: false,
      error: new Error('sk-12345678secret failed'),
    });
    renderCard();
    await user.click(screen.getByRole('button', { name: 'Link opportunity' }));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Could not load opportunities.');
    expect(alert).not.toHaveTextContent('sk-12345678secret');
  });

  it('hints when the picker only loaded the latest 100 opportunities', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 100 }, (_, index) => ({
      id: `op-${index + 10}`,
      name: `Opportunity ${index + 10}`,
      targetMarkets: ['US'],
      platforms: ['etsy'],
      status: 'candidate',
      createdAt: '2026-12-01T00:00:00.000Z',
    }));
    mockQuery(many);
    renderCard();

    await user.click(screen.getByRole('button', { name: 'Link opportunity' }));
    expect(
      screen.getByText(
        'Only the latest 100 opportunities are loaded; view all on the discovery page.',
      ),
    ).toBeInTheDocument();
  });
});

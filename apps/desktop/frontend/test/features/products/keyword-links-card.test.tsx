import type { ProductKeywordLink } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';
import { KeywordLinksCard } from '../../../src/features/products/keyword-links-card';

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

const CONFIRMED: ProductKeywordLink = {
  productId: 'p1',
  keywordId: 'kw-1',
  term: 'linen tote',
  origin: 'manual',
  status: 'confirmed',
  confidence: 0.9,
};

const PROPOSED: ProductKeywordLink = {
  productId: 'p1',
  keywordId: 'kw-2',
  term: 'tote bag',
  origin: 'derived',
  status: 'proposed',
  confidence: 0.6,
};

const SUGGESTION = { id: 'sug-1', label: 'canvas bag', confidence: 0.55 };

function mockSuggestions(data: unknown = [SUGGESTION], refetch = vi.fn()) {
  useIpcQueryMock.mockImplementation((channel: string) =>
    channel === 'products.suggestKeywords'
      ? { data, isLoading: false, error: null, refetch }
      : { data: undefined, isLoading: false, error: null, refetch: vi.fn() },
  );
}

function renderCard(props: Partial<ComponentProps<typeof KeywordLinksCard>> = {}) {
  return render(
    <I18nProvider initialLocale="en">
      <KeywordLinksCard
        productId="p1"
        keywords={[CONFIRMED, PROPOSED]}
        onChanged={() => {}}
        {...props}
      />
    </I18nProvider>,
  );
}

beforeEach(() => {
  invokeIpcMock.mockReset();
  invokeIpcMock.mockResolvedValue([]);
  useIpcQueryMock.mockReset();
  mockSuggestions();
});

describe('KeywordLinksCard', () => {
  it('renders each linked keyword with term, origin, status and confidence', () => {
    renderCard();

    expect(screen.getByText('linen tote')).toBeInTheDocument();
    expect(screen.getByText('manual')).toBeInTheDocument();
    expect(screen.getByText('confirmed')).toBeInTheDocument();
    expect(screen.getByText('Confidence: 90%')).toBeInTheDocument();
    expect(screen.getByText('tote bag')).toBeInTheDocument();
    expect(screen.getByText('derived')).toBeInTheDocument();
    expect(screen.getByText('proposed')).toBeInTheDocument();
    expect(screen.getByText('Confidence: 60%')).toBeInTheDocument();
  });

  it('offers Confirm only for proposed links', () => {
    renderCard();

    expect(screen.getByRole('button', { name: 'Confirm keyword tote bag' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Confirm keyword linen tote' }),
    ).not.toBeInTheDocument();
  });

  it('removes a link through products.updateKeywords', async () => {
    const user = userEvent.setup();
    renderCard();

    await user.click(screen.getByRole('button', { name: 'Remove keyword linen tote' }));

    expect(invokeIpcMock).toHaveBeenCalledWith('products.updateKeywords', {
      productId: 'p1',
      remove: ['kw-1'],
    });
  });

  it('confirms a proposed link through products.updateKeywords', async () => {
    const user = userEvent.setup();
    renderCard();

    await user.click(screen.getByRole('button', { name: 'Confirm keyword tote bag' }));

    expect(invokeIpcMock).toHaveBeenCalledWith('products.updateKeywords', {
      productId: 'p1',
      confirm: ['kw-2'],
    });
  });

  it('adds a typed term with the selected market', async () => {
    const user = userEvent.setup();
    renderCard();

    await user.type(screen.getByLabelText('Keyword'), 'canvas tote');
    await chooseOption(user, screen.getByLabelText('Market'), 'DE');
    await user.click(screen.getByRole('button', { name: 'Add keyword' }));

    expect(invokeIpcMock).toHaveBeenCalledWith('products.updateKeywords', {
      productId: 'p1',
      add: [{ term: 'canvas tote', marketId: 'DE' }],
    });
  });

  it('renders suggestions with confidence and adds one by id', async () => {
    const user = userEvent.setup();
    renderCard();

    expect(screen.getByText('Suggested keywords')).toBeInTheDocument();
    expect(screen.getByText('canvas bag')).toBeInTheDocument();
    expect(screen.getByText('55%')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add suggested keyword canvas bag' }));

    expect(invokeIpcMock).toHaveBeenCalledWith('products.updateKeywords', {
      productId: 'p1',
      add: [{ keywordId: 'sug-1' }],
    });
  });

  it('notifies the parent and refetches suggestions after a successful mutation', async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    const refetch = vi.fn();
    mockSuggestions([], refetch);

    renderCard({ onChanged });
    await user.click(screen.getByRole('button', { name: 'Confirm keyword tote bag' }));

    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(refetch).toHaveBeenCalledTimes(1);
    });
  });

  it('surfaces a mutation error with role=alert', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockRejectedValue(new Error('boom'));
    renderCard();

    await user.click(screen.getByRole('button', { name: 'Remove keyword linen tote' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not update keywords.');
    expect(alert).toHaveTextContent('boom');
  });

  it('hides the add form and disables actions for an archived product', () => {
    renderCard({ readOnly: true });

    expect(screen.queryByLabelText('Keyword')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Market')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm keyword tote bag' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove keyword linen tote' })).toBeDisabled();
  });
});

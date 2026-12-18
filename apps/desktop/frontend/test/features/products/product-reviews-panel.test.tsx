import '@testing-library/jest-dom/vitest';

import type { ProductReviewSummary } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ProductReviewsPanel } from '../../../src/features/products/product-reviews-panel';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => invokeIpcMock(path, ...args));
});

const BASE_SUMMARY: ProductReviewSummary = {
  status: 'ok',
  collectedReviewCount: 2,
  declaredReviewCount: 13,
  reviewCoverage: 0.5,
  declaredAverageRating: 4.8,
  averageRating: 4.5,
  ratingDistribution: [
    { rating: 5, count: 1, ratio: 0.5 },
    { rating: 4, count: 1, ratio: 0.5 },
  ],
  aspects: [],
  analysis: {
    status: 'idle',
    analyzedReviews: 0,
    totalReviews: 0,
    pendingLlmReviews: 0,
    method: 'rule',
    llmStatus: 'not_needed',
    warnings: [],
  },
  themes: [],
  warnings: [],
  evidenceIds: [],
};

function mockSummary(summary: ProductReviewSummary): void {
  useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
    const channel = [queryKey[0], queryKey[1]].join('.');
    if (channel === 'products.getReviewSummary') {
      return { data: summary, isLoading: false, error: null, refetch: vi.fn() };
    }
    return { data: { items: [], total: 0 }, isLoading: false, error: null, refetch: vi.fn() };
  });
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
});

describe('ProductReviewsPanel rating distribution', () => {
  it('prefers the platform-declared distribution and labels its source', () => {
    mockSummary({
      ...BASE_SUMMARY,
      declaredRatingDistribution: [
        { rating: 5, ratio: 0.8, count: 10 },
        { rating: 4, ratio: 0.2 },
      ],
    });

    render(
      <I18nProvider initialLocale="en">
        <ProductReviewsPanel productId="p1" listings={[]} />
      </I18nProvider>,
    );

    expect(screen.getByText('Source: platform page')).toBeInTheDocument();
    expect(screen.getByText('80% · 10')).toBeInTheDocument();
    expect(screen.queryByText('Source: collected sample')).not.toBeInTheDocument();
  });

  it('falls back to the collected sample distribution when the platform declared none', () => {
    mockSummary(BASE_SUMMARY);

    render(
      <I18nProvider initialLocale="en">
        <ProductReviewsPanel productId="p1" listings={[]} />
      </I18nProvider>,
    );

    expect(screen.getByText('Source: collected sample')).toBeInTheDocument();
    expect(screen.queryByText('Source: platform page')).not.toBeInTheDocument();
  });

  it('shows no distribution rows when neither declared nor sample data exists', () => {
    mockSummary({
      ...BASE_SUMMARY,
      collectedReviewCount: 0,
      averageRating: undefined,
      ratingDistribution: [
        { rating: 5, count: 0, ratio: 0 },
        { rating: 4, count: 0, ratio: 0 },
      ],
    });

    render(
      <I18nProvider initialLocale="en">
        <ProductReviewsPanel productId="p1" listings={[]} />
      </I18nProvider>,
    );

    expect(screen.getByText('No rating distribution available yet.')).toBeInTheDocument();
  });
});

describe('ProductReviewsPanel manual analysis', () => {
  it('triggers product review analysis and shows provider guidance', async () => {
    const user = userEvent.setup();
    const refetchSummary = vi.fn().mockResolvedValue(undefined);
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      if (channel === 'products.getReviewSummary') {
        return {
          data: {
            ...BASE_SUMMARY,
            analysis: { ...BASE_SUMMARY.analysis!, totalReviews: 2 },
          },
          isLoading: false,
          error: null,
          refetch: refetchSummary,
        };
      }
      if (channel === 'products.getReviews') {
        return { data: { items: [], total: 0 }, isLoading: false, error: null, refetch: vi.fn() };
      }
      if (channel === 'aiProviders.list') {
        return { data: [], isLoading: false, error: null, refetch: vi.fn() };
      }
      return { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    });
    invokeIpcMock.mockResolvedValue({
      ...BASE_SUMMARY.analysis,
      status: 'queued',
    });

    render(
      <I18nProvider initialLocale="en">
        <ProductReviewsPanel productId="p1" listings={[]} />
      </I18nProvider>,
    );

    expect(screen.getByText(/No enabled AI provider is configured/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Configure AI provider' })).toHaveAttribute(
      'href',
      '#/settings/ai-providers',
    );
    await user.click(screen.getByRole('button', { name: 'Analyze reviews' }));
    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('ProductsService.AnalyzeReviews', {
        productId: 'p1',
        retryFailed: false,
      });
    });
    expect(refetchSummary).toHaveBeenCalled();
  });
});

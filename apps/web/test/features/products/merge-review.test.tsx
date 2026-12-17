import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { MergeReview, type MergeReviewGroup } from '../../../src/features/products/merge-review';

const group: MergeReviewGroup = {
  left: {
    id: 'p1',
    canonicalName: 'Linen tote A',
    status: 'provisional',
    decision: 'undecided',
    platforms: ['etsy'],
    listingCount: 1,
    priceRanges: [],
    reviewCoverage: 0,
  },
  right: {
    id: 'p2',
    canonicalName: 'Linen tote B',
    status: 'provisional',
    decision: 'undecided',
    platforms: ['temu'],
    listingCount: 1,
    priceRanges: [],
    reviewCoverage: 0,
  },
  matches: [
    {
      id: 'm1',
      sourceListingId: 'l1',
      targetListingId: 'l2',
      matchType: 'same_product',
      confidence: 0.9,
      matchingMethod: 'text_similarity',
    },
  ],
  highestConfidence: 0.9,
};

describe('MergeReview', () => {
  it('shows both products and merges into the chosen target', async () => {
    const resolve = vi.fn().mockResolvedValue({ merged: true });
    render(<MergeReview groups={[group]} onResolve={resolve} />);

    expect(screen.getByText('Linen tote A')).toBeInTheDocument();
    expect(screen.getByText('Linen tote B')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Merge into left' }));
    expect(resolve).toHaveBeenCalledWith({
      matchId: 'm1',
      action: 'merge',
      targetProductId: 'p1',
    });
  });

  it('rejects a proposal without merging', async () => {
    const resolve = vi.fn().mockResolvedValue({ merged: false });
    render(<MergeReview groups={[group]} onResolve={resolve} />);
    await userEvent.click(screen.getByRole('button', { name: 'Ignore' }));
    expect(resolve).toHaveBeenCalledWith({ matchId: 'm1', action: 'reject' });
  });
});

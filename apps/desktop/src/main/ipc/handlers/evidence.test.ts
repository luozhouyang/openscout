import type { Evidence } from '@openscout/contracts';
import { describe, expect, it, vi } from 'vitest';

import { createEvidenceIpcHandlers } from './evidence';

const EVIDENCE: Evidence = {
  id: 'ev-1',
  sourceType: 'marketplace',
  sourceId: 'listing-1',
  sourceUrl: 'https://www.etsy.com/listing/1',
  observedAt: '2026-12-01T00:00:00.000Z',
  collectedAt: '2026-12-01T01:00:00.000Z',
  fieldPath: 'price',
  rawValue: '29.99 USD',
  normalizedValue: '29.99',
  methodology: 'listing page parse',
  confidence: 0.9,
  metadata: { platform: 'etsy' },
};

describe('evidence.get', () => {
  it('returns the persisted evidence row unchanged', async () => {
    const findById = vi.fn(() => EVIDENCE);
    const handlers = createEvidenceIpcHandlers({ evidence: { findById } });

    await expect(handlers['evidence.get']({ evidenceId: 'ev-1' })).resolves.toEqual(EVIDENCE);
    expect(findById).toHaveBeenCalledWith('ev-1');
  });

  it('fails with INVALID_INPUT when the evidence does not exist', async () => {
    const handlers = createEvidenceIpcHandlers({
      evidence: { findById: () => undefined },
    });

    await expect(handlers['evidence.get']({ evidenceId: 'missing' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'not_found', evidenceId: 'missing' },
    });
  });
});

import type { ResearchArtifact } from '@openscout/contracts';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ArtifactCard } from '../../../../src/features/research/messages/artifact-card.tsx';
import { CriticCard } from '../../../../src/features/research/messages/critic-card.tsx';
import { ContractRefusalCard } from '../../../../src/features/research/messages/contract-refusal-card.tsx';
import { ResearchContextCard } from '../../../../src/features/research/messages/research-context-card.tsx';

describe('research cards', () => {
  it('shows coverage, unknowns and gaps', () => {
    render(
      <ResearchContextCard
        context={{
          research: {
            id: 'r1',
            objective: 'wall art',
            markets: [],
            platforms: [],
            constraints: {},
            status: 'open',
            createdAt: '2026-12-10T00:00:00.000Z',
          },
          coverage: { listings: 30, priced: 0.8, sellers: 5, observationPoints: 1, reviews: 0 },
          unknowns: ['growth', 'customer_segments'],
          gaps: [{ code: 'low_price_coverage', blocks: ['profit'], message: 'Only 80% priced' }],
          artifacts: [],
          notes: [],
          budget: { toolCalls: 2, collections: 1, elapsedMs: 1000 },
        }}
      />,
    );
    expect(screen.getByText(/30 条/)).toBeInTheDocument();
    expect(screen.getByText('growth')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '补这个' })).toBeInTheDocument();
  });

  it('offers both contract actions', () => {
    const onContinue = vi.fn();
    const onPublish = vi.fn();
    render(
      <ContractRefusalCard
        findings={[{ code: 'stale_artifact', severity: 'error', message: 'stale' }]}
        onContinue={onContinue}
        onPublishInconclusive={onPublish}
      />,
    );
    expect(screen.getByRole('button', { name: '继续补证据' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '按现有证据出结论' })).toBeInTheDocument();
  });

  it('lists critic findings', () => {
    render(
      <CriticCard
        findings={[{ code: 'no_trend_points', severity: 'warning', message: 'one point' }]}
        onAskAgent={vi.fn()}
      />,
    );
    expect(screen.getByText('no_trend_points')).toBeInTheDocument();
  });

  it('renders one evidence button for an artifact with evidence', () => {
    const artifact: ResearchArtifact = {
      id: 'a1',
      researchId: 'r1',
      kind: 'market',
      scope: { market: 'US' },
      output: {},
      evidenceIds: ['ev-1', 'ev-2'],
      unknowns: [],
      inputHash: 'hash',
      status: 'fresh',
      computedAt: '2026-12-10T00:00:00.000Z',
    };
    render(<ArtifactCard artifact={artifact} />);

    expect(screen.getByText('2 条证据')).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: '证据' });
    expect(buttons).toHaveLength(1);
  });

  it('hides the artifact evidence button when there is no evidence', () => {
    const artifact: ResearchArtifact = {
      id: 'a2',
      researchId: 'r1',
      kind: 'market',
      scope: { market: 'US' },
      output: {},
      evidenceIds: [],
      unknowns: [],
      inputHash: 'hash',
      status: 'fresh',
      computedAt: '2026-12-10T00:00:00.000Z',
    };
    render(<ArtifactCard artifact={artifact} />);

    expect(screen.getByText('0 条证据')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '证据' })).not.toBeInTheDocument();
  });
});

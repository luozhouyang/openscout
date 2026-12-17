import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ThinkingGroup } from '../../../src/features/agent/thinking-group';
import type { ThinkingPart } from '../../../src/features/agent/transcript-items';

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

function reasoning(id: string, text = 'considering options'): ThinkingPart {
  return { type: 'reasoning', id, text } as ThinkingPart;
}

function tool(toolCallId: string, state = 'output-available'): ThinkingPart {
  return {
    type: 'tool-lookup',
    toolCallId,
    state,
    input: { query: 'mug' },
    output: state === 'output-available' ? { ok: true } : undefined,
    // A real `approval-requested` part always carries the approval request;
    // `ApprovalCard` reads its id and optional reason.
    ...(state === 'approval-requested' ? { approval: { id: 'a1' } } : {}),
  } as unknown as ThinkingPart;
}

describe('ThinkingGroup', () => {
  it('summarizes a finished run and starts collapsed', () => {
    renderEn(<ThinkingGroup parts={[reasoning('r1'), tool('c1')]} />);

    expect(screen.getByText('Researched · 1 steps')).toBeInTheDocument();
    expect(screen.queryByText('considering options')).toBeNull();
  });

  it('opens while a step is running', () => {
    renderEn(<ThinkingGroup parts={[reasoning('r1'), tool('c1', 'input-available')]} />);

    expect(screen.getByText('Researching · 1 steps')).toBeInTheDocument();
    // The reasoning preview and the expanded body both show the text; assert
    // that at least one copy is rendered and visible.
    expect(screen.getAllByText('considering options')[0]).toBeVisible();
  });

  it('treats a streaming reasoning part as running', () => {
    const streaming = {
      type: 'reasoning',
      id: 'r1',
      text: 'considering options',
      state: 'streaming',
    } as ThinkingPart;

    renderEn(<ThinkingGroup parts={[streaming]} />);

    expect(screen.getByText('Researching · 1 steps')).toBeInTheDocument();
    expect(screen.getAllByText('considering options')[0]).toBeVisible();
  });

  it('reports an in-flight message as researching and opens it', () => {
    const streaming = {
      type: 'reasoning',
      id: 'r1',
      text: 'considering options',
      state: 'streaming',
    } as ThinkingPart;

    renderEn(<ThinkingGroup parts={[streaming]} streaming />);

    expect(screen.getByText('Researching · 1 steps')).toBeInTheDocument();
    expect(screen.getAllByText('considering options')[0]).toBeVisible();
  });

  it('reports a settled message as researched even when a part still claims streaming', () => {
    const interrupted = {
      type: 'reasoning',
      id: 'r1',
      text: 'considering options',
      state: 'streaming',
    } as ThinkingPart;

    renderEn(<ThinkingGroup parts={[interrupted]} streaming={false} />);

    // A run interrupted mid-reasoning must not pin the group to "Researching".
    expect(screen.getByText('Researched · 1 steps')).toBeInTheDocument();
    expect(screen.queryByText(/Researching/)).toBeNull();
    expect(screen.queryByText('considering options')).toBeNull();
  });

  it('reports failures in the summary', () => {
    renderEn(<ThinkingGroup parts={[reasoning('r1'), tool('c1', 'output-error')]} />);

    expect(screen.getByText('Researched · 1 steps · 1 failed')).toBeInTheDocument();
  });

  it('does not count a user denial as a failure', () => {
    renderEn(<ThinkingGroup parts={[reasoning('r1'), tool('c1', 'output-denied')]} />);

    expect(screen.getByText('Researched · 1 steps')).toBeInTheDocument();
    expect(screen.queryByText(/failed/)).toBeNull();
  });

  it('forces open while an approval is pending', () => {
    renderEn(
      <ThinkingGroup
        parts={[reasoning('r1'), tool('c1', 'approval-requested')]}
        onApprovalResponse={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible();
  });

  it('reopens a user-collapsed group when an approval arrives', async () => {
    const user = userEvent.setup();
    const { rerender } = renderEn(
      <ThinkingGroup
        parts={[reasoning('r1'), tool('c1', 'input-available')]}
        onApprovalResponse={vi.fn()}
      />,
    );

    // Collapse the running group; the user's choice wins until approval lands.
    await user.click(screen.getByRole('button', { name: /Researching · 1 steps/ }));
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();

    rerender(
      <I18nProvider initialLocale="en">
        <ThinkingGroup
          parts={[reasoning('r1'), tool('c1', 'approval-requested')]}
          onApprovalResponse={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible();
  });
});

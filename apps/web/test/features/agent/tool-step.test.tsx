import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import {
  humanizeToolName,
  toolArgSummary,
  toolCategory,
} from '../../../src/features/agent/tool-meta';
import { ToolStep } from '../../../src/features/agent/tool-step';
import type { AgentToolPart } from '../../../src/features/agent/transcript-items';

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

function donePart(overrides: Record<string, unknown> = {}): AgentToolPart {
  return {
    type: 'tool-search_listings',
    toolCallId: 'call-1',
    state: 'output-available',
    input: { query: 'ceramic mug' },
    output: { count: 2 },
    ...overrides,
  } as unknown as AgentToolPart;
}

describe('ToolStep', () => {
  it('shows one line and hides the payload until expanded', async () => {
    const user = userEvent.setup();
    renderEn(<ToolStep part={donePart()} />);

    expect(screen.getByText('Search')).toBeInTheDocument();
    expect(screen.getByText('· ceramic mug')).toBeInTheDocument();
    expect(screen.queryByText(/"count": 2/)).toBeNull();

    await user.click(screen.getByRole('button', { name: /Search/ }));

    expect(screen.getByText(/"count": 2/)).toBeVisible();
  });

  it('renders an error line with the error in the detail', async () => {
    const user = userEvent.setup();
    renderEn(
      <ToolStep
        part={donePart({
          state: 'output-error',
          output: undefined,
          errorText: 'rate limited',
        })}
      />,
    );

    expect(screen.getByText('Error')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Search/ }));
    expect(screen.getByText('rate limited')).toBeVisible();
  });

  it('keeps approval outside the disclosure', async () => {
    const onRespond = vi.fn();
    renderEn(
      <ToolStep
        part={donePart({
          state: 'approval-requested',
          output: undefined,
          approval: { id: 'a1' },
        })}
        onApprovalResponse={onRespond}
      />,
    );

    expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible();
  });

  it('truncates a payload above 8 KB behind an expand action', async () => {
    const user = userEvent.setup();
    renderEn(<ToolStep part={donePart({ output: { blob: 'x'.repeat(9_000) } })} />);

    await user.click(screen.getByRole('button', { name: /Search/ }));

    const showAll = screen.getByRole('button', { name: 'Show all' });
    await user.click(showAll);

    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull();
  });

  it('renders the denied state as neutral (pending status, not error)', () => {
    const { container } = renderEn(
      <ToolStep
        part={donePart({
          state: 'output-denied',
          output: undefined,
          approval: { id: 'a1', approved: false },
        })}
      />,
    );

    expect(screen.getByText('Denied')).toBeInTheDocument();
    const line = container.querySelector('[data-slot="trace-line"]');
    expect(line).toHaveAttribute('data-status', 'pending');
    expect(line).not.toHaveAttribute('data-status', 'error');
  });
});

describe('tool helpers', () => {
  it('humanizes namespaced tool names', () => {
    expect(humanizeToolName('mcp__sellersprite__product_research')).toBe('product research');
    expect(humanizeToolName('search_listings')).toBe('search listings');
  });

  it('picks the first useful argument', () => {
    expect(toolArgSummary({ query: 'mug', url: 'https://x' })).toBe('mug');
    expect(toolArgSummary({ listingId: 42 })).toBe('42');
    expect(toolArgSummary(null)).toBeUndefined();
  });

  it('classifies tools for the icon only', () => {
    expect(toolCategory('mcp__x__y')).toBe('mcp');
    expect(toolCategory('search_listings')).toBe('search');
    expect(toolCategory('http_fetch')).toBe('web');
    expect(toolCategory('read_file')).toBe('file');
    expect(toolCategory('unknown')).toBe('tool');
  });
});

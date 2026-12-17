import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ApprovalCard } from '../../../src/features/agent/approval-card';
import type { AgentToolPart } from '../../../src/features/agent/transcript-items';

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

function pendingPart(): AgentToolPart {
  return {
    type: 'tool-open_listing',
    toolCallId: 'call-1',
    state: 'approval-requested',
    input: { listingId: '123' },
    approval: { id: 'a1', requestReason: 'Writes to the database' },
  } as unknown as AgentToolPart;
}

describe('ApprovalCard', () => {
  it('shows the tool and its primary argument in the header', () => {
    renderEn(<ApprovalCard part={pendingPart()} onApprovalResponse={vi.fn()} />);

    expect(screen.getByText(/open listing/)).toBeInTheDocument();
    expect(screen.getByText(/· 123/)).toBeInTheDocument();
  });

  it('approves a pending call', async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();

    renderEn(<ApprovalCard part={pendingPart()} onApprovalResponse={onRespond} />);

    expect(screen.getByText('Writes to the database')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Approve' }));

    expect(onRespond).toHaveBeenCalledWith({ id: 'a1', approved: true });
  });

  it('disables both actions for the whole round trip', async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn(() => new Promise<void>(() => {}));

    renderEn(<ApprovalCard part={pendingPart()} onApprovalResponse={onRespond} />);

    const approve = screen.getByRole('button', { name: 'Approve' });
    await user.click(approve);

    expect(approve).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
  });

  it('denies without a reason', async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();

    renderEn(<ApprovalCard part={pendingPart()} onApprovalResponse={onRespond} />);

    await user.click(screen.getByRole('button', { name: 'Deny' }));
    await user.click(screen.getByRole('button', { name: 'Confirm deny' }));

    expect(onRespond).toHaveBeenCalledWith({ id: 'a1', approved: false });
  });

  it('denies with an optional reason', async () => {
    const user = userEvent.setup();
    const onRespond = vi.fn();

    renderEn(<ApprovalCard part={pendingPart()} onApprovalResponse={onRespond} />);

    await user.click(screen.getByRole('button', { name: 'Deny' }));
    await user.type(screen.getByRole('textbox', { name: 'Reason (optional)' }), 'Too risky');
    await user.click(screen.getByRole('button', { name: 'Confirm deny' }));

    expect(onRespond).toHaveBeenCalledWith({ id: 'a1', approved: false, reason: 'Too risky' });
  });

  it('shows a terminal status after the decision', () => {
    const responded = {
      ...pendingPart(),
      state: 'approval-responded',
      approval: { id: 'a1', approved: true },
    } as unknown as AgentToolPart;

    renderEn(<ApprovalCard part={responded} onApprovalResponse={vi.fn()} />);

    // The brief expected "Approved"; the shipped `agent.tool.approval.granted`
    // copy is "Approval granted.", so assert the translated terminal copy.
    expect(screen.getByText('Approval granted.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('shows the automatic badge for policy-granted calls', () => {
    const automatic = {
      type: 'tool-open_listing',
      toolCallId: 'call-auto',
      state: 'output-available',
      input: { listingId: '123' },
      output: { ok: true },
      approval: { id: 'a3', approved: true, isAutomatic: true },
    } as unknown as AgentToolPart;

    renderEn(<ApprovalCard part={automatic} onApprovalResponse={vi.fn()} />);

    expect(screen.getByText('Approved automatically.')).toBeInTheDocument();
  });

  it('renders nothing for a malformed approval request without an envelope', () => {
    const part = {
      type: 'tool-open_listing',
      toolCallId: 'call-malformed',
      state: 'approval-requested',
      input: { listingId: '123' },
    } as unknown as AgentToolPart;

    const { container } = renderEn(<ApprovalCard part={part} onApprovalResponse={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing for a tool that never asked', () => {
    const part = {
      type: 'tool-lookup',
      toolCallId: 'call-2',
      state: 'output-available',
      input: { query: 'mug' },
      output: { ok: true },
    } as unknown as AgentToolPart;

    const { container } = renderEn(<ApprovalCard part={part} onApprovalResponse={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('truncates an input above 8 KB behind Show all', async () => {
    const user = userEvent.setup();
    const blob = 'x'.repeat(9_000);
    const part = {
      ...pendingPart(),
      input: { listingId: '123', blob },
    } as unknown as AgentToolPart;

    renderEn(<ApprovalCard part={part} onApprovalResponse={vi.fn()} />);

    expect(screen.queryByText(new RegExp(blob))).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show less' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Show all' }));

    expect(screen.getByText(new RegExp(blob))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
  });
});

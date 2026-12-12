import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { invokeIpc } from '../../lib/ipc';
import { AgentSettingsPage } from './agent';

const state = vi.hoisted(() => ({ current: 'core' as 'core' | 'full' }));

vi.mock('../../lib/ipc', async () => {
  const actual = await vi.importActual<typeof import('../../lib/ipc')>('../../lib/ipc');
  return {
    ...actual,
    invokeIpc: vi.fn((channel: string, input?: { toolset?: 'core' | 'full' }) => {
      if (channel === 'settings.getToolset') {
        return Promise.resolve({ toolset: state.current });
      }
      if (channel === 'settings.updateToolset' && input?.toolset !== undefined) {
        state.current = input.toolset;
        return Promise.resolve({ toolset: state.current });
      }
      return Promise.resolve(undefined);
    }),
  };
});

function createWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  state.current = 'core';
  window.localStorage.clear();
});

describe('AgentSettingsPage', () => {
  it('reads the toolset and toggles the full toolset on', async () => {
    render(<AgentSettingsPage />, { wrapper: createWrapper() });

    const toggle = await screen.findByRole('switch');
    expect(toggle).not.toBeChecked();
    expect(screen.getByText('核心（15 个工具）')).toBeInTheDocument();

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(toggle).toBeChecked();
    });
    expect(invokeIpc).toHaveBeenCalledWith('settings.updateToolset', { toolset: 'full' });
    expect(screen.getByText('完整（37 个工具）')).toBeInTheDocument();
  });

  it('toggles back to the core toolset', async () => {
    state.current = 'full';
    render(<AgentSettingsPage />, { wrapper: createWrapper() });

    const toggle = await screen.findByRole('switch');
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(toggle).not.toBeChecked();
    });
    expect(invokeIpc).toHaveBeenCalledWith('settings.updateToolset', { toolset: 'core' });
  });
});

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { McpServersSettingsPage } from '../../../src/routes/settings/mcp-servers';

vi.mock('../../../src/features/settings/mcp-server-settings', () => ({
  McpServerSettings: () => <div data-testid="mcp-server-settings">MCP servers</div>,
}));

describe('McpServersSettingsPage', () => {
  it('wires the route to the MCP server settings feature', () => {
    render(<McpServersSettingsPage />);

    expect(screen.getByRole('heading', { name: 'MCP 服务' })).toBeInTheDocument();
    expect(screen.getByTestId('mcp-server-settings')).toBeInTheDocument();
  });
});

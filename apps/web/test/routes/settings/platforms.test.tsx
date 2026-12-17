import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PlatformsSettingsPage } from '../../../src/routes/settings/platforms';

vi.mock('../../../src/features/settings/platform-settings', () => ({
  PlatformSettings: () => <div data-testid="platform-settings">Platform settings</div>,
}));

describe('PlatformsSettingsPage', () => {
  it('wires the route to the platform settings feature', () => {
    render(<PlatformsSettingsPage />);

    expect(screen.getByTestId('platform-settings')).toBeInTheDocument();
  });
});

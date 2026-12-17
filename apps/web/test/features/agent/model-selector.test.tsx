import type { AiProvider } from '@openscout/contracts';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { ModelSelector } from '../../../src/features/agent/model-selector';

function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

const providers: AiProvider[] = [
  {
    id: 'p1',
    name: 'OpenAI',
    kind: 'openai',
    model: 'gpt-5',
    enabled: true,
    hasApiKey: true,
  },
  {
    id: 'p2',
    name: 'Local',
    kind: 'ollama',
    model: 'llama3',
    enabled: true,
    hasApiKey: false,
  },
];

describe('ModelSelector', () => {
  it('shows the selected provider and its reasoning levels', async () => {
    const user = userEvent.setup();
    renderEn(
      <ModelSelector
        providers={providers}
        providerId="p1"
        reasoning="medium"
        onProviderChange={vi.fn()}
        onReasoningChange={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: /OpenAI · gpt-5/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Medium/ }));
    // Base UI opens the menu in an animation frame after mousedown, so retry.
    expect(await screen.findByRole('menuitemradio', { name: 'High' })).toBeInTheDocument();
  });

  it('hides the effort menu for a provider without reasoning levels', () => {
    renderEn(
      <ModelSelector
        providers={providers}
        providerId="p2"
        reasoning="medium"
        onProviderChange={vi.fn()}
        onReasoningChange={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: /Medium/ })).toBeNull();
  });

  it('links to settings when no provider is enabled', () => {
    renderEn(
      <ModelSelector
        providers={[]}
        reasoning="medium"
        onProviderChange={vi.fn()}
        onReasoningChange={vi.fn()}
      />,
    );

    expect(screen.getByText('No AI provider configured')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open settings' })).toHaveAttribute(
      'href',
      '#/settings/ai-providers',
    );
  });
});

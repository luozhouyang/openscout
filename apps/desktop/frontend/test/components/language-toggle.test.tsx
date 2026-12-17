import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { I18nProvider, LOCALE_STORAGE_KEY } from '../../src/i18n';
import { LanguageToggle } from '../../src/components/language-toggle';

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.lang = '';
});

describe('LanguageToggle', () => {
  it('renders two labelled choices and marks the active locale', () => {
    render(
      <I18nProvider>
        <LanguageToggle />
      </I18nProvider>,
    );

    expect(screen.getByRole('group', { name: '语言' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '中文' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('switches to English and persists the preference', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider>
        <LanguageToggle />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'English' }));

    expect(screen.getByRole('group', { name: 'Language' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('starts from a persisted English locale and can switch back', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
    const user = userEvent.setup();
    render(
      <I18nProvider>
        <LanguageToggle />
      </I18nProvider>,
    );

    expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: '中文' }));

    expect(screen.getByRole('group', { name: '语言' })).toBeInTheDocument();
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');
  });
});

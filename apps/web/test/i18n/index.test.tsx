import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { LanguageToggle } from '../../src/components/language-toggle';
import {
  DEFAULT_LOCALE,
  I18nProvider,
  LOCALE_STORAGE_KEY,
  translate,
  useT,
  type TranslationParams,
} from '../../src/i18n/index';

interface ProbeProps {
  messageKey?: string;
  params?: TranslationParams;
}

function Probe({ messageKey = 'common.nav.dashboard', params }: ProbeProps) {
  const t = useT();
  return <span data-testid="probe">{t(messageKey, params)}</span>;
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.lang = '';
});

describe('i18n foundation', () => {
  it('defaults to zh-CN and marks the document language', () => {
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );

    expect(DEFAULT_LOCALE).toBe('zh-CN');
    expect(screen.getByTestId('probe')).toHaveTextContent('仪表盘');
    expect(document.documentElement.lang).toBe('zh-CN');
  });

  it('honours a persisted locale from localStorage', () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );

    expect(screen.getByTestId('probe')).toHaveTextContent('Dashboard');
    expect(document.documentElement.lang).toBe('en');
  });

  it('switches language immediately and persists the choice', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider>
        <Probe />
        <LanguageToggle />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'English' }));

    expect(screen.getByTestId('probe')).toHaveTextContent('Dashboard');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    expect(document.documentElement.lang).toBe('en');

    await user.click(screen.getByRole('button', { name: '中文' }));

    expect(screen.getByTestId('probe')).toHaveTextContent('仪表盘');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');
    expect(document.documentElement.lang).toBe('zh-CN');
  });

  it('interpolates named params and leaves unknown params intact', () => {
    expect(translate('zh-CN', 'common.dashboard.collection.pending', { count: 3 })).toBe(
      '待处理任务 3 个',
    );
    expect(translate('en', 'common.dashboard.collection.pending', { count: 2 })).toBe(
      '2 pending tasks',
    );
    expect(translate('en', 'common.dashboard.score', { score: 91 })).toBe('score 91');
    expect(translate('en', 'common.dashboard.score')).toBe('score {score}');
  });

  it('falls back to the key for unknown messages', () => {
    render(
      <I18nProvider>
        <Probe messageKey="common.missing.key" />
      </I18nProvider>,
    );

    expect(screen.getByTestId('probe')).toHaveTextContent('common.missing.key');
    expect(translate('en', 'does.not.exist')).toBe('does.not.exist');
  });

  it('renders default-locale copy without a provider', () => {
    render(<Probe />);

    expect(screen.getByTestId('probe')).toHaveTextContent('仪表盘');
  });
});

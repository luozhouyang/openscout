import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { NotFoundPage } from '../../src/routes/not-found';

describe('NotFoundPage', () => {
  it('renders the Chinese not-found copy', () => {
    render(
      <I18nProvider initialLocale="zh-CN">
        <NotFoundPage />
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { name: '页面未找到' })).toBeInTheDocument();
    expect(screen.getByText('请求的工作区路由不存在。')).toBeInTheDocument();
    expect(screen.getByText('此处没有对应页面')).toBeInTheDocument();
    expect(screen.getByText(/使用侧边栏打开一个工作区/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '前往仪表盘' })).toHaveAttribute('href', '#/dashboard');
  });

  it('renders the English not-found copy', () => {
    render(
      <I18nProvider initialLocale="en">
        <NotFoundPage />
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByText('The requested workspace route does not exist.')).toBeInTheDocument();
    expect(screen.getByText('Nothing is routed here')).toBeInTheDocument();
    expect(screen.getByText(/Use the sidebar to open a workspace/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Dashboard' })).toHaveAttribute(
      'href',
      '#/dashboard',
    );
  });
});

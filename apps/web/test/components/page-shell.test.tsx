import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { RoutePlaceholder } from '../../src/components/page-shell';

describe('RoutePlaceholder', () => {
  it('renders the Chinese placeholder copy', () => {
    render(
      <I18nProvider initialLocale="zh-CN">
        <RoutePlaceholder title="趋势产品" description="正在追踪上升中的产品。" />
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { name: '趋势产品' })).toBeInTheDocument();
    expect(screen.getByText('正在追踪上升中的产品。')).toBeInTheDocument();
    expect(screen.getByText('尚未接入')).toBeInTheDocument();
    expect(screen.getByText(/该工作区已完成路由配置/)).toBeInTheDocument();
  });

  it('renders the English placeholder copy', () => {
    render(
      <I18nProvider initialLocale="en">
        <RoutePlaceholder title="Trending Products" description="Tracking products on the rise." />
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { name: 'Trending Products' })).toBeInTheDocument();
    expect(screen.getByText('Tracking products on the rise.')).toBeInTheDocument();
    expect(screen.getByText('Not connected yet')).toBeInTheDocument();
    expect(screen.getByText(/This workspace is routed and ready/)).toBeInTheDocument();
  });
});

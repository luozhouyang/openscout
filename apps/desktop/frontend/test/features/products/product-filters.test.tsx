import type { Platform } from '@openscout/contracts';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ProductFilters, type ProductSort } from '../../../src/features/products/product-filters';
import { I18nProvider } from '../../../src/i18n';

const PLATFORMS = [{ id: 'etsy', displayName: 'Etsy' }] as unknown as Platform[];

function renderFilters(
  props: {
    platformId?: string;
    keywordId?: string;
    sort?: ProductSort;
    locale?: 'en' | 'zh-CN';
  } = {},
) {
  return render(
    <I18nProvider initialLocale={props.locale ?? 'zh-CN'}>
      <ProductFilters
        platforms={PLATFORMS}
        platformId={props.platformId ?? ''}
        onPlatformChange={vi.fn()}
        keywordId={props.keywordId ?? ''}
        keywordFacets={[]}
        onKeywordChange={vi.fn()}
        sort={props.sort ?? 'lastSeen'}
        onSortChange={vi.fn()}
        query={undefined}
        onSearch={vi.fn()}
        onClearAll={vi.fn()}
      />
    </I18nProvider>,
  );
}

describe('ProductFilters', () => {
  it('shows localized labels on every select trigger in Chinese', () => {
    renderFilters();

    expect(screen.getByRole('combobox', { name: '平台' })).toHaveTextContent('全部平台');
    expect(screen.getByRole('combobox', { name: '关键词' })).toHaveTextContent('全部关键词');
    expect(screen.getByRole('combobox', { name: '排序' })).toHaveTextContent('最近采集');
  });

  it('shows the localized option label after choosing a value', async () => {
    const user = userEvent.setup();
    renderFilters({ locale: 'en' });

    const sortTrigger = screen.getByRole('combobox', { name: 'Sort' });
    expect(sortTrigger).toHaveTextContent('Last seen');
    await user.click(sortTrigger);
    await user.click(await screen.findByRole('option', { name: 'Reviews' }));
    expect(screen.getByRole('combobox', { name: 'Platform' })).toHaveTextContent('All platforms');
  });
});

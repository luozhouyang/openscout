import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  OPS_DEFAULT_PAGE_SIZE,
  OPS_PAGE_SIZE_OPTIONS,
  OpsPagination,
  useCursorPager,
} from '../../../src/features/ops/shared/pagination';
import {
  fetchPlatformCatalog,
  platformLabel,
  platformOptions,
} from '../../../src/features/ops/shared/connections';
import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';

const { bindingInvokeMock } = vi.hoisted(() => ({
  bindingInvokeMock: vi.fn(),
}));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => bindingInvokeMock(path, ...args));
});

function renderPagination(overrides: Partial<Parameters<typeof OpsPagination>[0]> = {}) {
  const onPrevious = vi.fn();
  const onNext = vi.fn();
  const onPageSizeChange = vi.fn();
  const props = {
    page: 2,
    pageSize: OPS_DEFAULT_PAGE_SIZE,
    total: 42,
    hasPrevious: true,
    hasNext: true,
    onPrevious,
    onNext,
    onPageSizeChange,
    ...overrides,
  };
  const result = render(
    <I18nProvider initialLocale="en">
      <OpsPagination {...props} />
    </I18nProvider>,
  );
  return { ...result, props, onPrevious, onNext, onPageSizeChange };
}

beforeEach(() => {
  bindingInvokeMock.mockReset();
  window.localStorage.clear();
});

describe('OpsPagination', () => {
  it('exposes page size options and the default page size', () => {
    expect(OPS_PAGE_SIZE_OPTIONS).toEqual([10, 20, 50, 100]);
    expect(OPS_DEFAULT_PAGE_SIZE).toBe(20);
  });

  it('disables unavailable navigation buttons and fires callbacks on click', async () => {
    const user = userEvent.setup();

    const first = renderPagination({ hasPrevious: false, hasNext: true });
    const previous = screen.getByRole('button', { name: 'Previous' });
    const next = screen.getByRole('button', { name: 'Next' });
    expect(previous).toBeDisabled();
    expect(next).toBeEnabled();
    await user.click(next);
    expect(first.onNext).toHaveBeenCalledTimes(1);
    expect(first.onPrevious).not.toHaveBeenCalled();
    first.unmount();

    const second = renderPagination({ hasPrevious: true, hasNext: false });
    const previousSecond = screen.getByRole('button', { name: 'Previous' });
    const nextSecond = screen.getByRole('button', { name: 'Next' });
    expect(previousSecond).toBeEnabled();
    expect(nextSecond).toBeDisabled();
    await user.click(previousSecond);
    expect(second.onPrevious).toHaveBeenCalledTimes(1);
    expect(second.onNext).not.toHaveBeenCalled();
  });

  it('renders page and total labels and changes the page size', async () => {
    const user = userEvent.setup();
    const { onNext, onPageSizeChange } = renderPagination({
      page: 2,
      total: 42,
      hasPrevious: true,
      hasNext: true,
    });

    expect(screen.getByText('Page 2')).toBeInTheDocument();
    expect(screen.getByText('42 total')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(onNext).toHaveBeenCalledTimes(1);

    await chooseOption(user, screen.getByRole('combobox', { name: 'Rows per page' }), '50');
    expect(onPageSizeChange).toHaveBeenCalledWith(50);
  });

  it('omits the total label when total is undefined', () => {
    render(
      <I18nProvider initialLocale="en">
        <OpsPagination
          page={1}
          pageSize={OPS_DEFAULT_PAGE_SIZE}
          hasPrevious={false}
          hasNext={false}
          onPrevious={() => undefined}
          onNext={() => undefined}
          onPageSizeChange={() => undefined}
        />
      </I18nProvider>,
    );
    expect(screen.queryByText(/total$/)).not.toBeInTheDocument();
  });
});

describe('useCursorPager', () => {
  it('walks a cursor stack forward and backward and resets on page size change', () => {
    const { result } = renderHook(() => useCursorPager());

    expect(result.current.page).toBe(1);
    expect(result.current.pageSize).toBe(OPS_DEFAULT_PAGE_SIZE);
    expect(result.current.cursor).toBeUndefined();
    expect(result.current.canGoPrevious).toBe(false);

    act(() => result.current.goNext('c2'));
    expect(result.current.page).toBe(2);
    expect(result.current.cursor).toBe('c2');
    expect(result.current.canGoPrevious).toBe(true);

    act(() => result.current.goNext('c3'));
    expect(result.current.page).toBe(3);
    expect(result.current.cursor).toBe('c3');

    act(() => result.current.goPrevious());
    expect(result.current.page).toBe(2);
    expect(result.current.cursor).toBe('c2');

    act(() => result.current.goPrevious());
    expect(result.current.page).toBe(1);
    expect(result.current.cursor).toBeUndefined();
    expect(result.current.canGoPrevious).toBe(false);

    act(() => result.current.goNext('c2'));
    act(() => result.current.reset());
    expect(result.current.page).toBe(1);
    expect(result.current.cursor).toBeUndefined();

    act(() => result.current.goNext('c2'));
    act(() => result.current.setPageSize(50));
    expect(result.current.page).toBe(1);
    expect(result.current.pageSize).toBe(50);
    expect(result.current.cursor).toBeUndefined();
  });

  it('accepts an initial page size', () => {
    const { result } = renderHook(() => useCursorPager(10));
    expect(result.current.pageSize).toBe(10);
    expect(result.current.page).toBe(1);
  });
});

describe('platform helpers', () => {
  it('builds deduplicated options in catalog order then connection order', () => {
    const options = platformOptions(
      [
        { platform: 'etsy', displayName: 'Etsy' },
        { platform: 'amazon', displayName: '' },
      ] as never,
      [
        { platform: 'etsy' },
        { platform: 'woocommerce' },
        { platform: 'amazon' },
        { platform: 'shopify' },
      ] as never,
    );

    expect(options).toEqual([
      { value: 'etsy', label: 'Etsy' },
      { value: 'amazon', label: 'amazon' },
      { value: 'woocommerce', label: 'woocommerce' },
      { value: 'shopify', label: 'shopify' },
    ]);
  });

  it('resolves platform labels from the catalog with a raw fallback', () => {
    const catalog = [{ platform: 'etsy', displayName: 'Etsy' }] as never;
    expect(platformLabel('etsy', catalog)).toBe('Etsy');
    expect(platformLabel('amazon', catalog)).toBe('amazon');
  });

  it('fetches the platform catalog and normalizes null to an empty array', async () => {
    bindingInvokeMock.mockResolvedValueOnce([{ platform: 'etsy', displayName: 'Etsy' }]);
    await expect(fetchPlatformCatalog()).resolves.toEqual([
      { platform: 'etsy', displayName: 'Etsy' },
    ]);
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.GetPlatformCatalog');

    bindingInvokeMock.mockResolvedValueOnce(null);
    await expect(fetchPlatformCatalog()).resolves.toEqual([]);
  });
});

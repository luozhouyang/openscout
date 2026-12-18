import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { OptionsSelect } from './options-select';

describe('OptionsSelect', () => {
  it('shows the chosen option label on the trigger and emits the chosen value', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <OptionsSelect
        value="search"
        onChange={onChange}
        options={[
          { value: 'search', label: '关键词搜索' },
          { value: 'listing_detail', label: '采集商品详情' },
        ]}
      />,
    );

    const trigger = screen.getByRole('combobox');
    expect(trigger).toHaveTextContent('关键词搜索');
    await user.click(trigger);
    await user.click(await screen.findByRole('option', { name: '采集商品详情' }));
    expect(onChange).toHaveBeenCalledWith('listing_detail');
  });

  it('supports an empty-string option without showing a raw sentinel', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <OptionsSelect
        value=""
        onChange={onChange}
        options={[
          { value: '', label: '任意登录状态' },
          { value: 'authenticated', label: '已登录' },
        ]}
      />,
    );

    const trigger = screen.getByRole('combobox');
    expect(trigger).toHaveTextContent('任意登录状态');
    await user.click(trigger);
    await user.click(await screen.findByRole('option', { name: '已登录' }));
    expect(onChange).toHaveBeenCalledWith('authenticated');
  });
});

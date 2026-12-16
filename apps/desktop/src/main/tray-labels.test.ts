import { describe, expect, it } from 'vitest';

import { trayLabelsFor } from './tray-labels.ts';

describe('trayLabelsFor', () => {
  it('uses Chinese labels for Chinese locales', () => {
    expect(trayLabelsFor('zh-CN')).toMatchObject({
      show: '显示主窗口',
      hide: '隐藏窗口',
      quit: '退出',
    });
  });

  it('falls back to English for every other locale', () => {
    expect(trayLabelsFor('en-US')).toMatchObject({
      show: 'Show window',
      hide: 'Hide window',
      quit: 'Quit',
    });
    expect(trayLabelsFor('de-DE').quit).toBe('Quit');
  });

  it('has a hint body in every locale', () => {
    expect(trayLabelsFor('zh-CN').hintBody.length).toBeGreaterThan(0);
    expect(trayLabelsFor('en-US').hintBody.length).toBeGreaterThan(0);
    expect(trayLabelsFor('de-DE').hintBody.length).toBeGreaterThan(0);
  });

  it('keeps the product name in the tooltip for every locale', () => {
    expect(trayLabelsFor('zh-CN').tooltip).toBe('Product Intelligence');
    expect(trayLabelsFor('en-US').tooltip).toBe('Product Intelligence');
  });
});

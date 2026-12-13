import { describe, expect, it } from 'vitest';

import { hasMessage, resolveLocale, translate } from './i18n';

describe('extension i18n', () => {
  it('resolves explicit and system preferences', () => {
    expect(resolveLocale('zh-CN')).toBe('zh-CN');
    expect(resolveLocale('en')).toBe('en');
    const system = resolveLocale('system');
    expect(system === 'zh-CN' || system === 'en').toBe(true);
  });

  it('translates and interpolates parameters', () => {
    expect(translate('zh-CN', 'popup.records', { count: 3 })).toBe('3 条记录');
    expect(translate('en', 'popup.records', { count: 3 })).toBe('3 records');
  });

  it('has zh/en copy for the page tools', () => {
    const keys = [
      'popup.debugTitle',
      'popup.debugDevOnly',
      'popup.debugToggle',
      'popup.debugHint',
      'popup.debugOff',
      'popup.debugCount',
      'popup.debugCountDropped',
      'popup.debugNoPage',
      'popup.debugUnavailable',
      'popup.debugExport',
      'popup.debugExporting',
      'popup.debugEnabledHint',
      'popup.debugCleared',
      'popup.debugEmpty',
      'popup.debugExported',
      'popup.debugExportFailed',
      'popup.probe',
      'popup.probeRunning',
      'popup.probeOpenPage',
      'popup.probeUnavailable',
      'popup.probePageType.search',
      'popup.probePageType.listing',
      'popup.probePageType.seller',
      'popup.probeSummary',
      'popup.probeUnsupported',
      'popup.probeUnknownPage',
      'popup.probeBlocked',
      'popup.probeNotImplemented',
      'popup.probeFailed',
      'popup.probeNoContent',
      'popup.probeRefreshFailed',
    ];
    for (const key of keys) {
      expect(hasMessage(key)).toBe(true);
      expect(translate('en', key)).not.toBe(key);
    }
    expect(
      translate('zh-CN', 'popup.probeSummary', {
        count: 24,
        completeness: 78,
        fields: 8,
        total: 9,
        warnings: 2,
      }),
    ).toBe('24 条 · 完整度 78% · 字段 8/9 · 2 条警告');
    expect(
      translate('en', 'popup.probeSummary', {
        count: 24,
        completeness: 78,
        fields: 8,
        total: 9,
        warnings: 2,
      }),
    ).toBe('24 items · 78% complete · fields 8/9 · 2 warnings');
  });

  it('names Amazon in the supported-platform copy for both locales', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const note = translate(locale, 'options.platformsNote');
      expect(note).toContain('Amazon');
      expect(note).toContain('Etsy');
      expect(note).toContain('Temu');
    }
  });

  it('has re-authorization copy in both locales', () => {
    for (const key of [
      'popup.ctaReauthorize',
      'options.reauthorize',
      'options.reauthorizeRequested',
      'guidance.reauthorize.pairing',
    ]) {
      expect(hasMessage(key)).toBe(true);
      expect(translate('en', key)).not.toBe(key);
    }
    expect(translate('zh-CN', 'popup.ctaReauthorize')).toBe('重新授权');
    expect(translate('en', 'popup.ctaReauthorize')).toBe('Re-authorize');
  });

  it('has task error summaries in both locales', () => {
    for (const key of [
      'popup.taskError.generic',
      'popup.taskError.CAPTCHA',
      'popup.taskError.EXTRACTION_FAILED',
      'popup.taskError.RATE_LIMITED',
    ]) {
      expect(hasMessage(key)).toBe(true);
      expect(translate('en', key)).not.toBe(key);
    }
    expect(translate('zh-CN', 'popup.taskError.generic')).toBe('采集失败，请稍后重试。');
  });

  it('falls back to Chinese and reports known keys', () => {
    expect(translate('en', 'missing.key')).toBe('missing.key');
    expect(hasMessage('popup.title')).toBe(true);
    expect(hasMessage('missing.key')).toBe(false);
  });
});

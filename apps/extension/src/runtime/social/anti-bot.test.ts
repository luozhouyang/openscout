import { describe, expect, it } from 'vitest';

import { detectSocialAntiBot } from './anti-bot.ts';

describe('detectSocialAntiBot', () => {
  it('detects explicit captcha pages', () => {
    const actionPhrase = detectSocialAntiBot({
      bodyText: 'Before continuing, verify that you are a human.',
    });
    expect(actionPhrase?.code).toBe('CAPTCHA');
    expect(actionPhrase?.message).toMatch(/human verification/iu);

    expect(detectSocialAntiBot({ title: 'Captcha required' })?.code).toBe('CAPTCHA');
    expect(detectSocialAntiBot({ title: 'CAPTCHA REQUIRED' })?.code).toBe('CAPTCHA');
    expect(detectSocialAntiBot({ title: '请完成人机验证' })?.code).toBe('CAPTCHA');
    expect(detectSocialAntiBot({ title: '请完成验证' })?.code).toBe('CAPTCHA');
  });

  it('detects challenge and unusual-traffic pages', () => {
    expect(detectSocialAntiBot({ title: 'Security challenge' })?.code).toBe('CHALLENGE');
    expect(
      detectSocialAntiBot({
        bodyText: 'We have detected unusual   traffic from your network.',
      })?.code,
    ).toBe('CHALLENGE');
    expect(detectSocialAntiBot({ bodyText: '检测到异常流量，请稍后再试。' })?.code).toBe(
      'CHALLENGE',
    );
  });

  it('detects access-denied and temporarily blocked pages', () => {
    expect(detectSocialAntiBot({ title: 'Access denied' })?.code).toBe('ACCESS_DENIED');
    expect(detectSocialAntiBot({ bodyText: 'Your network is temporarily blocked.' })?.code).toBe(
      'ACCESS_DENIED',
    );
    expect(detectSocialAntiBot({ title: '访问受限' })?.code).toBe('ACCESS_DENIED');
  });

  it('detects explicit login walls without treating a normal login link as a wall', () => {
    expect(detectSocialAntiBot({ title: 'Log in | TikTok' })?.code).toBe('LOGIN_REQUIRED');
    expect(
      detectSocialAntiBot({
        title: 'TikTok - Make Your Day',
        bodyText: 'Log in to search for popular content. Use QR code or phone or email.',
      })?.code,
    ).toBe('LOGIN_REQUIRED');
    expect(
      detectSocialAntiBot({
        title: 'ceramic mug - YouTube',
        bodyText: 'Log in Sign up Ceramic Mug Review 12K views',
      }),
    ).toBeUndefined();
    expect(
      detectSocialAntiBot({
        title: 'ceramic mug - YouTube',
        bodyText: "Sign in to confirm you're not a bot. This helps protect our community.",
      })?.code,
    ).toBe('LOGIN_REQUIRED');
    expect(
      detectSocialAntiBot({
        title: 'Post',
        bodyText: 'Log in to comment on this post.',
      }),
    ).toBeUndefined();
  });

  it('returns undefined for empty input', () => {
    expect(detectSocialAntiBot({})).toBeUndefined();
    expect(detectSocialAntiBot({ title: '', bodyText: '' })).toBeUndefined();
    expect(detectSocialAntiBot({ title: '   \n\t', bodyText: '\n   ' })).toBeUndefined();
  });

  it('rejects prose titles that merely contain weak marker words', () => {
    for (const title of [
      'Challenge of the week',
      'The challenge of remote work',
      '验证你的邮箱地址',
      '身份验证失败',
    ]) {
      expect(detectSocialAntiBot({ title })).toBeUndefined();
    }
  });

  it('rejects a normal post that merely mentions captchas and challenges', () => {
    const normalPost = {
      title: 'Weekly product notes',
      bodyText:
        'We discussed captchas, challenges and access control in this week’s design review. Nothing here is blocked.',
    };

    expect(detectSocialAntiBot(normalPost)).toBeUndefined();
  });

  it('rejects a long article that contains the word captcha', () => {
    const longTitle = 'Understanding captcha systems and their impact on everyday browsing. '
      .repeat(3)
      .trim();
    const longBody = 'captcha '.repeat(200).trim();

    expect(longTitle.length).toBeGreaterThan(160);
    expect(detectSocialAntiBot({ title: longTitle, bodyText: longBody })).toBeUndefined();
  });

  it('accepts a long article whose title is an actionable phrase', () => {
    const longBody = 'captcha '.repeat(200).trim();

    expect(detectSocialAntiBot({ title: 'Verify you are human', bodyText: longBody })?.code).toBe(
      'CAPTCHA',
    );
  });

  it('caps the scanned title to 160 characters before matching', () => {
    // The phrase is fully inside the first 160 characters, so it is inspected
    // even though the title itself is much longer.
    const withinCap = `${'x'.repeat(130)} verify you are human ${'y'.repeat(100)}`;
    expect(withinCap.length).toBeGreaterThan(160);
    expect(detectSocialAntiBot({ title: withinCap })?.code).toBe('CAPTCHA');

    // The phrase starts after the cap and can no longer trigger a match.
    const beyondCap = `${'x'.repeat(160)} verify you are human`;
    expect(beyondCap.length).toBeGreaterThan(160);
    expect(detectSocialAntiBot({ title: beyondCap })).toBeUndefined();
  });

  it('only inspects the first 2,000 characters of body text', () => {
    const beforeCap = detectSocialAntiBot({
      bodyText: `verify you are human ${'x'.repeat(5_000)}`,
    });
    expect(beforeCap?.code).toBe('CAPTCHA');

    const afterCap = detectSocialAntiBot({
      bodyText: `${'x'.repeat(2_000)} verify you are human`,
    });
    expect(afterCap).toBeUndefined();
  });

  it('reports only bounded stable messages', () => {
    for (const source of [
      { title: 'Captcha required' },
      { bodyText: 'unusual traffic' },
      { title: 'Access denied' },
    ]) {
      const found = detectSocialAntiBot(source);
      expect(found?.message.length).toBeGreaterThan(0);
      expect(found?.message.length).toBeLessThanOrEqual(200);
    }
  });
});

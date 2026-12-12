// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  composeLoginTimeoutMessage,
  DEFAULT_LOGIN_TIMEOUT_MS,
  MAX_LOGIN_TIMEOUT_MS,
  parseLoginTimeoutMs,
  parseRecordArgs,
  resolveLoginWait,
} from './record.ts';

/**
 * Unit coverage for recorder argument validation and the login-wait decision.
 * The real `page.waitForSelector` wait is a browser integration path: it is
 * verified by a headed smoke run, not by these tests, so no Chromium launches
 * here and no profile, cookies or headers are touched.
 */

const BASE_ARGS = ['--platform', 'x', '--url', 'https://x.com/search?q=ceramic%20mug'];

describe('parseRecordArgs', () => {
  it('keeps the existing defaults when login options are absent', () => {
    expect(parseRecordArgs(BASE_ARGS)).toEqual({
      platform: 'x',
      url: 'https://x.com/search?q=ceramic%20mug',
      headed: true,
      waitMs: 8_000,
      allowlist: [],
      loginTimeoutMs: DEFAULT_LOGIN_TIMEOUT_MS,
    });
  });

  it('parses --login-selector and --login-timeout-ms', () => {
    expect(
      parseRecordArgs([
        ...BASE_ARGS,
        '--login-selector',
        '#composer',
        '--login-timeout-ms',
        '120000',
      ]),
    ).toMatchObject({
      loginSelector: '#composer',
      loginTimeoutMs: 120_000,
    });
  });

  it('accepts --name=value forms and trims the selector', () => {
    expect(
      parseRecordArgs([
        ...BASE_ARGS,
        '--login-selector=  [data-testid="SideNav_AccountSwitcher_Button"]  ',
        '--login-timeout-ms=60000',
      ]),
    ).toMatchObject({
      loginSelector: '[data-testid="SideNav_AccountSwitcher_Button"]',
      loginTimeoutMs: 60_000,
    });
  });

  it('defaults the login timeout to five minutes and accepts the maximum', () => {
    expect(parseRecordArgs([...BASE_ARGS, '--login-selector', '#composer'])).toMatchObject({
      loginTimeoutMs: DEFAULT_LOGIN_TIMEOUT_MS,
    });
    expect(DEFAULT_LOGIN_TIMEOUT_MS).toBe(300_000);
    expect(
      parseRecordArgs([
        '--login-selector',
        '#composer',
        '--login-timeout-ms',
        '1800000',
        ...BASE_ARGS,
      ]),
    ).toMatchObject({ loginTimeoutMs: MAX_LOGIN_TIMEOUT_MS });
    expect(MAX_LOGIN_TIMEOUT_MS).toBe(1_800_000);
  });

  it('rejects an empty login selector or a missing option value', () => {
    expect(() => parseRecordArgs([...BASE_ARGS, '--login-selector='])).toThrow(
      /--login-selector must be a non-empty CSS selector/,
    );
    expect(() => parseRecordArgs([...BASE_ARGS, '--login-selector', '   '])).toThrow(
      /--login-selector must be a non-empty CSS selector/,
    );
    expect(() => parseRecordArgs([...BASE_ARGS, '--login-selector'])).toThrow(
      /--login-selector requires a value/,
    );
    expect(() => parseRecordArgs([...BASE_ARGS, '--login-timeout-ms'])).toThrow(
      /--login-timeout-ms requires a value/,
    );
  });

  it('rejects a login timeout without a login selector', () => {
    expect(() => parseRecordArgs([...BASE_ARGS, '--login-timeout-ms', '60000'])).toThrow(
      /--login-timeout-ms requires --login-selector/,
    );
    expect(() => parseRecordArgs([...BASE_ARGS, '--login-timeout-ms=60000'])).toThrow(
      /--login-timeout-ms requires --login-selector/,
    );
    expect(() =>
      parseRecordArgs([
        ...BASE_ARGS,
        '--login-timeout-ms',
        '60000',
        '--login-selector',
        '#composer',
      ]),
    ).not.toThrow();
  });

  it('rejects non-integer, non-positive and oversized login timeouts', () => {
    for (const timeout of ['0', '-1', '1.5', 'abc', '', '1800001', '9007199254740993']) {
      expect(() =>
        parseRecordArgs([
          ...BASE_ARGS,
          '--login-selector',
          '#composer',
          `--login-timeout-ms=${timeout}`,
        ]),
      ).toThrow(/--login-timeout-ms must be an integer between 1 and 1800000/);
    }
  });

  it('still rejects missing, unknown and malformed arguments', () => {
    expect(() => parseRecordArgs([])).toThrow(/--platform and --url are required/);
    expect(() => parseRecordArgs(['--platform', 'x'])).toThrow(/--platform and --url are required/);
    expect(() => parseRecordArgs([...BASE_ARGS, '--cookie', 'secret'])).toThrow(
      /unknown option: --cookie/,
    );
    expect(() =>
      parseRecordArgs(['--platform', 'x', '--url', 'not-a-url', '--login-selector', '#composer']),
    ).toThrow(/invalid --url: not-a-url/);
    expect(() =>
      parseRecordArgs([...BASE_ARGS, '--login-selector', '#composer', '--allowlist', '[']),
    ).toThrow(/invalid --allowlist regex/);
  });
});

describe('parseLoginTimeoutMs', () => {
  it('returns the default only when the option is absent', () => {
    expect(parseLoginTimeoutMs(undefined)).toBe(DEFAULT_LOGIN_TIMEOUT_MS);
    expect(parseLoginTimeoutMs('1')).toBe(1);
    expect(parseLoginTimeoutMs(String(MAX_LOGIN_TIMEOUT_MS))).toBe(MAX_LOGIN_TIMEOUT_MS);
  });

  it('rejects values outside the accepted integer range', () => {
    for (const value of ['0', '-5', '2.5', 'soon', '', String(MAX_LOGIN_TIMEOUT_MS + 1)]) {
      expect(() => parseLoginTimeoutMs(value)).toThrow(
        /--login-timeout-ms must be an integer between 1 and 1800000/,
      );
    }
  });
});

describe('composeLoginTimeoutMessage', () => {
  const plan = { selector: '#composer', timeoutMs: 1_500 };

  it('explains the login window and that the profile is preserved', () => {
    const message = composeLoginTimeoutMessage({
      plan,
      profileDir: '/tmp/social-profile',
      waitError: 'Timeout 1500ms exceeded.',
    });

    expect(message).toContain('login not detected within 1500 ms (selector: #composer)');
    expect(message).toContain('Log in inside the opened Chromium window');
    expect(message).toContain('persistent profile at /tmp/social-profile is preserved');
    expect(message).toContain('Login wait error: Timeout 1500ms exceeded.');
    expect(message).not.toContain('First-pass navigation failed');
  });

  it('includes the first-pass navigation cause before the wait cause', () => {
    const message = composeLoginTimeoutMessage({
      plan,
      profileDir: '/tmp/social-profile',
      loginNavigationError: 'net::ERR_CONNECTION_REFUSED',
      waitError: 'Timeout 1500ms exceeded.',
    });

    expect(message).toContain('First-pass navigation failed: net::ERR_CONNECTION_REFUSED.');
    expect(message.indexOf('First-pass navigation failed')).toBeLessThan(
      message.indexOf('Login wait error'),
    );
  });

  it('ignores empty causes', () => {
    const message = composeLoginTimeoutMessage({
      plan,
      profileDir: '/tmp/social-profile',
      loginNavigationError: '',
      waitError: '',
    });

    expect(message).not.toContain('First-pass navigation failed');
    expect(message).not.toContain('Login wait error');
  });
});

describe('resolveLoginWait', () => {
  it('disables login-wait mode without a selector', () => {
    expect(resolveLoginWait(undefined, undefined)).toBeUndefined();
    expect(resolveLoginWait('', undefined)).toBeUndefined();
    expect(resolveLoginWait('   ', 60_000)).toBeUndefined();
  });

  it('resolves the selector and default or explicit timeout', () => {
    expect(resolveLoginWait(' #composer ', undefined)).toEqual({
      selector: '#composer',
      timeoutMs: DEFAULT_LOGIN_TIMEOUT_MS,
    });
    expect(resolveLoginWait('[data-testid="SideNav_AccountSwitcher_Button"]', 90_000)).toEqual({
      selector: '[data-testid="SideNav_AccountSwitcher_Button"]',
      timeoutMs: 90_000,
    });
    expect(resolveLoginWait('#composer', MAX_LOGIN_TIMEOUT_MS)).toEqual({
      selector: '#composer',
      timeoutMs: MAX_LOGIN_TIMEOUT_MS,
    });
  });

  it('rejects invalid explicit timeouts once login-wait mode is on', () => {
    for (const timeout of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      MAX_LOGIN_TIMEOUT_MS + 1,
    ]) {
      expect(() => resolveLoginWait('#composer', timeout)).toThrow(
        /--login-timeout-ms must be an integer between 1 and 1800000/,
      );
    }
  });
});

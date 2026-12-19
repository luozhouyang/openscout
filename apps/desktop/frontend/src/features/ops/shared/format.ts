/**
 * Exact minor-unit money helpers. All conversions use integer/string
 * arithmetic so values never pass through floating point division.
 */
export function formatMinor(minor: number | null | undefined, currency?: string | null): string {
  const value = typeof minor === 'number' && Number.isFinite(minor) ? Math.trunc(minor) : 0;
  const sign = value < 0 ? '-' : '';
  const digits = String(Math.abs(value)).padStart(3, '0');
  const whole = digits.slice(0, -2);
  const fraction = digits.slice(-2);
  const code = (currency ?? '').trim();
  const amount = `${sign}${whole}.${fraction}`;
  return code === '' ? amount : `${code} ${amount}`;
}

/** Convert a minor-unit integer to an exact two-decimal input value. */
export function minorToInputValue(minor: number | null | undefined): string {
  const value = typeof minor === 'number' && Number.isFinite(minor) ? Math.trunc(minor) : 0;
  const sign = value < 0 ? '-' : '';
  const digits = String(Math.abs(value)).padStart(3, '0');
  const whole = digits.slice(0, -2);
  const fraction = digits.slice(-2);
  return `${sign}${whole}.${fraction}`;
}

/** Format an integer minor-unit amount for display without floating point. */
export function formatMinorAmount(
  priceMinor: number | null | undefined,
  currency: string | null | undefined,
): string {
  return formatMinor(priceMinor, currency);
}

/**
 * Parse a decimal price string into integer minor units using string
 * arithmetic so values like 19.99 never pass through floating point.
 */
export function parsePriceToMinor(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d{0,2})?$/.test(trimmed)) {
    return null;
  }
  const [whole = '', fraction = ''] = trimmed.split('.');
  if (whole === '') {
    return null;
  }
  const paddedFraction = `${fraction}00`.slice(0, 2);
  const minor = Number(whole) * 100 + Number(paddedFraction);
  if (!Number.isSafeInteger(minor) || minor < 0) {
    return null;
  }
  return minor;
}

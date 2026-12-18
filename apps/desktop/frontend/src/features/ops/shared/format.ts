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

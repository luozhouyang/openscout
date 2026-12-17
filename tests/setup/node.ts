import { vi } from 'vitest';

process.env.TZ ??= 'UTC';
process.env.NODE_ENV ??= 'test';

const baseWaitFor = vi.waitFor;
type WaitForOptions = { timeout?: number; interval?: number };
vi.waitFor = ((callback: () => unknown, options?: WaitForOptions) =>
  baseWaitFor(callback, { timeout: 10_000, ...options })) as typeof vi.waitFor;

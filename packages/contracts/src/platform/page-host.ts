import type { PlatformError } from './envelope.ts';

export type PageLoadResult =
  | { ok: true; url: string; document: Document }
  | { ok: false; url: string; error: PlatformError };

/** Browser primitives injected by the host (extension) into a page driver. */
export interface PageHost {
  load(url: string): Promise<PageLoadResult>;
  now(): Date;
  delay(ms: number): Promise<void>;
}

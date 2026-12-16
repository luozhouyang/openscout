import { parseMarketplaceListing } from '@openscout/contracts';

export const QUICK_TARGET_MESSAGE = 'ps.quick-target';
export const QUICK_EXTRACT_MESSAGE = 'ps.quick-extract';
export const QUICK_TOAST_MESSAGE = 'ps.quick-toast';

export interface QuickExtractRequest {
  targetUrl: string;
  targetKind: 'listing' | 'card';
}

export function readQuickExtractMessage(value: unknown): QuickExtractRequest | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (record['type'] !== QUICK_EXTRACT_MESSAGE) return undefined;
  const targetUrl = record['targetUrl'];
  const targetKind = record['targetKind'];
  if (typeof targetUrl !== 'string' || parseMarketplaceListing(targetUrl) === undefined) {
    return undefined;
  }
  if (targetKind !== 'listing' && targetKind !== 'card') return undefined;
  return { targetUrl, targetKind };
}

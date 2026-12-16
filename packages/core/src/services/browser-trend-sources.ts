import type { TrendSourceDescriptor } from '@product-scout/contracts';

const SUPPORTED: Record<string, string> = {
  amazon: 'Amazon (browser capture)',
  etsy: 'Etsy (browser capture)',
  temu: 'Temu (browser capture)',
};

export function listBrowserTrendSources(input: {
  platforms: readonly string[];
  connected: boolean;
}): TrendSourceDescriptor[] {
  const seen = new Set<string>();
  const descriptors: TrendSourceDescriptor[] = [];
  for (const raw of input.platforms) {
    const platform = raw.trim().toLowerCase();
    const label = SUPPORTED[platform];
    if (label === undefined || seen.has(platform)) continue;
    seen.add(platform);
    descriptors.push({
      id: `${platform}-browser`,
      label,
      kind: 'browser_capture',
      subjectKinds: ['listing'],
      capabilities: { search: true, history: false, refresh: true },
      authRequired: false,
      units: ['price', 'rating', 'reviewCount', 'rank'],
      status: input.connected ? 'available' : 'waiting_for_browser',
    });
  }
  return descriptors;
}

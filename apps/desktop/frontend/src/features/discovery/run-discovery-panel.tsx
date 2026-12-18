import type { DiscoveryRunInput, DiscoveryRunResult } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@openscout/ui/components/select';
import { forwardRef, useState } from 'react';

import { redactFailureReason } from '../../components/task-diagnostics';
import { DiscoveryService, PlatformsService } from '../../lib/bindings';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';

export const DISCOVERY_WARNING_KEYS: Record<string, string> = {
  local_corpus_only: 'discovery.niches.warning.localCorpusOnly',
  keyword_and_trend_observations_missing: 'discovery.niches.warning.missingTrend',
  reviews_unavailable: 'discovery.niches.warning.reviewsUnavailable',
  n_listings_without_evidence: 'discovery.niches.warning.listingsWithoutEvidence',
  no_matching_listings: 'discovery.niches.warning.noMatchingListings',
  no_clusters_formed: 'discovery.niches.warning.noClusters',
  listings_truncated: 'discovery.niches.warning.listingsTruncated',
  listings_without_product: 'discovery.niches.warning.listingsWithoutProduct',
};

const DEFAULT_MIN_CLUSTER_SIZE = 2;
const DEFAULT_SIMILARITY_THRESHOLD = 0.35;
const ABSOLUTE_PATH_PATTERN = /\/(?:Users|home|private|var|tmp|opt|etc)\/[^\s'"]+/gi;

function redactError(caught: unknown, fallback: string): string {
  const raw = caught instanceof Error && caught.message !== '' ? caught.message : undefined;
  const redacted = redactFailureReason(raw);
  if (redacted === undefined) {
    return fallback;
  }
  const withoutPaths = redacted.replace(ABSOLUTE_PATH_PATTERN, '[REDACTED_PATH]');
  return withoutPaths === '' ? fallback : withoutPaths;
}

export interface RunDiscoveryPanelProps {
  onCompleted?: (result: DiscoveryRunResult) => void;
}

export const RunDiscoveryPanel = forwardRef<HTMLDivElement, RunDiscoveryPanelProps>(
  function RunDiscoveryPanel({ onCompleted }, ref) {
    const t = useT();
    const platformsQuery = useBindingQuery(['platforms', 'list'], () =>
      PlatformsService.ListPlatforms(),
    );
    const platformData = Array.isArray(platformsQuery.data) ? platformsQuery.data : [];
    const platformOptions = platformData
      .filter((platform) => platform.enabled ?? true)
      .map((platform) => ({ value: platform.id, label: platform.displayName ?? platform.id }));
    const platformItems = [
      { value: 'all', label: t('discovery.niches.platform.all') },
      ...platformOptions,
    ];
    const [platformId, setPlatformId] = useState<string>('all');
    const [query, setQuery] = useState('');
    const [minClusterSize, setMinClusterSize] = useState(String(DEFAULT_MIN_CLUSTER_SIZE));
    const [similarityThreshold, setSimilarityThreshold] = useState(
      String(DEFAULT_SIMILARITY_THRESHOLD),
    );
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [running, setRunning] = useState(false);
    const [result, setResult] = useState<DiscoveryRunResult | undefined>(undefined);
    const [error, setError] = useState<string | undefined>(undefined);

    const run = (): void => {
      if (running) {
        return;
      }
      const trimmed = query.trim();
      const parsedMinCluster = Number.parseInt(minClusterSize, 10);
      const parsedSimilarity = Number.parseFloat(similarityThreshold);
      const input: DiscoveryRunInput = {
        ...(platformId === 'all' ? {} : { platformId }),
        ...(trimmed === '' ? {} : { query: trimmed }),
        minClusterSize: Number.isFinite(parsedMinCluster)
          ? parsedMinCluster
          : DEFAULT_MIN_CLUSTER_SIZE,
        similarityThreshold: Number.isFinite(parsedSimilarity)
          ? parsedSimilarity
          : DEFAULT_SIMILARITY_THRESHOLD,
      };
      setRunning(true);
      setError(undefined);
      setResult(undefined);
      void (async () => {
        try {
          const discovered = (await DiscoveryService.DiscoverNiches(
            input as unknown as Parameters<typeof DiscoveryService.DiscoverNiches>[0],
          )) as unknown as DiscoveryRunResult;
          setResult(discovered);
          onCompleted?.(discovered);
        } catch (caught) {
          setResult(undefined);
          setError(redactError(caught, t('discovery.niches.error')));
        } finally {
          setRunning(false);
        }
      })();
    };

    return (
      <div
        ref={ref}
        id="run-discovery-panel"
        tabIndex={-1}
        className="flex flex-col gap-3 rounded-lg border border-border p-4"
      >
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (running) {
              return;
            }
            run();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="discovery-platform">{t('discovery.niches.platform')}</Label>
            <Select
              items={platformItems}
              value={platformId}
              onValueChange={(value) => setPlatformId(value ?? 'all')}
            >
              <SelectTrigger id="discovery-platform" className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {platformItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex min-w-52 flex-1 flex-col gap-1.5">
            <Label htmlFor="niche-query">{t('discovery.niches.query.label')}</Label>
            <Input
              id="niche-query"
              value={query}
              placeholder={t('discovery.niches.query.placeholder')}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="flex w-40 flex-col gap-1.5">
            <Label htmlFor="niche-min-cluster">{t('discovery.niches.minCluster')}</Label>
            <Input
              id="niche-min-cluster"
              type="number"
              min={2}
              max={50}
              value={minClusterSize}
              onChange={(event) => setMinClusterSize(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={running}>
            {running ? t('discovery.niches.running') : t('discovery.niches.run')}
          </Button>
        </form>
        <details
          className="w-full"
          open={advancedOpen}
          onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
        >
          <summary className="cursor-pointer text-sm text-muted-foreground">
            {t('discovery.niches.advanced')}
          </summary>
          <div className="mt-2 flex w-52 flex-col gap-1.5">
            <Label htmlFor="niche-similarity">{t('discovery.niches.similarity')}</Label>
            <Input
              id="niche-similarity"
              type="number"
              step="0.05"
              min={0.05}
              max={0.95}
              value={similarityThreshold}
              onChange={(event) => setSimilarityThreshold(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">{t('discovery.niches.similarityHelp')}</p>
          </div>
        </details>
        <p className="text-xs text-muted-foreground">{t('discovery.niches.localCorpusHelp')}</p>

        {error === undefined ? null : (
          <Alert variant="destructive">
            <AlertTitle>{t('discovery.niches.errorTitle')}</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {result === undefined ? null : (
          <Alert>
            <AlertTitle>{t('discovery.niches.resultTitle')}</AlertTitle>
            <AlertDescription className="flex flex-col gap-1">
              <span>
                {t('discovery.niches.stats', {
                  niches: result.niches.length,
                  scanned: result.stats.listingsScanned,
                  withEvidence: result.stats.listingsWithEvidence,
                  linked: result.stats.productLinksAdded,
                })}
              </span>
              <span>
                {result.niches.length === 0
                  ? t('discovery.niches.emptyResult')
                  : result.niches.map((niche) => niche.name).join(', ')}
              </span>
              {result.warnings.length === 0 ? null : (
                <ul className="list-disc pl-4">
                  {result.warnings.map((warning) => (
                    <li key={warning}>
                      {DISCOVERY_WARNING_KEYS[warning] === undefined
                        ? warning
                        : t(DISCOVERY_WARNING_KEYS[warning]!)}
                    </li>
                  ))}
                </ul>
              )}
            </AlertDescription>
          </Alert>
        )}
      </div>
    );
  },
);

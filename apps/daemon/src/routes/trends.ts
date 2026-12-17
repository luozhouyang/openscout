import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { KeywordTrendService, ListingTrendService, listBrowserTrendSources } from '@openscout/core';
import {
  EvidenceRepository,
  KeywordRepository,
  ListingRepository,
  ObservationRepository,
  PlatformRepository,
} from '@openscout/database';
import { IdSchema, IsoDateSchema, TrendImportRequestSchema } from '@openscout/contracts';
import { getDaemonContext } from './context.ts';
import { validationHook } from './validation.ts';
import { trendSchemas } from '@openscout/api-schema';

const { KeywordIdsSchema, MarketViewQuerySchema, ListingViewQuerySchema } = trendSchemas;

export const trendRoutes = new Hono();

trendRoutes.get('/trends/sources', (c) => {
  const db = c.get('db');
  const { container } = getDaemonContext();
  const keywordTrends = new KeywordTrendService({ keywords: new KeywordRepository(db) });
  const platforms = new PlatformRepository(db);
  const sources = [
    ...keywordTrends.listSources(),
    ...listBrowserTrendSources({
      platforms: platforms
        .list()
        .filter((row) => row.enabled)
        .map((row) => row.id),
      connected: container.channelStatus.connected,
    }),
  ];
  return c.json(sources);
});
trendRoutes.post(
  '/trends/import',
  zValidator('json', TrendImportRequestSchema, validationHook),
  async (c) => {
    const db = c.get('db');
    const trends = new KeywordTrendService({ keywords: new KeywordRepository(db) });
    return c.json(await trends.importDocument(c.req.valid('json')), 201);
  },
);
trendRoutes.get(
  '/trends/market',
  zValidator('query', MarketViewQuerySchema, validationHook),
  async (c) => {
    const db = c.get('db');
    const trends = new KeywordTrendService({ keywords: new KeywordRepository(db) });
    return c.json(await trends.getMarketView(c.req.valid('query')));
  },
);
trendRoutes.get(
  '/trends/listing',
  zValidator('query', ListingViewQuerySchema, validationHook),
  async (c) => {
    const db = c.get('db');
    const trends = new ListingTrendService({
      listings: new ListingRepository(db),
      observations: new ObservationRepository(db),
      evidence: new EvidenceRepository(db),
    });
    return c.json(await trends.getListingView(c.req.valid('query')));
  },
);

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';

import { DiscoveryService, KeywordTrendService, ProductService } from '@openscout/core';
import {
  DiscoveryRunRepository,
  EvidenceRepository,
  KeywordRepository,
  ListingRepository,
  MatchRepository,
  NicheRepository,
  ObservationRepository,
  OpportunityRepository,
  ProductLinkRepository,
  ProductRepository,
  ProfitRepository,
  ReviewRepository,
  SellerRepository,
} from '@openscout/database';
import { DiscoveryRunInputSchema } from '@openscout/contracts';

import { validationHook } from './validation.ts';

export const discoveryRoutes = new Hono();

discoveryRoutes.get('/discovery/niches', (c) => {
  const service = discoveryService(c.get('db'));
  return c.json(service.listNiches());
});

discoveryRoutes.post(
  '/discovery/niches',
  zValidator('json', DiscoveryRunInputSchema, validationHook),
  (c) => {
    const service = discoveryService(c.get('db'));
    return c.json(service.discover(c.req.valid('json')), 201);
  },
);

discoveryRoutes.get('/discovery/runs/last', (c) => {
  const service = discoveryService(c.get('db'));
  return c.json(service.getLastRun());
});

function discoveryService(db: import('@openscout/database').DatabaseClient) {
  const listings = new ListingRepository(db);
  const keywords = new KeywordRepository(db);
  const products = new ProductRepository(db);
  const links = new ProductLinkRepository(db);
  const opportunities = new OpportunityRepository(db);
  const productService = new ProductService({
    db,
    products,
    links,
    listings,
    matches: new MatchRepository(db),
    profits: new ProfitRepository(db),
    evidence: new EvidenceRepository(db),
    opportunities,
    keywords,
    niches: new NicheRepository(db),
  });
  const trends = new KeywordTrendService({ keywords });
  return new DiscoveryService({
    listings,
    observations: new ObservationRepository(db),
    reviews: new ReviewRepository(db),
    niches: new NicheRepository(db),
    opportunities,
    keywords,
    trends,
    runs: new DiscoveryRunRepository(db),
    products: {
      linkDerivedOpportunity: (productId, opportunityId) =>
        productService.linkDerivedOpportunity(productId, opportunityId),
    },
  });
}

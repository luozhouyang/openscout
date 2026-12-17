import { Hono } from 'hono';

import { DashboardService, SqliteResearchTaskStore } from '@openscout/core';
import {
  ListingRepository,
  OpportunityRepository,
  PlatformRepository,
  ReviewRepository,
  SellerRepository,
} from '@openscout/database';

export const dashboardRoutes = new Hono();

dashboardRoutes.get('/dashboard', (c) => {
  const db = c.get('db');
  const dashboard = new DashboardService({
    platforms: new PlatformRepository(db),
    listings: new ListingRepository(db),
    sellers: new SellerRepository(db),
    reviews: new ReviewRepository(db),
    opportunities: new OpportunityRepository(db),
    research: new SqliteResearchTaskStore(db),
  });
  return c.json(dashboard.getSummary());
});

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

import { IdSchema, type SellerDetail } from '@openscout/contracts';
import { SellerRepository } from '@openscout/database';
import { AppError } from '@openscout/shared';

import { validationHook } from './validation.ts';
import { sellerSchemas } from '@openscout/api-schema';

const { SellerParamsSchema } = sellerSchemas;

export const sellerRoutes = new Hono();

sellerRoutes.get(
  '/sellers/:sellerId',
  zValidator('param', SellerParamsSchema, validationHook),
  (c) => {
    const { sellerId } = c.req.valid('param');
    const sellers = new SellerRepository(c.get('db'));
    const seller = sellers.findById(sellerId);
    if (seller === undefined) {
      throw new AppError('INVALID_INPUT', `SELLER_NOT_FOUND: seller ${sellerId}`, {
        context: { reason: 'not_found', sellerId },
      });
    }
    const { createdAt: _createdAt, updatedAt: _updatedAt, ...fields } = seller;
    return c.json({
      ...fields,
      stats: sellers.statsForSeller(seller.id),
    } satisfies SellerDetail);
  },
);

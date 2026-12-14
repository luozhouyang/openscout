import type { IpcInput, IpcOutput, SellerDetail } from '@product-scout/contracts';
import type { SellerRecord, SellerStats } from '@product-scout/database';
import { AppError } from '@product-scout/shared';

/**
 * `sellers.*` IPC handlers for the product workspace shop drawer.
 *
 * The seller row is local state; counts beside it (listings, reviews, average
 * rating) are derived from `platform_listings` + `reviews` on every read, so
 * they are attached as `stats` instead of being persisted on the seller. The
 * router wraps the handler with `fromMap` to validate against `IpcMap`.
 *
 * A missing seller maps to the shared `PRODUCT_NOT_FOUND`-style convention:
 * an `INVALID_INPUT` error whose message carries `SELLER_NOT_FOUND`, because
 * the contract has no "not found" variant.
 */

export const SELLERS_IPC_CHANNELS = ['sellers.get'] as const;
export type SellerIpcChannel = (typeof SELLERS_IPC_CHANNELS)[number];
export type SellersIpcHandlers = {
  [K in SellerIpcChannel]: (input: IpcInput<K>) => Promise<IpcOutput<K>>;
};

export interface SellerIpcDependencies {
  sellers: {
    findById: (id: string) => SellerRecord | undefined;
    statsForSeller: (id: string) => SellerStats;
  };
}

export function createSellersIpcHandlers(dependencies: SellerIpcDependencies): SellersIpcHandlers {
  return {
    'sellers.get': async (input) => {
      const seller = dependencies.sellers.findById(input.sellerId);
      if (seller === undefined) {
        throw new AppError('INVALID_INPUT', `SELLER_NOT_FOUND: seller ${input.sellerId}`, {
          context: { reason: 'not_found', sellerId: input.sellerId },
        });
      }
      // The contract's `SellerDetail` is the stored profile plus derived stats;
      // timestamps stay internal so the renderer never renders raw DB columns.
      const { createdAt: _createdAt, updatedAt: _updatedAt, ...fields } = seller;
      return {
        ...fields,
        stats: dependencies.sellers.statsForSeller(seller.id),
      } satisfies SellerDetail;
    },
  };
}

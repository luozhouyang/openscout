import type {
  IpcInput,
  IpcOutput,
  Supplier,
  SupplierQuote,
  SupplierQuoteUpsert,
  SupplierUpsert,
} from '@openscout/contracts';
import { AppError, newId } from '@openscout/shared';

/**
 * `sourcing.*` IPC handlers.
 *
 * Reads return suppliers and quotes exactly as persisted; unknown filters yield
 * an empty list. Writes validate relationships (a quote needs its supplier)
 * and let the repository own the transaction that cascades a supplier delete.
 * No supplier, price or lead time is invented.
 *
 * Registration is intentionally not performed here; the router owns it.
 */

export const SOURCING_IPC_CHANNELS = [
  'sourcing.listSuppliers',
  'sourcing.getQuotes',
  'sourcing.saveSupplier',
  'sourcing.deleteSupplier',
  'sourcing.saveQuote',
  'sourcing.deleteQuote',
] as const;

export type SourcingIpcChannel = (typeof SOURCING_IPC_CHANNELS)[number];

export type SourcingIpcHandlers = {
  [K in SourcingIpcChannel]: (input: IpcInput<K>) => Promise<IpcOutput<K>>;
};

/** The narrow repository surface these handlers need. */
export interface SourcingRecordSource {
  listSuppliers: () => Supplier[];
  listQuotes: (supplierId: string) => SupplierQuote[];
  listQuotesByProduct: (productId: string) => SupplierQuote[];
  listAllQuotes: () => SupplierQuote[];
  findSupplier: (id: string) => Supplier | undefined;
  upsertSupplier: (input: Supplier) => Supplier;
  deleteSupplier: (id: string) => boolean;
  upsertQuote: (input: SupplierQuote) => SupplierQuote;
  deleteQuote: (id: string) => boolean;
}

export interface SourcingIpcDependencies {
  profits: SourcingRecordSource;
  /** Deterministic id source for tests; defaults to the shared id generator. */
  createId?: (() => string) | undefined;
}

function normalize(value: string | undefined): string | undefined {
  const trimmed = value?.trim().toLowerCase();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

export function createSourcingIpcHandlers(
  dependencies: SourcingIpcDependencies,
): SourcingIpcHandlers {
  const createId = dependencies.createId ?? newId;

  return {
    'sourcing.listSuppliers': async (input) => {
      const query = normalize(input.query);
      const platform = normalize(input.platform);
      const limit = input.limit ?? 50;
      const offset = input.offset ?? 0;

      return dependencies.profits
        .listSuppliers()
        .filter((supplier) => {
          if (query !== undefined && !supplier.name.trim().toLowerCase().includes(query)) {
            return false;
          }
          if (platform !== undefined && normalize(supplier.platform) !== platform) {
            return false;
          }
          return true;
        })
        .slice(offset, offset + limit);
    },
    'sourcing.getQuotes': async (input) => {
      const supplierId = input.supplierId;
      const productId = input.productId;

      if (supplierId === undefined) {
        // No filter: the sourcing browser shows the full persisted quote list.
        return productId === undefined
          ? dependencies.profits.listAllQuotes()
          : dependencies.profits.listQuotesByProduct(productId);
      }

      const quotes = dependencies.profits.listQuotes(supplierId);
      // When both ids are supplied, the product narrows the supplier's quotes.
      return productId === undefined
        ? quotes
        : quotes.filter((quote) => quote.productId === productId);
    },
    'sourcing.saveSupplier': async (input) => {
      const name = input.name.trim();
      if (name.length === 0) {
        throw new AppError('INVALID_INPUT', 'supplier name must not be blank');
      }
      // `verificationStatus` is required by the contract, but an omitted value
      // still defaults to `unverified` for callers that build the payload
      // without the field; we never guess a verified status.
      const supplier: Supplier = {
        ...toSupplierUpsert(input),
        id: input.id ?? createId(),
        name,
        verificationStatus: input.verificationStatus ?? 'unverified',
        metadata: input.metadata ?? {},
      };
      return dependencies.profits.upsertSupplier(supplier);
    },
    'sourcing.deleteSupplier': async (input) => ({
      deleted: dependencies.profits.deleteSupplier(input.id),
    }),
    'sourcing.saveQuote': async (input) => {
      if (dependencies.profits.findSupplier(input.supplierId) === undefined) {
        throw new AppError('INVALID_INPUT', `supplier not found: ${input.supplierId}`, {
          context: { reason: 'supplier_not_found', supplierId: input.supplierId },
        });
      }
      const quote: SupplierQuote = {
        ...toQuoteUpsert(input),
        id: input.id ?? createId(),
      };
      return dependencies.profits.upsertQuote(quote);
    },
    'sourcing.deleteQuote': async (input) => ({
      deleted: dependencies.profits.deleteQuote(input.id),
    }),
  };
}

/**
 * Strips the optional upsert `id` so the spread below cannot smuggle an
 * `undefined` id past the required `Supplier['id']` type. Every other field is
 * copied unchanged; `exactOptionalPropertyTypes` is preserved by only copying
 * keys that actually carry a value.
 */
function toSupplierUpsert(input: SupplierUpsert): Omit<Supplier, 'id' | 'metadata'> & {
  metadata?: SupplierUpsert['metadata'];
} {
  return {
    name: input.name,
    ...(input.platform === undefined ? {} : { platform: input.platform }),
    ...(input.url === undefined ? {} : { url: input.url }),
    ...(input.country === undefined ? {} : { country: input.country }),
    ...(input.contact === undefined ? {} : { contact: input.contact }),
    ...(input.minimumOrderQuantity === undefined
      ? {}
      : { minimumOrderQuantity: input.minimumOrderQuantity }),
    ...(input.leadTimeDays === undefined ? {} : { leadTimeDays: input.leadTimeDays }),
    verificationStatus: input.verificationStatus,
    ...(input.verifiedAt === undefined ? {} : { verifiedAt: input.verifiedAt }),
    ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
  };
}

function toQuoteUpsert(input: SupplierQuoteUpsert): Omit<SupplierQuote, 'id'> {
  return {
    supplierId: input.supplierId,
    ...(input.productId === undefined ? {} : { productId: input.productId }),
    unitPrice: input.unitPrice,
    currency: input.currency,
    minimumOrderQuantity: input.minimumOrderQuantity,
    ...(input.leadTimeDays === undefined ? {} : { leadTimeDays: input.leadTimeDays }),
    ...(input.sourceUrl === undefined ? {} : { sourceUrl: input.sourceUrl }),
    ...(input.verifiedAt === undefined ? {} : { verifiedAt: input.verifiedAt }),
    ...(input.evidenceId === undefined ? {} : { evidenceId: input.evidenceId }),
  };
}

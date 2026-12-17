import { IdSchema, SupplierQuoteUpsertSchema, SupplierUpsertSchema } from '@openscout/contracts';
import type {
  SourcingGetQuotesInput,
  SourcingListSuppliersInput,
  Supplier,
  SupplierQuote,
  SupplierQuoteUpsert,
  SupplierUpsert,
} from '@openscout/contracts';
import { AppError, newId } from '@openscout/shared';

export const SOURCING_IPC_CHANNELS = [
  'sourcing.listSuppliers',
  'sourcing.getQuotes',
  'sourcing.saveSupplier',
  'sourcing.deleteSupplier',
  'sourcing.saveQuote',
  'sourcing.deleteQuote',
] as const;

export type SourcingIpcChannel = (typeof SOURCING_IPC_CHANNELS)[number];

export interface SourcingServiceHandlers {
  listSuppliers: (input: SourcingListSuppliersInput) => Promise<Supplier[]>;
  getQuotes: (input: SourcingGetQuotesInput) => Promise<SupplierQuote[]>;
  saveSupplier: (input: SupplierUpsert) => Promise<Supplier>;
  deleteSupplier: (input: { id: string }) => Promise<{ deleted: boolean }>;
  saveQuote: (input: SupplierQuoteUpsert) => Promise<SupplierQuote>;
  deleteQuote: (input: { id: string }) => Promise<{ deleted: boolean }>;
}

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

export interface SourcingDependencies {
  profits: SourcingRecordSource;
  createId?: (() => string) | undefined;
}

function normalize(value: string | undefined): string | undefined {
  const trimmed = value?.trim().toLowerCase();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

function buildSourcingService(dependencies: SourcingDependencies): SourcingServiceHandlers {
  const createId = dependencies.createId ?? newId;

  return {
    listSuppliers: async (input) => {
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
    getQuotes: async (input) => {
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
    saveSupplier: async (input) => {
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
    deleteSupplier: async (input) => ({
      deleted: dependencies.profits.deleteSupplier(input.id),
    }),
    saveQuote: async (input) => {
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
    deleteQuote: async (input) => ({
      deleted: dependencies.profits.deleteQuote(input.id),
    }),
  };
}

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

export class SourcingService {
  readonly listSuppliers: SourcingServiceHandlers['listSuppliers'];
  readonly getQuotes: SourcingServiceHandlers['getQuotes'];
  readonly saveSupplier: SourcingServiceHandlers['saveSupplier'];
  readonly deleteSupplier: SourcingServiceHandlers['deleteSupplier'];
  readonly saveQuote: SourcingServiceHandlers['saveQuote'];
  readonly deleteQuote: SourcingServiceHandlers['deleteQuote'];
  constructor(dependencies: SourcingDependencies) {
    const impl = buildSourcingService(dependencies);
    this.listSuppliers = impl.listSuppliers;
    this.getQuotes = impl.getQuotes;
    this.saveSupplier = impl.saveSupplier;
    this.deleteSupplier = impl.deleteSupplier;
    this.saveQuote = impl.saveQuote;
    this.deleteQuote = impl.deleteQuote;
  }
}

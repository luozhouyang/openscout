import { and, asc, desc, eq } from 'drizzle-orm';

import type {
  PlatformFeeRule,
  ProductCostProfile,
  ProfitCalculationInput,
  ProfitCalculationResult,
  ProfitScenario,
  Supplier,
  SupplierQuote,
} from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import {
  costProfiles,
  feeProfiles,
  profitScenarios,
  supplierQuotes,
  suppliers,
} from '../schema/index.ts';
import { nowIso, parseJson, stringifyJson } from './json.ts';

export interface UpsertSupplierInput extends Supplier {
  createdAt?: string | undefined;
}

export interface UpsertSupplierQuoteInput extends SupplierQuote {
  createdAt?: string | undefined;
}

export interface UpsertCostProfileInput {
  id: string;
  profile: ProductCostProfile;
  createdAt?: string | undefined;
}

export interface UpsertFeeProfileInput {
  id: string;
  rule: PlatformFeeRule;
  createdAt?: string | undefined;
}

export type SaveProfitScenarioInput = Omit<ProfitScenario, 'createdAt'> & {
  /** Product this scenario is priced for; scenarios stay global when absent. */
  productId?: string | undefined;
  createdAt?: string | undefined;
};

type SupplierRow = typeof suppliers.$inferSelect;
type SupplierQuoteRow = typeof supplierQuotes.$inferSelect;
type CostProfileRow = typeof costProfiles.$inferSelect;
type FeeProfileRow = typeof feeProfiles.$inferSelect;
type ProfitScenarioRow = typeof profitScenarios.$inferSelect;

export class ProfitRepository {
  constructor(private readonly db: DatabaseClient) {}

  upsertSupplier(input: UpsertSupplierInput): Supplier {
    const row = this.db
      .insert(suppliers)
      .values({
        id: input.id,
        name: input.name,
        platform: input.platform ?? null,
        url: input.url ?? null,
        country: input.country ?? null,
        contact: input.contact ?? null,
        minimumOrderQuantity: input.minimumOrderQuantity ?? null,
        leadTimeDays: input.leadTimeDays ?? null,
        verificationStatus: input.verificationStatus,
        verifiedAt: input.verifiedAt ?? null,
        metadataJson: stringifyJson(input.metadata ?? {}),
        createdAt: input.createdAt ?? nowIso(),
      })
      .onConflictDoUpdate({
        target: suppliers.id,
        set: {
          name: input.name,
          platform: input.platform ?? null,
          url: input.url ?? null,
          country: input.country ?? null,
          contact: input.contact ?? null,
          minimumOrderQuantity: input.minimumOrderQuantity ?? null,
          leadTimeDays: input.leadTimeDays ?? null,
          verificationStatus: input.verificationStatus,
          verifiedAt: input.verifiedAt ?? null,
          metadataJson: stringifyJson(input.metadata ?? {}),
        },
      })
      .returning()
      .get();

    return toSupplier(row);
  }

  findSupplier(id: string): Supplier | undefined {
    const row = this.db.select().from(suppliers).where(eq(suppliers.id, id)).get();
    return row ? toSupplier(row) : undefined;
  }

  /**
   * Deletes a supplier and every quote recorded for it in one transaction.
   * Returns `false` (and writes nothing) when the supplier is absent.
   */
  deleteSupplier(id: string): boolean {
    return this.db.transaction((tx) => {
      tx.delete(supplierQuotes).where(eq(supplierQuotes.supplierId, id)).run();
      return tx.delete(suppliers).where(eq(suppliers.id, id)).run().changes > 0;
    });
  }

  listSuppliers(): Supplier[] {
    return this.db
      .select()
      .from(suppliers)
      .orderBy(desc(suppliers.createdAt))
      .all()
      .map(toSupplier);
  }

  upsertQuote(input: UpsertSupplierQuoteInput): SupplierQuote {
    const row = this.db
      .insert(supplierQuotes)
      .values({
        id: input.id,
        supplierId: input.supplierId,
        productId: input.productId ?? null,
        unitPrice: input.unitPrice,
        currency: input.currency,
        minimumOrderQuantity: input.minimumOrderQuantity,
        leadTimeDays: input.leadTimeDays ?? null,
        sourceUrl: input.sourceUrl ?? null,
        verifiedAt: input.verifiedAt ?? null,
        evidenceId: input.evidenceId ?? null,
        createdAt: input.createdAt ?? nowIso(),
      })
      .onConflictDoUpdate({
        target: supplierQuotes.id,
        set: {
          supplierId: input.supplierId,
          productId: input.productId ?? null,
          unitPrice: input.unitPrice,
          currency: input.currency,
          minimumOrderQuantity: input.minimumOrderQuantity,
          leadTimeDays: input.leadTimeDays ?? null,
          sourceUrl: input.sourceUrl ?? null,
          verifiedAt: input.verifiedAt ?? null,
          evidenceId: input.evidenceId ?? null,
        },
      })
      .returning()
      .get();

    return toQuote(row);
  }

  listQuotes(supplierId: string): SupplierQuote[] {
    return this.db
      .select()
      .from(supplierQuotes)
      .where(eq(supplierQuotes.supplierId, supplierId))
      .orderBy(desc(supplierQuotes.createdAt), asc(supplierQuotes.id))
      .all()
      .map(toQuote);
  }

  /** Deletes one quote; returns `false` when it did not exist. */
  deleteQuote(id: string): boolean {
    return this.db.delete(supplierQuotes).where(eq(supplierQuotes.id, id)).run().changes > 0;
  }

  /** Quotes recorded for one product, newest first. */
  listQuotesByProduct(productId: string): SupplierQuote[] {
    return this.db
      .select()
      .from(supplierQuotes)
      .where(eq(supplierQuotes.productId, productId))
      .orderBy(desc(supplierQuotes.createdAt), asc(supplierQuotes.id))
      .all()
      .map(toQuote);
  }

  /** Every persisted quote, newest first; the sourcing browser's default view. */
  listAllQuotes(): SupplierQuote[] {
    return this.db
      .select()
      .from(supplierQuotes)
      .orderBy(desc(supplierQuotes.createdAt), asc(supplierQuotes.id))
      .all()
      .map(toQuote);
  }

  upsertCostProfile(input: UpsertCostProfileInput): ProductCostProfile {
    const profile = input.profile;
    const values = {
      id: input.id,
      productId: profile.productId ?? null,
      purchaseCost: profile.purchaseCost,
      productionCost: profile.productionCost,
      packagingCost: profile.packagingCost,
      inboundShipping: profile.inboundShipping,
      outboundShipping: profile.outboundShipping,
      platformFees: profile.platformFees,
      paymentFees: profile.paymentFees,
      advertisingCost: profile.advertisingCost,
      refundAllowance: profile.refundAllowance,
      taxCost: profile.taxCost,
      otherCosts: profile.otherCosts,
      currency: profile.currency,
      createdAt: input.createdAt ?? nowIso(),
    };
    const row = this.db
      .insert(costProfiles)
      .values(values)
      .onConflictDoUpdate({
        target: costProfiles.id,
        set: {
          productId: values.productId,
          purchaseCost: values.purchaseCost,
          productionCost: values.productionCost,
          packagingCost: values.packagingCost,
          inboundShipping: values.inboundShipping,
          outboundShipping: values.outboundShipping,
          platformFees: values.platformFees,
          paymentFees: values.paymentFees,
          advertisingCost: values.advertisingCost,
          refundAllowance: values.refundAllowance,
          taxCost: values.taxCost,
          otherCosts: values.otherCosts,
          currency: values.currency,
        },
      })
      .returning()
      .get();

    return toCostProfile(row);
  }

  findCostProfile(id: string): ProductCostProfile | undefined {
    const row = this.db.select().from(costProfiles).where(eq(costProfiles.id, id)).get();
    return row ? toCostProfile(row) : undefined;
  }

  upsertFeeProfile(input: UpsertFeeProfileInput): PlatformFeeRule {
    const rule = input.rule;
    const values = {
      id: input.id,
      platform: rule.platform,
      market: rule.market,
      effectiveFrom: rule.effectiveFrom,
      effectiveTo: rule.effectiveTo ?? null,
      transactionFeeRate: rule.transactionFeeRate ?? null,
      paymentFeeRate: rule.paymentFeeRate ?? null,
      fixedPaymentFee: rule.fixedPaymentFee ?? null,
      listingFee: rule.listingFee ?? null,
      referralFeeRate: rule.referralFeeRate ?? null,
      advertisingFeeModel: rule.advertisingFeeModel ?? null,
      sourceUrl: rule.sourceUrl ?? null,
      verifiedAt: rule.verifiedAt ?? null,
      createdAt: input.createdAt ?? nowIso(),
    };
    const row = this.db
      .insert(feeProfiles)
      .values(values)
      .onConflictDoUpdate({
        target: feeProfiles.id,
        set: {
          platform: values.platform,
          market: values.market,
          effectiveFrom: values.effectiveFrom,
          effectiveTo: values.effectiveTo,
          transactionFeeRate: values.transactionFeeRate,
          paymentFeeRate: values.paymentFeeRate,
          fixedPaymentFee: values.fixedPaymentFee,
          listingFee: values.listingFee,
          referralFeeRate: values.referralFeeRate,
          advertisingFeeModel: values.advertisingFeeModel,
          sourceUrl: values.sourceUrl,
          verifiedAt: values.verifiedAt,
        },
      })
      .returning()
      .get();

    return toFeeRule(row);
  }

  findFeeProfile(id: string): PlatformFeeRule | undefined {
    const row = this.db.select().from(feeProfiles).where(eq(feeProfiles.id, id)).get();
    return row ? toFeeRule(row) : undefined;
  }

  saveScenario(input: SaveProfitScenarioInput): ProfitScenario {
    const row = this.db
      .insert(profitScenarios)
      .values({
        id: input.id,
        productId: input.productId ?? null,
        name: input.name,
        inputJson: stringifyJson(input.input),
        resultJson: stringifyJson(input.result),
        createdAt: input.createdAt ?? nowIso(),
      })
      .onConflictDoUpdate({
        target: profitScenarios.id,
        set: {
          productId: input.productId ?? null,
          name: input.name,
          inputJson: stringifyJson(input.input),
          resultJson: stringifyJson(input.result),
        },
      })
      .returning()
      .get();

    return toScenario(row);
  }

  findScenario(id: string): ProfitScenario | undefined {
    const row = this.db.select().from(profitScenarios).where(eq(profitScenarios.id, id)).get();
    return row ? toScenario(row) : undefined;
  }

  /**
   * Saved scenarios, newest first. Passing `productId` narrows the list to
   * scenarios priced for that product; omitting it keeps the global list.
   */
  listScenarios(limit = 50, offset = 0, productId?: string): ProfitScenario[] {
    const conditions = productId === undefined ? [] : [eq(profitScenarios.productId, productId)];
    return this.db
      .select()
      .from(profitScenarios)
      .where(and(...conditions))
      .orderBy(desc(profitScenarios.createdAt), asc(profitScenarios.id))
      .limit(limit)
      .offset(offset)
      .all()
      .map(toScenario);
  }

  /** Deletes one saved scenario; returns `false` when it did not exist. */
  deleteScenario(id: string): boolean {
    return this.db.delete(profitScenarios).where(eq(profitScenarios.id, id)).run().changes > 0;
  }
}

function toSupplier(row: SupplierRow): Supplier {
  return {
    id: row.id,
    name: row.name,
    platform: row.platform ?? undefined,
    url: row.url ?? undefined,
    country: row.country ?? undefined,
    contact: row.contact ?? undefined,
    minimumOrderQuantity: row.minimumOrderQuantity ?? undefined,
    leadTimeDays: row.leadTimeDays ?? undefined,
    verificationStatus: row.verificationStatus as Supplier['verificationStatus'],
    verifiedAt: row.verifiedAt ?? undefined,
    metadata: parseJson<Supplier['metadata']>(row.metadataJson, {}),
  };
}

function toQuote(row: SupplierQuoteRow): SupplierQuote {
  return {
    id: row.id,
    supplierId: row.supplierId,
    productId: row.productId ?? undefined,
    unitPrice: row.unitPrice,
    currency: row.currency,
    minimumOrderQuantity: row.minimumOrderQuantity,
    leadTimeDays: row.leadTimeDays ?? undefined,
    sourceUrl: row.sourceUrl ?? undefined,
    verifiedAt: row.verifiedAt ?? undefined,
    evidenceId: row.evidenceId ?? undefined,
  };
}

function toCostProfile(row: CostProfileRow): ProductCostProfile {
  return {
    productId: row.productId ?? undefined,
    purchaseCost: row.purchaseCost,
    productionCost: row.productionCost,
    packagingCost: row.packagingCost,
    inboundShipping: row.inboundShipping,
    outboundShipping: row.outboundShipping,
    platformFees: row.platformFees,
    paymentFees: row.paymentFees,
    advertisingCost: row.advertisingCost,
    refundAllowance: row.refundAllowance,
    taxCost: row.taxCost,
    otherCosts: row.otherCosts,
    currency: row.currency,
  };
}

function toFeeRule(row: FeeProfileRow): PlatformFeeRule {
  return {
    platform: row.platform,
    market: row.market,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo ?? undefined,
    transactionFeeRate: row.transactionFeeRate ?? undefined,
    paymentFeeRate: row.paymentFeeRate ?? undefined,
    fixedPaymentFee: row.fixedPaymentFee ?? undefined,
    listingFee: row.listingFee ?? undefined,
    referralFeeRate: row.referralFeeRate ?? undefined,
    advertisingFeeModel: row.advertisingFeeModel ?? undefined,
    sourceUrl: row.sourceUrl ?? undefined,
    verifiedAt: row.verifiedAt ?? undefined,
  };
}

function toScenario(row: ProfitScenarioRow): ProfitScenario {
  return {
    id: row.id,
    ...(row.productId === null ? {} : { productId: row.productId }),
    name: row.name,
    input: parseJson<ProfitCalculationInput>(row.inputJson, {
      sellingPrice: 0,
      quantity: 1,
      costs: emptyCostProfile(),
      feeRule: {
        platform: '',
        market: '',
        effectiveFrom: row.createdAt,
      },
    }),
    result: parseJson<ProfitCalculationResult>(row.resultJson, {
      revenue: 0,
      totalVariableCost: 0,
      grossProfit: 0,
      netProfit: 0,
      grossMargin: 0,
      netMargin: 0,
      breakEvenPrice: 0,
    }),
    createdAt: row.createdAt,
  };
}

function emptyCostProfile(): ProductCostProfile {
  return {
    purchaseCost: 0,
    productionCost: 0,
    packagingCost: 0,
    inboundShipping: 0,
    outboundShipping: 0,
    platformFees: 0,
    paymentFees: 0,
    advertisingCost: 0,
    refundAllowance: 0,
    taxCost: 0,
    otherCosts: 0,
    currency: 'USD',
  };
}

import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const suppliers = sqliteTable(
  'suppliers',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    platform: text('platform'),
    url: text('url'),
    country: text('country'),
    contact: text('contact'),
    minimumOrderQuantity: integer('minimum_order_quantity'),
    leadTimeDays: integer('lead_time_days'),
    verificationStatus: text('verification_status').notNull().default('unverified'),
    verifiedAt: text('verified_at'),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_suppliers_name').on(table.name),
    index('idx_suppliers_platform').on(table.platform),
    index('idx_suppliers_verification').on(table.verificationStatus),
  ],
);

export const supplierQuotes = sqliteTable(
  'supplier_quotes',
  {
    id: text('id').primaryKey(),
    supplierId: text('supplier_id').notNull(),
    productId: text('product_id'),
    unitPrice: real('unit_price').notNull(),
    currency: text('currency').notNull(),
    minimumOrderQuantity: integer('minimum_order_quantity').notNull(),
    leadTimeDays: integer('lead_time_days'),
    sourceUrl: text('source_url'),
    verifiedAt: text('verified_at'),
    evidenceId: text('evidence_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_supplier_quotes_supplier').on(table.supplierId),
    index('idx_supplier_quotes_product').on(table.productId),
    index('idx_supplier_quotes_unit_price').on(table.unitPrice),
  ],
);

export const costProfiles = sqliteTable(
  'cost_profiles',
  {
    id: text('id').primaryKey(),
    productId: text('product_id'),
    purchaseCost: real('purchase_cost').notNull().default(0),
    productionCost: real('production_cost').notNull().default(0),
    packagingCost: real('packaging_cost').notNull().default(0),
    inboundShipping: real('inbound_shipping').notNull().default(0),
    outboundShipping: real('outbound_shipping').notNull().default(0),
    platformFees: real('platform_fees').notNull().default(0),
    paymentFees: real('payment_fees').notNull().default(0),
    advertisingCost: real('advertising_cost').notNull().default(0),
    refundAllowance: real('refund_allowance').notNull().default(0),
    taxCost: real('tax_cost').notNull().default(0),
    otherCosts: real('other_costs').notNull().default(0),
    currency: text('currency').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_cost_profiles_product').on(table.productId)],
);

export const feeProfiles = sqliteTable(
  'fee_profiles',
  {
    id: text('id').primaryKey(),
    platform: text('platform').notNull(),
    market: text('market').notNull(),
    effectiveFrom: text('effective_from').notNull(),
    effectiveTo: text('effective_to'),
    transactionFeeRate: real('transaction_fee_rate'),
    paymentFeeRate: real('payment_fee_rate'),
    fixedPaymentFee: real('fixed_payment_fee'),
    listingFee: real('listing_fee'),
    referralFeeRate: real('referral_fee_rate'),
    advertisingFeeModel: text('advertising_fee_model'),
    sourceUrl: text('source_url'),
    verifiedAt: text('verified_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_fee_profiles_platform_market').on(table.platform, table.market),
    index('idx_fee_profiles_effective_from').on(table.effectiveFrom),
  ],
);

export const profitScenarios = sqliteTable(
  'profit_scenarios',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    productId: text('product_id'),
    inputJson: text('input_json').notNull(),
    resultJson: text('result_json').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_profit_scenarios_created_at').on(table.createdAt),
    index('idx_profit_scenarios_product').on(table.productId),
  ],
);

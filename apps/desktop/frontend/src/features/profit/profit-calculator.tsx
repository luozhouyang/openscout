import type {
  PlatformFeeRule,
  ProductCostProfile,
  ProfitCalculationInput,
  ProfitCalculationResult,
  ProfitPaybackResult,
  ProfitScenario,
  ProfitSimulationInput,
  ProfitSimulationResult,
  SupplierQuote,
} from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';

import { SelectField } from '../../components/select-field';
import { useT, type TranslateFunction } from '../../i18n';
import { ProfitService } from '../../lib/bindings';

import { describeActionError, type ActionError } from './profit-errors';
import { ProfitScenarioList } from './profit-scenario-list';
import { ProfitSimulationTable, formatMoney, formatPercent } from './profit-simulation-table';

type CostFieldKey =
  | 'purchaseCost'
  | 'productionCost'
  | 'packagingCost'
  | 'inboundShipping'
  | 'outboundShipping'
  | 'platformFees'
  | 'paymentFees'
  | 'advertisingCost'
  | 'refundAllowance'
  | 'taxCost'
  | 'otherCosts';

interface FormState extends Record<CostFieldKey, string> {
  sellingPrice: string;
  quantity: string;
  currency: string;
  platform: string;
  market: string;
  effectiveFrom: string;
  effectiveTo: string;
  transactionFeeRate: string;
  paymentFeeRate: string;
  referralFeeRate: string;
  fixedPaymentFee: string;
  listingFee: string;
  sourceUrl: string;
  verifiedAt: string;
}

const COST_FIELDS: readonly { key: CostFieldKey; labelKey: string }[] = [
  { key: 'purchaseCost', labelKey: 'profit.form.cost.purchaseCost' },
  { key: 'productionCost', labelKey: 'profit.form.cost.productionCost' },
  { key: 'packagingCost', labelKey: 'profit.form.cost.packagingCost' },
  { key: 'inboundShipping', labelKey: 'profit.form.cost.inboundShipping' },
  { key: 'outboundShipping', labelKey: 'profit.form.cost.outboundShipping' },
  { key: 'platformFees', labelKey: 'profit.form.cost.platformFees' },
  { key: 'paymentFees', labelKey: 'profit.form.cost.paymentFees' },
  { key: 'advertisingCost', labelKey: 'profit.form.cost.advertisingCost' },
  { key: 'refundAllowance', labelKey: 'profit.form.cost.refundAllowance' },
  { key: 'taxCost', labelKey: 'profit.form.cost.taxCost' },
  { key: 'otherCosts', labelKey: 'profit.form.cost.otherCosts' },
];

/**
 * Platforms with a built-in fee rule. The engine resolves ids
 * case-insensitively, so the form stores the canonical lowercase ids.
 */
const PLATFORM_OPTIONS = [
  { value: 'etsy', label: 'Etsy' },
  { value: 'temu', label: 'Temu' },
] as const;

/**
 * Markets offered in the form. Only some of them carry a built-in fee rule;
 * `SG` is selectable but has no built-in rule, so the form warns instead of
 * inventing rates (see `NO_BUILT_IN_FEE_RULE_MARKETS`).
 */
const MARKET_CODES = ['US', 'GB', 'DE', 'FR', 'CA', 'AU', 'SG'] as const;

/** Markets without a built-in Etsy/Temu fee rule; rates must be entered manually. */
const NO_BUILT_IN_FEE_RULE_MARKETS = new Set<string>(['SG']);

const KNOWN_PLATFORMS = new Set<string>(PLATFORM_OPTIONS.map((option) => option.value));

function normalizePlatform(value: string): string {
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  return KNOWN_PLATFORMS.has(lower) ? lower : trimmed;
}

/** `UK` is the UI alias; the fee engine keys the market as `GB`. */
function normalizeMarket(value: string): string {
  const upper = value.trim().toUpperCase();
  return upper === 'UK' ? 'GB' : upper;
}

function withCurrentOption(
  options: readonly { value: string; label: string }[],
  current: string,
): readonly { value: string; label: string }[] {
  const value = current.trim();
  if (value === '' || options.some((option) => option.value === value)) {
    return options;
  }
  return [...options, { value, label: value }];
}

function todayDateInput(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * First-render defaults supplied by the caller (the product detail page).
 * Every value must come from the same primary listing; missing values stay
 * blank so no price, cost or fee is invented.
 */
export interface ProfitCalculatorDefaults {
  currency?: string | undefined;
  platform?: string | undefined;
  market?: string | undefined;
  sellingPrice?: number | undefined;
}

function createEmptyForm(defaults?: ProfitCalculatorDefaults): FormState {
  return {
    sellingPrice: defaults?.sellingPrice === undefined ? '' : String(defaults.sellingPrice),
    quantity: '1',
    currency: defaults?.currency?.toUpperCase() ?? 'USD',
    platform: defaults?.platform ?? '',
    market: defaults?.market?.toUpperCase() ?? '',
    effectiveFrom: todayDateInput(),
    effectiveTo: '',
    transactionFeeRate: '',
    paymentFeeRate: '',
    referralFeeRate: '',
    fixedPaymentFee: '',
    listingFee: '',
    sourceUrl: '',
    verifiedAt: '',
    purchaseCost: '',
    productionCost: '',
    packagingCost: '',
    inboundShipping: '',
    outboundShipping: '',
    platformFees: '',
    paymentFees: '',
    advertisingCost: '',
    refundAllowance: '',
    taxCost: '',
    otherCosts: '',
  };
}

/** Render a 0–1 fee rate as the percentage string the form expects. */
function percentInput(value: number | undefined): string {
  if (value === undefined) {
    return '';
  }
  return String(Math.round(value * 10000) / 100);
}

function dateInput(value: string | undefined): string {
  return value === undefined ? '' : value.slice(0, 10);
}

/** Populate the editable form from a persisted scenario input. */
function formFromInput(input: ProfitCalculationInput): FormState {
  const { costs, feeRule } = input;
  return {
    sellingPrice: String(input.sellingPrice),
    quantity: String(input.quantity),
    currency: costs.currency,
    platform: normalizePlatform(feeRule.platformId),
    market: normalizeMarket(feeRule.marketId),
    effectiveFrom: dateInput(feeRule.effectiveFrom),
    effectiveTo: dateInput(feeRule.effectiveTo),
    transactionFeeRate: percentInput(feeRule.transactionFeeRate),
    paymentFeeRate: percentInput(feeRule.paymentFeeRate),
    referralFeeRate: percentInput(feeRule.referralFeeRate),
    fixedPaymentFee: feeRule.fixedPaymentFee === undefined ? '' : String(feeRule.fixedPaymentFee),
    listingFee: feeRule.listingFee === undefined ? '' : String(feeRule.listingFee),
    sourceUrl: feeRule.sourceUrl ?? '',
    verifiedAt: dateInput(feeRule.verifiedAt),
    purchaseCost: String(costs.purchaseCost),
    productionCost: String(costs.productionCost),
    packagingCost: String(costs.packagingCost),
    inboundShipping: String(costs.inboundShipping),
    outboundShipping: String(costs.outboundShipping),
    platformFees: String(costs.platformFees),
    paymentFees: String(costs.paymentFees),
    advertisingCost: String(costs.advertisingCost),
    refundAllowance: String(costs.refundAllowance),
    taxCost: String(costs.taxCost),
    otherCosts: String(costs.otherCosts),
  };
}

type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };
type BuildResult = { ok: true; input: ProfitCalculationInput } | { ok: false; error: string };

function requiredNonNegative(
  value: string,
  label: string,
  t: TranslateFunction,
): ParseResult<number> {
  const trimmed = value.trim();
  if (trimmed === '') {
    return { ok: false, error: t('profit.validation.required', { field: label }) };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { ok: false, error: t('profit.validation.nonNegative', { field: label }) };
  }
  return { ok: true, value: parsed };
}

function optionalNonNegative(
  value: string,
  label: string,
  emptyValue: number,
  t: TranslateFunction,
): ParseResult<number> {
  const trimmed = value.trim();
  if (trimmed === '') {
    return { ok: true, value: emptyValue };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { ok: false, error: t('profit.validation.nonNegative', { field: label }) };
  }
  return { ok: true, value: parsed };
}

function optionalAmount(
  value: string,
  label: string,
  t: TranslateFunction,
): ParseResult<number | undefined> {
  const trimmed = value.trim();
  if (trimmed === '') {
    return { ok: true, value: undefined };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { ok: false, error: t('profit.validation.nonNegative', { field: label }) };
  }
  return { ok: true, value: parsed };
}

/** Fee-rule rates are entered as percentages and sent as 0–1 fractions. */
function optionalPercent(
  value: string,
  label: string,
  t: TranslateFunction,
): ParseResult<number | undefined> {
  const trimmed = value.trim();
  if (trimmed === '') {
    return { ok: true, value: undefined };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    return { ok: false, error: t('profit.validation.between0And100', { field: label }) };
  }
  return { ok: true, value: parsed / 100 };
}

function dateInputToIso(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === '') {
    return undefined;
  }
  const date = new Date(`${trimmed}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function buildInput(form: FormState, t: TranslateFunction): BuildResult {
  const sellingPrice = requiredNonNegative(form.sellingPrice, t('profit.form.sellingPrice'), t);
  if (!sellingPrice.ok) {
    return sellingPrice;
  }

  const quantity = Number(form.quantity.trim());
  if (!Number.isInteger(quantity) || quantity <= 0) {
    return { ok: false, error: t('profit.validation.positiveInteger') };
  }

  const platform = form.platform.trim();
  if (platform === '') {
    return {
      ok: false,
      error: t('profit.validation.required', { field: t('profit.form.platform') }),
    };
  }
  const market = form.market.trim();
  if (market === '') {
    return {
      ok: false,
      error: t('profit.validation.required', { field: t('profit.form.market') }),
    };
  }

  const currency = form.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    return { ok: false, error: t('profit.validation.currency') };
  }

  const effectiveFrom = dateInputToIso(form.effectiveFrom);
  if (effectiveFrom === undefined) {
    return {
      ok: false,
      error: t('profit.validation.required', { field: t('profit.form.effectiveFrom') }),
    };
  }
  const effectiveTo = dateInputToIso(form.effectiveTo);
  if (form.effectiveTo.trim() !== '' && effectiveTo === undefined) {
    return { ok: false, error: t('profit.validation.effectiveTo') };
  }
  const verifiedAt = dateInputToIso(form.verifiedAt);
  if (form.verifiedAt.trim() !== '' && verifiedAt === undefined) {
    return { ok: false, error: t('profit.validation.verifiedAt') };
  }

  const purchaseCost = optionalNonNegative(
    form.purchaseCost,
    t('profit.form.cost.purchaseCost'),
    0,
    t,
  );
  if (!purchaseCost.ok) {
    return purchaseCost;
  }
  const productionCost = optionalNonNegative(
    form.productionCost,
    t('profit.form.cost.productionCost'),
    0,
    t,
  );
  if (!productionCost.ok) {
    return productionCost;
  }
  const packagingCost = optionalNonNegative(
    form.packagingCost,
    t('profit.form.cost.packagingCost'),
    0,
    t,
  );
  if (!packagingCost.ok) {
    return packagingCost;
  }
  const inboundShipping = optionalNonNegative(
    form.inboundShipping,
    t('profit.form.cost.inboundShipping'),
    0,
    t,
  );
  if (!inboundShipping.ok) {
    return inboundShipping;
  }
  const outboundShipping = optionalNonNegative(
    form.outboundShipping,
    t('profit.form.cost.outboundShipping'),
    0,
    t,
  );
  if (!outboundShipping.ok) {
    return outboundShipping;
  }
  const platformFees = optionalNonNegative(
    form.platformFees,
    t('profit.form.cost.platformFees'),
    0,
    t,
  );
  if (!platformFees.ok) {
    return platformFees;
  }
  const paymentFees = optionalNonNegative(
    form.paymentFees,
    t('profit.form.cost.paymentFees'),
    0,
    t,
  );
  if (!paymentFees.ok) {
    return paymentFees;
  }
  const advertisingCost = optionalNonNegative(
    form.advertisingCost,
    t('profit.form.cost.advertisingCost'),
    0,
    t,
  );
  if (!advertisingCost.ok) {
    return advertisingCost;
  }
  const refundAllowance = optionalNonNegative(
    form.refundAllowance,
    t('profit.form.cost.refundAllowance'),
    0,
    t,
  );
  if (!refundAllowance.ok) {
    return refundAllowance;
  }
  const taxCost = optionalNonNegative(form.taxCost, t('profit.form.cost.taxCost'), 0, t);
  if (!taxCost.ok) {
    return taxCost;
  }
  const otherCosts = optionalNonNegative(form.otherCosts, t('profit.form.cost.otherCosts'), 0, t);
  if (!otherCosts.ok) {
    return otherCosts;
  }

  const transactionFeeRate = optionalPercent(
    form.transactionFeeRate,
    t('profit.form.transactionFeeRate'),
    t,
  );
  if (!transactionFeeRate.ok) {
    return transactionFeeRate;
  }
  const paymentFeeRate = optionalPercent(form.paymentFeeRate, t('profit.form.paymentFeeRate'), t);
  if (!paymentFeeRate.ok) {
    return paymentFeeRate;
  }
  const referralFeeRate = optionalPercent(
    form.referralFeeRate,
    t('profit.form.referralFeeRate'),
    t,
  );
  if (!referralFeeRate.ok) {
    return referralFeeRate;
  }
  const fixedPaymentFee = optionalAmount(form.fixedPaymentFee, t('profit.form.fixedPaymentFee'), t);
  if (!fixedPaymentFee.ok) {
    return fixedPaymentFee;
  }
  const listingFee = optionalAmount(form.listingFee, t('profit.form.listingFee'), t);
  if (!listingFee.ok) {
    return listingFee;
  }

  const sourceUrl = form.sourceUrl.trim();
  if (sourceUrl !== '') {
    try {
      // The contract requires a URL; reject unusable input before the IPC call.
      new URL(sourceUrl);
    } catch {
      return { ok: false, error: t('profit.validation.sourceUrl') };
    }
  }

  const costs: ProductCostProfile = {
    purchaseCost: purchaseCost.value,
    productionCost: productionCost.value,
    packagingCost: packagingCost.value,
    inboundShipping: inboundShipping.value,
    outboundShipping: outboundShipping.value,
    platformFees: platformFees.value,
    paymentFees: paymentFees.value,
    advertisingCost: advertisingCost.value,
    refundAllowance: refundAllowance.value,
    taxCost: taxCost.value,
    otherCosts: otherCosts.value,
    currency,
  };

  const feeRule: PlatformFeeRule = {
    platformId: platform,
    marketId: market,
    effectiveFrom,
    ...(effectiveTo === undefined ? {} : { effectiveTo }),
    ...(transactionFeeRate.value === undefined
      ? {}
      : { transactionFeeRate: transactionFeeRate.value }),
    ...(paymentFeeRate.value === undefined ? {} : { paymentFeeRate: paymentFeeRate.value }),
    ...(referralFeeRate.value === undefined ? {} : { referralFeeRate: referralFeeRate.value }),
    ...(fixedPaymentFee.value === undefined ? {} : { fixedPaymentFee: fixedPaymentFee.value }),
    ...(listingFee.value === undefined ? {} : { listingFee: listingFee.value }),
    ...(sourceUrl === '' ? {} : { sourceUrl }),
    ...(verifiedAt === undefined ? {} : { verifiedAt }),
  };

  return {
    ok: true,
    input: {
      sellingPrice: sellingPrice.value,
      quantity,
      costs,
      feeRule,
    },
  };
}

function parseNumberList(
  value: string,
  label: string,
  options: { min: number; max?: number; divideBy100?: boolean; positive?: boolean },
  t: TranslateFunction,
): ParseResult<number[]> {
  const parts = value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  const values: number[] = [];

  for (const part of parts) {
    const parsed = Number(part);
    const outOfBounds =
      !Number.isFinite(parsed) ||
      parsed < options.min ||
      (options.positive === true && parsed <= options.min) ||
      (options.max !== undefined && parsed > options.max);
    if (outOfBounds) {
      const key =
        options.positive === true
          ? 'profit.validation.list.greaterThan'
          : options.max === undefined
            ? 'profit.validation.list.atLeast'
            : 'profit.validation.list.between';
      return {
        ok: false,
        error: t(key, {
          field: label,
          min: options.min,
          ...(options.max === undefined ? {} : { max: options.max }),
        }),
      };
    }
    values.push(options.divideBy100 === true ? parsed / 100 : parsed);
  }

  return { ok: true, value: values };
}

interface FieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'number' | 'date' | 'url' | undefined;
  placeholder?: string | undefined;
  step?: string | undefined;
  min?: string | undefined;
  hint?: string | undefined;
  /** When present, renders a dropdown instead of a text input. */
  options?: readonly { value: string; label: string }[] | undefined;
}

function Field({
  id,
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
  step,
  min,
  hint,
  options,
}: FieldProps) {
  if (options !== undefined) {
    return (
      <SelectField
        id={id}
        label={label}
        value={value}
        options={options}
        onValueChange={onChange}
        {...(placeholder === undefined ? {} : { placeholder })}
        {...(hint === undefined ? {} : { hint, hintId: `${id}-hint` })}
      />
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        {...(step === undefined ? {} : { step })}
        {...(min === undefined ? {} : { min })}
        {...(type === 'number' ? { inputMode: 'decimal' as const } : {})}
      />
      {hint === undefined ? null : <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

interface ResultMetric {
  label: string;
  value: string;
}

interface SimulationFormState {
  sellingPrices: string;
  purchaseCosts: string;
  advertisingCosts: string;
  refundRates: string;
  exchangeRates: string;
}

function createEmptySimulationForm(): SimulationFormState {
  return {
    sellingPrices: '',
    purchaseCosts: '',
    advertisingCosts: '',
    refundRates: '',
    exchangeRates: '',
  };
}

function formatMonths(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function resultMetrics(
  result: ProfitCalculationResult | undefined,
  currency: string,
  t: TranslateFunction,
): ResultMetric[] {
  const labels = {
    revenue: t('profit.metric.revenue'),
    totalVariableCost: t('profit.metric.totalVariableCost'),
    grossProfit: t('profit.metric.grossProfit'),
    netProfit: t('profit.metric.netProfit'),
    grossMargin: t('profit.metric.grossMargin'),
    netMargin: t('profit.metric.netMargin'),
    breakEvenPrice: t('profit.metric.breakEvenPrice'),
  };

  if (result === undefined) {
    return [
      { label: labels.revenue, value: '—' },
      { label: labels.totalVariableCost, value: '—' },
      { label: labels.grossProfit, value: '—' },
      { label: labels.netProfit, value: '—' },
      { label: labels.grossMargin, value: '—' },
      { label: labels.netMargin, value: '—' },
      { label: labels.breakEvenPrice, value: '—' },
    ];
  }

  return [
    { label: labels.revenue, value: formatMoney(result.revenue, currency) },
    { label: labels.totalVariableCost, value: formatMoney(result.totalVariableCost, currency) },
    { label: labels.grossProfit, value: formatMoney(result.grossProfit, currency) },
    { label: labels.netProfit, value: formatMoney(result.netProfit, currency) },
    { label: labels.grossMargin, value: formatPercent(result.grossMargin) },
    { label: labels.netMargin, value: formatPercent(result.netMargin) },
    { label: labels.breakEvenPrice, value: formatMoney(result.breakEvenPrice, currency) },
  ];
}

export interface ProfitCalculatorProps {
  /** When set, saved scenarios are linked to this product. */
  productId?: string | undefined;
  /**
   * Quote applied by the user. Its unit price fills the purchase cost only
   * when the currencies match; a mismatch shows an explicit warning instead of
   * converting silently. Re-applies only when the quote changes.
   */
  initialQuote?: SupplierQuote | undefined;
  /** First-render defaults; later reloads never overwrite user edits. */
  defaults?: ProfitCalculatorDefaults | undefined;
  /** Called after a scenario is saved, so the caller can refresh its data. */
  onSaved?: (() => void) | undefined;
}

/**
 * Profit calculator (§15.1).
 *
 * Every monetary and margin figure is produced by `profit.calculate` and
 * `profit.simulate`; this component never re-implements the profit formula.
 * The form starts empty apart from the quantity, currency and effective date,
 * so no fee rate or cost is invented before the user enters one.
 */
export function ProfitCalculator({
  productId,
  initialQuote,
  defaults,
  onSaved,
}: ProfitCalculatorProps = {}) {
  const t = useT();
  const [form, setForm] = useState<FormState>(() => createEmptyForm(defaults));
  const [result, setResult] = useState<ProfitCalculationResult | undefined>(undefined);
  const [resultCurrency, setResultCurrency] = useState('USD');
  const [calculateError, setCalculateError] = useState<ActionError | undefined>(undefined);
  const [calculating, setCalculating] = useState(false);
  const [fixedCosts, setFixedCosts] = useState('');
  const [paybackMoq, setPaybackMoq] = useState('');
  const [monthlyUnits, setMonthlyUnits] = useState('');
  const [reportingExchangeRate, setReportingExchangeRate] = useState('');
  const [payback, setPayback] = useState<ProfitPaybackResult | undefined>(undefined);
  /** Reporting rate captured when `payback` was computed, not the live input. */
  const [paybackReportingRate, setPaybackReportingRate] = useState<string | undefined>(undefined);
  const [paybackError, setPaybackError] = useState<string | undefined>(undefined);
  const [calculatingPayback, setCalculatingPayback] = useState(false);
  const [simulationRows, setSimulationRows] = useState<
    readonly ProfitSimulationResult[] | undefined
  >(undefined);
  const [simulationForm, setSimulationForm] =
    useState<SimulationFormState>(createEmptySimulationForm);
  const [simulationError, setSimulationError] = useState<string | undefined>(undefined);
  const [simulating, setSimulating] = useState(false);
  const [scenarioName, setScenarioName] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ActionError | undefined>(undefined);
  const [savedScenarioName, setSavedScenarioName] = useState<string | undefined>(undefined);
  const [loadedScenarioName, setLoadedScenarioName] = useState<string | undefined>(undefined);
  const [scenarioListVersion, setScenarioListVersion] = useState(0);
  const [quoteWarning, setQuoteWarning] = useState<string | undefined>(undefined);
  const [appliedQuote, setAppliedQuote] = useState<SupplierQuote | undefined>(undefined);
  /**
   * Identity of the quote the effect last handled, and whether automatic
   * application is suppressed (after a manual cost edit, a loaded scenario or
   * a currency change). A new quote object is an explicit "use quote" action
   * and always resets the suppression.
   */
  const handledQuote = useRef<SupplierQuote | undefined>(undefined);
  const quoteSuppressed = useRef(false);

  const setField = (key: keyof FormState, value: string): void => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  useEffect(() => {
    if (initialQuote === undefined) {
      return;
    }

    // A different quote object (including a fresh copy passed by an explicit
    // "use quote" click) wins over an earlier manual edit or loaded scenario.
    if (initialQuote !== handledQuote.current) {
      handledQuote.current = initialQuote;
      quoteSuppressed.current = false;
    }

    if (initialQuote.currency.toUpperCase() !== form.currency.toUpperCase()) {
      // No implicit conversion: the filled cost would silently be relabelled
      // in another currency, so drop its attribution and say why.
      setAppliedQuote(undefined);
      setQuoteWarning(
        t('profit.quote.currencyMismatch', {
          quoteCurrency: initialQuote.currency,
          calculationCurrency: form.currency,
        }),
      );
      return;
    }

    // A previous warning no longer applies once the currencies match again.
    setQuoteWarning(undefined);
    if (quoteSuppressed.current) {
      return;
    }

    setAppliedQuote(initialQuote);
    setForm((current) => ({ ...current, purchaseCost: String(initialQuote.unitPrice) }));
  }, [initialQuote, form.currency, appliedQuote, t]);

  /**
   * Manual purchase-cost edits drop the attribution: the saved scenario must
   * not claim the cost still comes from the quote.
   */
  const handleCostChange = (key: CostFieldKey, value: string): void => {
    if (key === 'purchaseCost') {
      quoteSuppressed.current = true;
      setAppliedQuote(undefined);
    }
    setField(key, value);
  };

  const handleCalculate = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const built = buildInput(form, t);
    if (!built.ok) {
      setCalculateError({ message: built.error });
      return;
    }
    const { input } = built;
    setCalculateError(undefined);
    setCalculating(true);
    void (async () => {
      try {
        const calculated = await ProfitService.CalculateUnitEconomics(
          input as Parameters<typeof ProfitService.CalculateUnitEconomics>[0],
        );
        setResult(calculated);
        setResultCurrency(input.costs.currency);
        setPayback(undefined);
        setPaybackReportingRate(undefined);
        setPaybackError(undefined);
      } catch (error) {
        setCalculateError(describeActionError(error, t('profit.error.calculateFailed')));
      } finally {
        setCalculating(false);
      }
    })();
  };

  const handleCalculatePayback = (): void => {
    if (result === undefined || calculatingPayback) {
      return;
    }

    const fixedCostsTrimmed = fixedCosts.trim();
    if (fixedCostsTrimmed === '') {
      setPaybackError(
        t('profit.payback.validation.required', { field: t('profit.payback.fixedCosts') }),
      );
      return;
    }
    const fixedCostsValue = Number(fixedCostsTrimmed);
    if (!Number.isFinite(fixedCostsValue) || fixedCostsValue < 0) {
      setPaybackError(
        t('profit.payback.validation.nonNegative', { field: t('profit.payback.fixedCosts') }),
      );
      return;
    }

    const moqTrimmed = paybackMoq.trim();
    if (moqTrimmed === '') {
      setPaybackError(t('profit.payback.validation.required', { field: t('profit.payback.moq') }));
      return;
    }
    const moqValue = Number(moqTrimmed);
    if (!Number.isInteger(moqValue) || moqValue <= 0) {
      setPaybackError(
        t('profit.payback.validation.positiveInteger', { field: t('profit.payback.moq') }),
      );
      return;
    }

    let expectedMonthlyUnits: number | undefined;
    const monthlyTrimmed = monthlyUnits.trim();
    if (monthlyTrimmed !== '') {
      const monthlyValue = Number(monthlyTrimmed);
      if (!Number.isFinite(monthlyValue) || monthlyValue <= 0) {
        setPaybackError(
          t('profit.payback.validation.positive', { field: t('profit.payback.monthlyUnits') }),
        );
        return;
      }
      expectedMonthlyUnits = monthlyValue;
    }

    let reportingRate: number | undefined;
    const rateTrimmed = reportingExchangeRate.trim();
    if (rateTrimmed !== '') {
      const rateValue = Number(rateTrimmed);
      if (!Number.isFinite(rateValue) || rateValue <= 0) {
        setPaybackError(
          t('profit.payback.validation.positive', {
            field: t('profit.payback.reportingExchangeRate'),
          }),
        );
        return;
      }
      reportingRate = rateValue;
    }

    const purchaseCostValue = Number(form.purchaseCost);
    if (!Number.isFinite(purchaseCostValue) || purchaseCostValue < 0) {
      setPaybackError(
        t('profit.payback.validation.nonNegative', {
          field: t('profit.form.cost.purchaseCost'),
        }),
      );
      return;
    }

    const paybackInput = {
      netProfitPerUnit: result.netProfit,
      purchaseCostPerUnit: purchaseCostValue,
      fixedCosts: fixedCostsValue,
      minimumOrderQuantity: Math.trunc(moqValue),
      ...(expectedMonthlyUnits === undefined ? {} : { expectedMonthlyUnits }),
      ...(reportingRate === undefined ? {} : { reportingExchangeRate: reportingRate }),
      currency: form.currency.trim().toUpperCase(),
    };

    setPaybackError(undefined);
    setCalculatingPayback(true);
    void (async () => {
      try {
        const computed = await ProfitService.CalculatePayback(paybackInput);
        setPayback(computed);
        setPaybackReportingRate(rateTrimmed === '' ? undefined : rateTrimmed);
      } catch (error) {
        setPayback(undefined);
        setPaybackReportingRate(undefined);
        setPaybackError(describeActionError(error, t('profit.error.paybackFailed')).message);
      } finally {
        setCalculatingPayback(false);
      }
    })();
  };

  const handleSimulate = (): void => {
    const built = buildInput(form, t);
    if (!built.ok) {
      setSimulationError(built.error);
      setSimulationRows(undefined);
      return;
    }

    const sellingPrices = parseNumberList(
      simulationForm.sellingPrices,
      t('profit.simulation.sellingPrices'),
      { min: 0 },
      t,
    );
    const purchaseCosts = parseNumberList(
      simulationForm.purchaseCosts,
      t('profit.simulation.purchaseCosts'),
      { min: 0 },
      t,
    );
    const advertisingCosts = parseNumberList(
      simulationForm.advertisingCosts,
      t('profit.simulation.advertisingCosts'),
      { min: 0 },
      t,
    );
    const refundRates = parseNumberList(
      simulationForm.refundRates,
      t('profit.simulation.refundRates'),
      { min: 0, max: 100, divideBy100: true },
      t,
    );
    const exchangeRates = parseNumberList(
      simulationForm.exchangeRates,
      t('profit.simulation.exchangeRates'),
      { min: 0, positive: true },
      t,
    );
    if (!sellingPrices.ok) {
      setSimulationError(sellingPrices.error);
      return;
    }
    if (!purchaseCosts.ok) {
      setSimulationError(purchaseCosts.error);
      return;
    }
    if (!advertisingCosts.ok) {
      setSimulationError(advertisingCosts.error);
      return;
    }
    if (!refundRates.ok) {
      setSimulationError(refundRates.error);
      return;
    }
    if (!exchangeRates.ok) {
      setSimulationError(exchangeRates.error);
      return;
    }

    const input: ProfitSimulationInput = {
      base: built.input,
      ...(sellingPrices.value.length === 0 ? {} : { sellingPrices: sellingPrices.value }),
      ...(purchaseCosts.value.length === 0 ? {} : { purchaseCosts: purchaseCosts.value }),
      ...(advertisingCosts.value.length === 0 ? {} : { advertisingCosts: advertisingCosts.value }),
      ...(refundRates.value.length === 0 ? {} : { refundRates: refundRates.value }),
      ...(exchangeRates.value.length === 0 ? {} : { exchangeRates: exchangeRates.value }),
    };

    setSimulationError(undefined);
    setSimulationRows(undefined);
    setSimulating(true);
    void (async () => {
      try {
        const rows = await ProfitService.SimulatePricing(
          input as Parameters<typeof ProfitService.SimulatePricing>[0],
        );
        setSimulationRows((rows ?? []) as unknown as readonly ProfitSimulationResult[]);
      } catch (error) {
        setSimulationError(describeActionError(error, t('profit.error.simulationFailed')).message);
      } finally {
        setSimulating(false);
      }
    })();
  };

  const handleSave = (): void => {
    const name = scenarioName.trim();
    if (name === '') {
      setSaveError({ message: t('profit.validation.scenarioNameRequired') });
      return;
    }
    const built = buildInput(form, t);
    if (!built.ok) {
      setSaveError({ message: built.error });
      return;
    }

    setSaveError(undefined);
    setSavedScenarioName(undefined);
    setSaving(true);
    // Provenance is recorded only while the purchase cost still belongs to the
    // applied quote; manual edits clear `appliedQuote`.
    const input: ProfitCalculationInput =
      appliedQuote === undefined
        ? built.input
        : {
            ...built.input,
            quoteId: appliedQuote.id,
            ...(appliedQuote.evidenceId === undefined
              ? {}
              : { quoteEvidenceId: appliedQuote.evidenceId }),
          };
    void (async () => {
      try {
        const scenario = await ProfitService.SaveScenario({
          name,
          input,
          ...(productId === undefined ? {} : { productId }),
        } as Parameters<typeof ProfitService.SaveScenario>[0]);
        setSavedScenarioName(scenario.name);
        setScenarioListVersion((current) => current + 1);
        onSaved?.();
      } catch (error) {
        setSaveError(describeActionError(error, t('profit.error.saveFailed')));
      } finally {
        setSaving(false);
      }
    })();
  };

  const handleLoadScenario = (scenario: ProfitScenario): void => {
    // The loaded input replaces the form, so a quote applied earlier no longer
    // owns the purchase cost. Drop its provenance and keep the effect from
    // re-applying it over the restored numbers.
    quoteSuppressed.current = true;
    setAppliedQuote(undefined);
    setQuoteWarning(undefined);
    setForm(formFromInput(scenario.input));
    setResult(undefined);
    setCalculateError(undefined);
    setPayback(undefined);
    setPaybackReportingRate(undefined);
    setPaybackError(undefined);
    setSimulationRows(undefined);
    setSimulationError(undefined);
    setSaveError(undefined);
    setSavedScenarioName(undefined);
    setLoadedScenarioName(scenario.name);
  };

  const metrics = resultMetrics(result, resultCurrency, t);
  const normalizedPlatform = normalizePlatform(form.platform);
  const marketCode = normalizeMarket(form.market);
  // SG (and any other market without a built-in rule) needs manual rates; the
  // form says so instead of pretending a rate exists.
  const missingFeeRule =
    NO_BUILT_IN_FEE_RULE_MARKETS.has(marketCode) &&
    (normalizedPlatform === 'etsy' || normalizedPlatform === 'temu');
  const platformOptions = withCurrentOption(PLATFORM_OPTIONS, form.platform);
  const marketOptions = withCurrentOption(
    MARKET_CODES.map((code) => ({ value: code, label: t(`profit.market.${code}`) })),
    form.market,
  );

  return (
    <div className="flex flex-col gap-6">
      <form
        aria-label={t('profit.form.ariaLabel')}
        className="flex flex-col gap-4"
        onSubmit={handleCalculate}
      >
        <Card>
          <CardHeader>
            <CardTitle>{t('profit.form.price.title')}</CardTitle>
            <CardDescription>{t('profit.form.price.description')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <Field
              id="profit-selling-price"
              label={t('profit.form.sellingPrice')}
              type="number"
              min="0"
              step="0.01"
              value={form.sellingPrice}
              onChange={(value) => setField('sellingPrice', value)}
            />
            <Field
              id="profit-quantity"
              label={t('profit.form.quantity')}
              type="number"
              min="1"
              step="1"
              value={form.quantity}
              onChange={(value) => setField('quantity', value)}
            />
            <Field
              id="profit-currency"
              label={t('profit.form.currency')}
              value={form.currency}
              placeholder="USD"
              onChange={(value) => setField('currency', value)}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('profit.form.cost.title')}</CardTitle>
            <CardDescription>{t('profit.form.cost.description')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {COST_FIELDS.map((field) => (
              <Field
                key={field.key}
                id={`profit-${field.key}`}
                label={t(field.labelKey)}
                type="number"
                min="0"
                step="0.01"
                value={form[field.key]}
                onChange={(value) => handleCostChange(field.key, value)}
              />
            ))}
            {appliedQuote === undefined ? null : (
              <p className="text-xs text-muted-foreground sm:col-span-2 xl:col-span-3">
                {t('profit.quote.provenance', {
                  quoteId: appliedQuote.id,
                  supplier: appliedQuote.supplierId,
                  moq: appliedQuote.minimumOrderQuantity,
                  currency: appliedQuote.currency,
                })}
              </p>
            )}
            {quoteWarning === undefined ? null : (
              <div className="sm:col-span-2 xl:col-span-3">
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertDescription>{quoteWarning}</AlertDescription>
                </Alert>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('profit.form.fee.title')}</CardTitle>
            <CardDescription>{t('profit.form.fee.description')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {missingFeeRule ? (
              <div className="sm:col-span-2 xl:col-span-3">
                <Alert>
                  <CircleAlert />
                  <AlertDescription>
                    {t('profit.quote.noBuiltInFeeRule', { market: marketCode })}
                  </AlertDescription>
                </Alert>
              </div>
            ) : null}
            <Field
              id="profit-platform"
              label={t('profit.form.platform')}
              value={form.platform}
              placeholder={t('profit.placeholder.platform')}
              options={platformOptions}
              onChange={(value) => setField('platform', value)}
            />
            <Field
              id="profit-market"
              label={t('profit.form.market')}
              value={form.market}
              placeholder={t('profit.placeholder.market')}
              options={marketOptions}
              onChange={(value) => setField('market', value)}
            />
            <Field
              id="profit-effective-from"
              label={t('profit.form.effectiveFrom')}
              type="date"
              value={form.effectiveFrom}
              onChange={(value) => setField('effectiveFrom', value)}
            />
            <Field
              id="profit-effective-to"
              label={t('profit.form.effectiveTo')}
              type="date"
              value={form.effectiveTo}
              onChange={(value) => setField('effectiveTo', value)}
            />
            <Field
              id="profit-transaction-fee-rate"
              label={t('profit.form.transactionFeeRate')}
              type="number"
              min="0"
              step="0.01"
              value={form.transactionFeeRate}
              onChange={(value) => setField('transactionFeeRate', value)}
            />
            <Field
              id="profit-payment-fee-rate"
              label={t('profit.form.paymentFeeRate')}
              type="number"
              min="0"
              step="0.01"
              value={form.paymentFeeRate}
              onChange={(value) => setField('paymentFeeRate', value)}
            />
            <Field
              id="profit-referral-fee-rate"
              label={t('profit.form.referralFeeRate')}
              type="number"
              min="0"
              step="0.01"
              value={form.referralFeeRate}
              onChange={(value) => setField('referralFeeRate', value)}
            />
            <Field
              id="profit-fixed-payment-fee"
              label={t('profit.form.fixedPaymentFee')}
              type="number"
              min="0"
              step="0.01"
              value={form.fixedPaymentFee}
              onChange={(value) => setField('fixedPaymentFee', value)}
            />
            <Field
              id="profit-listing-fee"
              label={t('profit.form.listingFee')}
              type="number"
              min="0"
              step="0.01"
              value={form.listingFee}
              onChange={(value) => setField('listingFee', value)}
            />
            <Field
              id="profit-source-url"
              label={t('profit.form.sourceUrl')}
              type="url"
              value={form.sourceUrl}
              placeholder={t('profit.placeholder.sourceUrl')}
              onChange={(value) => setField('sourceUrl', value)}
            />
            <Field
              id="profit-verified-at"
              label={t('profit.form.verifiedAt')}
              type="date"
              value={form.verifiedAt}
              onChange={(value) => setField('verifiedAt', value)}
            />
          </CardContent>
        </Card>

        <div>
          <Button type="submit" disabled={calculating}>
            {calculating ? t('profit.form.calculating') : t('profit.form.calculate')}
          </Button>
        </div>
      </form>

      {calculateError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>
            {calculateError.code === 'NOT_IMPLEMENTED'
              ? t('profit.form.error.notImplemented')
              : t('profit.form.error.title')}
          </AlertTitle>
          <AlertDescription>{calculateError.message}</AlertDescription>
        </Alert>
      )}

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t('profit.form.feeSource.title')}</CardTitle>
          <CardDescription>{t('profit.form.feeSource.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">{t('profit.form.platform')}</dt>
              <dd className="truncate text-sm">
                {form.platform.trim() || t('profit.form.value.notSpecified')}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">{t('profit.form.market')}</dt>
              <dd className="truncate text-sm">
                {form.market.trim() || t('profit.form.value.notSpecified')}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">
                {t('profit.form.feeSource.effective')}
              </dt>
              <dd className="truncate text-sm">
                {form.effectiveFrom || t('profit.form.value.notSpecified')}
                {form.effectiveTo === '' ? '' : ` – ${form.effectiveTo}`}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">{t('profit.form.verifiedAt')}</dt>
              <dd className="truncate text-sm">
                {form.verifiedAt || t('profit.form.value.notVerified')}
              </dd>
            </div>
            <div className="min-w-0 sm:col-span-2 xl:col-span-4">
              <dt className="text-xs text-muted-foreground">{t('profit.form.sourceUrl')}</dt>
              <dd className="truncate text-sm">
                {form.sourceUrl.trim() === '' ? (
                  t('profit.form.value.notProvided')
                ) : (
                  <a
                    className="underline underline-offset-3"
                    href={form.sourceUrl.trim()}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {form.sourceUrl.trim()}
                  </a>
                )}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <section aria-label={t('profit.results.ariaLabel')} className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t('profit.results.title')}</h2>
        <p className="text-sm text-muted-foreground">
          {result === undefined ? t('profit.results.empty') : t('profit.results.last')}
        </p>
        <div
          role="list"
          aria-label={t('profit.results.listAriaLabel')}
          className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
        >
          {metrics.map((metric) => (
            <Card key={metric.label} role="listitem" size="sm">
              <CardHeader>
                <CardTitle>{metric.label}</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-xl font-semibold tabular-nums">{metric.value}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <Card>
        <CardHeader>
          <CardTitle>{t('profit.payback.title')}</CardTitle>
          <CardDescription>{t('profit.payback.description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Field
              id="profit-payback-fixed-costs"
              label={t('profit.payback.fixedCosts')}
              type="number"
              min="0"
              step="0.01"
              value={fixedCosts}
              onChange={setFixedCosts}
            />
            <Field
              id="profit-payback-moq"
              label={t('profit.payback.moq')}
              type="number"
              min="1"
              step="1"
              value={paybackMoq}
              onChange={setPaybackMoq}
            />
            <Field
              id="profit-payback-monthly-units"
              label={t('profit.payback.monthlyUnits')}
              type="number"
              min="0.0001"
              step="any"
              value={monthlyUnits}
              onChange={setMonthlyUnits}
            />
            <Field
              id="profit-payback-reporting-exchange-rate"
              label={t('profit.payback.reportingExchangeRate')}
              type="number"
              min="0.0001"
              step="any"
              value={reportingExchangeRate}
              onChange={setReportingExchangeRate}
              hint={t('profit.payback.reportingExchangeRateHint')}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              disabled={result === undefined || calculatingPayback}
              onClick={handleCalculatePayback}
            >
              {calculatingPayback ? t('profit.payback.calculating') : t('profit.payback.calculate')}
            </Button>
            {result === undefined ? (
              <p className="text-sm text-muted-foreground">{t('profit.payback.requiresResult')}</p>
            ) : null}
          </div>

          {paybackError === undefined ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('profit.payback.error.title')}</AlertTitle>
              <AlertDescription>{paybackError}</AlertDescription>
            </Alert>
          )}

          {payback === undefined ? null : (
            <section aria-label={t('profit.payback.result.title')} className="flex flex-col gap-3">
              <h3 className="text-base font-semibold">{t('profit.payback.result.title')}</h3>
              <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('profit.payback.result.breakEvenUnits')}
                  </dt>
                  <dd className="truncate text-sm tabular-nums">
                    {payback.breakEvenUnits === undefined ? '—' : String(payback.breakEvenUnits)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('profit.payback.result.inventory')}
                  </dt>
                  <dd className="truncate text-sm tabular-nums">
                    {formatMoney(payback.inventoryInvestment, resultCurrency)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('profit.payback.result.totalUpfront')}
                  </dt>
                  <dd className="truncate text-sm tabular-nums">
                    {formatMoney(payback.totalUpfrontCost, resultCurrency)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t('profit.payback.result.months')}
                  </dt>
                  <dd className="truncate text-sm tabular-nums">
                    {payback.paybackMonths === undefined
                      ? '—'
                      : formatMonths(payback.paybackMonths)}
                  </dd>
                </div>
                {payback.reportingTotalUpfrontCost === undefined ? null : (
                  <div className="min-w-0 sm:col-span-2 xl:col-span-4">
                    <dt className="text-xs text-muted-foreground">
                      {t('profit.payback.result.reportingTotalUpfront')}
                    </dt>
                    <dd className="text-sm tabular-nums">
                      {formatMoney(payback.reportingTotalUpfrontCost, resultCurrency)}
                    </dd>
                    <p className="text-xs text-muted-foreground">
                      {t('profit.payback.result.reportingNote', {
                        rate: paybackReportingRate ?? '',
                        currency: resultCurrency,
                      })}
                    </p>
                  </div>
                )}
              </dl>

              {payback.warnings.length === 0 ? null : (
                <div>
                  <h4 className="text-sm font-medium">{t('profit.payback.result.warnings')}</h4>
                  <ul className="list-disc pl-5 text-sm text-muted-foreground">
                    {payback.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div>
                <h4 className="text-sm font-medium">{t('profit.payback.result.assumptions')}</h4>
                <ul className="list-disc pl-5 text-sm text-muted-foreground">
                  {payback.assumptions.map((assumption) => (
                    <li key={assumption}>{assumption}</li>
                  ))}
                </ul>
              </div>
            </section>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('profit.simulation.title')}</CardTitle>
          <CardDescription>{t('profit.simulation.description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <Field
              id="profit-simulation-selling-prices"
              label={t('profit.simulation.sellingPrices')}
              value={simulationForm.sellingPrices}
              placeholder={t('profit.placeholder.sellingPrices')}
              onChange={(value) =>
                setSimulationForm((current) => ({ ...current, sellingPrices: value }))
              }
              hint={t('profit.simulation.sellingPricesHint')}
            />
            <Field
              id="profit-simulation-purchase-costs"
              label={t('profit.simulation.purchaseCosts')}
              value={simulationForm.purchaseCosts}
              placeholder={t('profit.placeholder.purchaseCosts')}
              onChange={(value) =>
                setSimulationForm((current) => ({ ...current, purchaseCosts: value }))
              }
              hint={t('profit.simulation.purchaseCostsHint')}
            />
            <Field
              id="profit-simulation-advertising"
              label={t('profit.simulation.advertisingCosts')}
              value={simulationForm.advertisingCosts}
              placeholder={t('profit.placeholder.advertisingCosts')}
              onChange={(value) =>
                setSimulationForm((current) => ({ ...current, advertisingCosts: value }))
              }
              hint={t('profit.simulation.advertisingCostsHint')}
            />
            <Field
              id="profit-simulation-refund-rates"
              label={t('profit.simulation.refundRates')}
              value={simulationForm.refundRates}
              placeholder={t('profit.placeholder.refundRates')}
              onChange={(value) =>
                setSimulationForm((current) => ({ ...current, refundRates: value }))
              }
              hint={t('profit.simulation.refundRatesHint')}
            />
            <Field
              id="profit-simulation-exchange-rates"
              label={t('profit.simulation.exchangeRates')}
              value={simulationForm.exchangeRates}
              placeholder={t('profit.placeholder.exchangeRates')}
              onChange={(value) =>
                setSimulationForm((current) => ({ ...current, exchangeRates: value }))
              }
              hint={t('profit.simulation.exchangeRatesHint')}
            />
          </div>
          <div>
            <Button type="button" variant="outline" disabled={simulating} onClick={handleSimulate}>
              {simulating ? t('profit.simulation.running') : t('profit.simulation.run')}
            </Button>
          </div>
          <ProfitSimulationTable
            rows={simulationRows}
            isLoading={simulating}
            error={simulationError}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('profit.save.title')}</CardTitle>
          <CardDescription>{t('profit.save.description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5 sm:max-w-sm">
            <Label htmlFor="profit-scenario-name">{t('profit.save.nameLabel')}</Label>
            <Input
              id="profit-scenario-name"
              value={scenarioName}
              placeholder={t('profit.placeholder.scenarioName')}
              onChange={(event) => setScenarioName(event.target.value)}
            />
          </div>
          <div>
            <Button type="button" disabled={saving} onClick={handleSave}>
              {saving ? t('profit.save.saving') : t('profit.save.save')}
            </Button>
          </div>

          {saveError === undefined ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>
                {saveError.code === 'NOT_IMPLEMENTED'
                  ? t('profit.save.error.notImplemented')
                  : t('profit.save.error.title')}
              </AlertTitle>
              <AlertDescription>{saveError.message}</AlertDescription>
            </Alert>
          )}

          {savedScenarioName === undefined ? null : (
            <Alert>
              <CircleCheck />
              <AlertTitle>{t('profit.save.success.title')}</AlertTitle>
              <AlertDescription>
                {t('profit.save.success.description', { name: savedScenarioName })}
              </AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>

      <ProfitScenarioList key={scenarioListVersion} onLoad={handleLoadScenario} />

      {loadedScenarioName === undefined ? null : (
        <Alert>
          <CircleCheck />
          <AlertTitle>{t('profit.scenarios.loaded.title')}</AlertTitle>
          <AlertDescription>
            {t('profit.scenarios.loaded.description', { name: loadedScenarioName })}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

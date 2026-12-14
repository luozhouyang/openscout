import type { Supplier, SupplierQuote, SupplierQuoteUpsert } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Button } from '@product-scout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { Input } from '@product-scout/ui/components/input';
import { Label } from '@product-scout/ui/components/label';
import { CircleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { SelectField } from '../../components/select-field';
import { useT } from '../../i18n';
import {
  describeFormError,
  fromDateTimeInputValue,
  isHttpUrl,
  parseOptionalInteger,
  toDateTimeInputValue,
} from './form-utils';

export interface QuoteFormProps {
  /** Suppliers the quote can belong to; the selected supplier is preselected. */
  suppliers: readonly Supplier[];
  /** Existing quote when editing; omit to create a new one. */
  quote?: SupplierQuote;
  /** Supplier chosen in the surrounding section. */
  initialSupplierId?: string | undefined;
  /** True while the parent persists the saved quote. */
  submitting?: boolean;
  onSave: (input: SupplierQuoteUpsert) => Promise<void>;
  onCancel?: () => void;
}

/**
 * Create/edit form for a supplier quote. Required numeric fields are checked
 * client-side; the backend remains responsible for persistence and reference
 * validation.
 */
export function QuoteForm({
  suppliers,
  quote,
  initialSupplierId,
  submitting = false,
  onSave,
  onCancel,
}: QuoteFormProps) {
  const t = useT();
  const [supplierId, setSupplierId] = useState(quote?.supplierId ?? initialSupplierId ?? '');
  const [productId, setProductId] = useState(quote?.productId ?? '');
  const [unitPrice, setUnitPrice] = useState(quote === undefined ? '' : String(quote.unitPrice));
  const [currency, setCurrency] = useState(quote?.currency ?? 'USD');
  const [minimumOrderQuantity, setMinimumOrderQuantity] = useState(
    quote === undefined ? '' : String(quote.minimumOrderQuantity),
  );
  const [leadTimeDays, setLeadTimeDays] = useState(
    quote?.leadTimeDays === undefined ? '' : String(quote.leadTimeDays),
  );
  const [sourceUrl, setSourceUrl] = useState(quote?.sourceUrl ?? '');
  const [verifiedAt, setVerifiedAt] = useState(toDateTimeInputValue(quote?.verifiedAt));
  const [evidenceId, setEvidenceId] = useState(quote?.evidenceId ?? '');
  const [formError, setFormError] = useState<string | undefined>(undefined);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setFormError(undefined);

    if (supplierId === '') {
      setFormError(t('sourcing.quote.form.supplierRequired'));
      return;
    }

    const trimmedPrice = unitPrice.trim();
    const parsedPrice = Number(trimmedPrice);
    if (trimmedPrice === '' || Number.isNaN(parsedPrice) || parsedPrice < 0) {
      setFormError(t('sourcing.quote.form.unitPriceInvalid'));
      return;
    }

    const trimmedCurrency = currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(trimmedCurrency)) {
      setFormError(t('sourcing.quote.form.currencyInvalid'));
      return;
    }

    if (minimumOrderQuantity.trim() === '') {
      setFormError(t('sourcing.quote.form.moqRequired'));
      return;
    }
    const moq = parseOptionalInteger(minimumOrderQuantity);
    if (moq === null || moq === undefined || moq <= 0) {
      setFormError(t('sourcing.quote.form.moqInvalid'));
      return;
    }

    const leadTime = parseOptionalInteger(leadTimeDays);
    if (leadTime === null || (leadTime !== undefined && leadTime < 0)) {
      setFormError(t('sourcing.quote.form.leadTimeInvalid'));
      return;
    }

    const trimmedSourceUrl = sourceUrl.trim();
    if (trimmedSourceUrl !== '' && !isHttpUrl(trimmedSourceUrl)) {
      setFormError(t('sourcing.quote.form.sourceUrlInvalid'));
      return;
    }

    const verifiedAtValue = fromDateTimeInputValue(verifiedAt);
    const trimmedProductId = productId.trim();
    const trimmedEvidenceId = evidenceId.trim();

    const input: SupplierQuoteUpsert = {
      ...(quote === undefined ? {} : { id: quote.id }),
      supplierId,
      ...(trimmedProductId === '' ? {} : { productId: trimmedProductId }),
      unitPrice: parsedPrice,
      currency: trimmedCurrency,
      minimumOrderQuantity: moq,
      ...(leadTime === undefined ? {} : { leadTimeDays: leadTime }),
      ...(trimmedSourceUrl === '' ? {} : { sourceUrl: trimmedSourceUrl }),
      ...(verifiedAtValue === undefined ? {} : { verifiedAt: verifiedAtValue }),
      ...(trimmedEvidenceId === '' ? {} : { evidenceId: trimmedEvidenceId }),
    };

    try {
      await onSave(input);
    } catch (error) {
      setFormError(describeFormError(error, t('sourcing.error.saveFallback')));
    }
  };

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>
          {quote === undefined
            ? t('sourcing.quote.form.createTitle')
            : t('sourcing.quote.form.editTitle')}
        </CardTitle>
        <CardDescription>
          {quote === undefined
            ? t('sourcing.quote.form.createDescription')
            : t('sourcing.quote.form.editDescription')}
        </CardDescription>
      </CardHeader>
      <form onSubmit={(event) => void handleSubmit(event)}>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField
              id="quote-supplier"
              label={t('sourcing.quote.form.supplier')}
              value={supplierId}
              options={[
                { value: '', label: t('sourcing.quote.form.supplierRequired') },
                ...suppliers.map((supplier) => ({
                  value: supplier.id,
                  label: supplier.name,
                })),
              ]}
              onValueChange={setSupplierId}
              placeholder={t('sourcing.quote.form.supplierRequired')}
            />

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="quote-product">{t('sourcing.quote.form.product')}</Label>
              <Input
                id="quote-product"
                value={productId}
                placeholder={t('sourcing.quote.form.productPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setProductId(event.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="quote-unit-price">{t('sourcing.quote.form.unitPrice')}</Label>
              <Input
                id="quote-unit-price"
                inputMode="decimal"
                value={unitPrice}
                placeholder={t('sourcing.quote.form.unitPricePlaceholder')}
                onChange={(event) => setUnitPrice(event.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="quote-currency">{t('sourcing.quote.form.currency')}</Label>
              <Input
                id="quote-currency"
                value={currency}
                placeholder={t('sourcing.quote.form.currencyPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                className="uppercase"
                onChange={(event) => setCurrency(event.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="quote-moq">{t('sourcing.quote.form.moq')}</Label>
              <Input
                id="quote-moq"
                inputMode="numeric"
                value={minimumOrderQuantity}
                placeholder={t('sourcing.quote.form.moqPlaceholder')}
                onChange={(event) => setMinimumOrderQuantity(event.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="quote-lead-time">{t('sourcing.quote.form.leadTime')}</Label>
              <Input
                id="quote-lead-time"
                inputMode="numeric"
                value={leadTimeDays}
                placeholder={t('sourcing.quote.form.leadTimePlaceholder')}
                onChange={(event) => setLeadTimeDays(event.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="quote-source-url">{t('sourcing.quote.form.sourceUrl')}</Label>
              <Input
                id="quote-source-url"
                value={sourceUrl}
                placeholder={t('sourcing.quote.form.sourceUrlPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setSourceUrl(event.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="quote-verified-at">{t('sourcing.quote.form.verifiedAt')}</Label>
              <Input
                id="quote-verified-at"
                type="datetime-local"
                value={verifiedAt}
                onChange={(event) => setVerifiedAt(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {t('sourcing.quote.form.verifiedAtHint')}
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="quote-evidence">{t('sourcing.quote.form.evidenceId')}</Label>
              <Input
                id="quote-evidence"
                value={evidenceId}
                placeholder={t('sourcing.quote.form.evidenceIdPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setEvidenceId(event.target.value)}
              />
            </div>
          </div>

          {formError === undefined ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('sourcing.error.saveQuoteTitle')}</AlertTitle>
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
        </CardContent>
        <CardFooter className="mt-4 justify-end gap-2">
          {onCancel === undefined ? null : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={onCancel}
            >
              {t('sourcing.actions.cancel')}
            </Button>
          )}
          <Button type="submit" size="sm" disabled={submitting}>
            {submitting ? t('sourcing.actions.saving') : t('sourcing.actions.saveQuote')}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

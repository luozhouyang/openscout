import type {
  OpsConnection,
  OpsCreateListingInput,
  OpsCreateListingResult,
} from '../../../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/models';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@openscout/ui/components/dialog';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import { Textarea } from '@openscout/ui/components/textarea';
import { CircleAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';

import { SelectField } from '../../../components/select-field';
import { redactFailureReason } from '../../../components/task-diagnostics';
import { useT } from '../../../i18n';
import { OpsProductsService } from '../../../lib/bindings';
import { parsePriceToMinor } from '../shared/format';

export interface CreateListingDialogProps {
  open: boolean;
  connection: OpsConnection;
  platform: string;
  onClose: () => void;
  onCreated: (result: OpsCreateListingResult) => void;
}

interface FieldErrors {
  title?: string;
  description?: string;
  price?: string;
  quantity?: string;
  taxonomyId?: string;
  shippingProfileId?: string;
  sku?: string;
  productType?: string;
  attributesJson?: string;
}

function failureMessage(cause: unknown, fallback: string): string {
  const raw =
    cause instanceof Error
      ? cause.message
      : typeof cause === 'object' && cause !== null && 'message' in cause
        ? (cause as { message?: unknown }).message
        : typeof cause === 'string'
          ? cause
          : undefined;
  const redacted = typeof raw === 'string' ? redactFailureReason(raw) : undefined;
  return redacted !== undefined && redacted !== '' ? redacted : fallback;
}

function splitCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

function parsePositiveInteger(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

function FieldError({ id, message }: { id: string; message: string | undefined }): ReactNode {
  if (message === undefined) {
    return null;
  }
  return (
    <p id={id} role="alert" className="text-xs text-destructive">
      {message}
    </p>
  );
}

/**
 * Platform-aware listing creation form. Etsy-like and Amazon-like fields are
 * rendered according to the active connection's platform and translated into
 * the shared OpsCreateListingInput contract.
 */
export function CreateListingDialog({
  open,
  connection,
  platform,
  onClose,
  onCreated,
}: CreateListingDialogProps) {
  const t = useT();
  const defaultCurrency = connection.currency?.trim() || 'USD';
  const defaultCurrencyRef = useRef(defaultCurrency);
  defaultCurrencyRef.current = defaultCurrency;

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [currency, setCurrency] = useState(defaultCurrency);

  const [taxonomyId, setTaxonomyId] = useState('');
  const [whoMade, setWhoMade] = useState('i_did');
  const [whenMade, setWhenMade] = useState('made_to_order');
  const [shippingProfileId, setShippingProfileId] = useState('');
  const [tags, setTags] = useState('');
  const [materials, setMaterials] = useState('');

  const [sku, setSku] = useState('');
  const [productType, setProductType] = useState('');
  const [attributesJson, setAttributesJson] = useState('');

  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);

  const resetForm = useCallback((): void => {
    setTitle('');
    setDescription('');
    setPrice('');
    setQuantity('1');
    setCurrency(defaultCurrencyRef.current);
    setTaxonomyId('');
    setWhoMade('i_did');
    setWhenMade('made_to_order');
    setShippingProfileId('');
    setTags('');
    setMaterials('');
    setSku('');
    setProductType('');
    setAttributesJson('');
    setFieldErrors({});
    setSubmitError(undefined);
    setSubmitting(false);
  }, []);

  useEffect(() => {
    if (open) {
      resetForm();
    }
  }, [open, connection.id, platform, resetForm]);

  const isEtsy = platform === 'etsy';
  const isAmazon = platform === 'amazon';

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setSubmitError(undefined);

    const errors: FieldErrors = {};
    const trimmedTitle = title.trim();
    const trimmedDescription = description.trim();
    const priceMinor = parsePriceToMinor(price);
    const quantityValue = parsePositiveInteger(quantity);
    const currencyValue = currency.trim();

    if (trimmedTitle === '') {
      errors.title = t('opsProducts.create.validation.titleRequired');
    }
    if (isEtsy && trimmedDescription === '') {
      errors.description = t('opsProducts.create.validation.descriptionRequired');
    }
    if (priceMinor === null || priceMinor <= 0) {
      errors.price = t('opsProducts.create.validation.priceInvalid');
    }
    if (quantityValue === null) {
      errors.quantity = t('opsProducts.create.validation.quantityInvalid');
    }

    let taxonomyValue: number | null = null;
    if (isEtsy) {
      taxonomyValue = parsePositiveInteger(taxonomyId);
      if (taxonomyValue === null) {
        errors.taxonomyId = t('opsProducts.create.validation.taxonomyIdRequired');
      }
    }

    let shippingProfileValue: number | undefined;
    if (isEtsy && shippingProfileId.trim() !== '') {
      const parsedShipping = parsePositiveInteger(shippingProfileId);
      if (parsedShipping === null) {
        errors.shippingProfileId = t('opsProducts.create.validation.shippingProfileIdInvalid');
      } else {
        shippingProfileValue = parsedShipping;
      }
    }

    const trimmedSku = sku.trim();
    const trimmedProductType = productType.trim();
    let parsedAttributes: Record<string, unknown> | undefined;
    if (isAmazon) {
      if (trimmedSku === '') {
        errors.sku = t('opsProducts.create.validation.skuRequired');
      }
      if (trimmedProductType === '') {
        errors.productType = t('opsProducts.create.validation.productTypeRequired');
      }
      if (attributesJson.trim() !== '') {
        try {
          const parsed: unknown = JSON.parse(attributesJson);
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            errors.attributesJson = t('opsProducts.create.validation.attributesJsonInvalid');
          } else {
            parsedAttributes = parsed as Record<string, unknown>;
          }
        } catch {
          errors.attributesJson = t('opsProducts.create.validation.attributesJsonInvalid');
        }
      }
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0 || priceMinor === null || quantityValue === null) {
      return;
    }

    const input: OpsCreateListingInput = {
      connectionId: connection.id,
      title: trimmedTitle,
      priceMinor,
      quantity: quantityValue,
      currency: currencyValue,
    };
    if (trimmedDescription !== '') {
      input.description = trimmedDescription;
    }

    if (isEtsy) {
      if (taxonomyValue === null) {
        return;
      }
      input.taxonomyId = taxonomyValue;
      input.whoMade = whoMade;
      input.whenMade = whenMade;
      if (shippingProfileValue !== undefined) {
        input.shippingProfileId = shippingProfileValue;
      }
      const parsedTags = splitCommaList(tags);
      if (parsedTags.length > 0) {
        input.tags = parsedTags;
      }
      const parsedMaterials = splitCommaList(materials);
      if (parsedMaterials.length > 0) {
        input.materials = parsedMaterials;
      }
    }

    if (isAmazon) {
      input.sku = trimmedSku;
      input.productType = trimmedProductType;
      if (parsedAttributes !== undefined) {
        input.attributes = parsedAttributes;
      }
    }

    setSubmitting(true);
    try {
      const result = await OpsProductsService.CreateListing(input);
      onCreated(result);
      onClose();
    } catch (cause) {
      setSubmitError(failureMessage(cause, t('opsProducts.create.errorFallback')));
    } finally {
      setSubmitting(false);
    }
  };

  const fieldLabel = (key: string): string => t(`opsProducts.create.field.${key}`);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !submitting) {
          onClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('opsProducts.create.title')}</DialogTitle>
          <DialogDescription>{t('opsProducts.create.description')}</DialogDescription>
        </DialogHeader>
        <form
          aria-label={t('opsProducts.create.formLabel')}
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          {submitError === undefined ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('opsProducts.create.errorTitle')}</AlertTitle>
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          )}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ops-product-create-title">{fieldLabel('title')}</Label>
            <Input
              id="ops-product-create-title"
              value={title}
              disabled={submitting}
              autoComplete="off"
              aria-invalid={fieldErrors.title === undefined ? undefined : true}
              aria-describedby={
                fieldErrors.title === undefined ? undefined : 'ops-product-create-title-error'
              }
              onChange={(event) => setTitle(event.target.value)}
            />
            <FieldError id="ops-product-create-title-error" message={fieldErrors.title} />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ops-product-create-description">{fieldLabel('description')}</Label>
            <Textarea
              id="ops-product-create-description"
              value={description}
              disabled={submitting}
              aria-invalid={fieldErrors.description === undefined ? undefined : true}
              aria-describedby={
                fieldErrors.description === undefined
                  ? undefined
                  : 'ops-product-create-description-error'
              }
              onChange={(event) => setDescription(event.target.value)}
            />
            <FieldError
              id="ops-product-create-description-error"
              message={fieldErrors.description}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ops-product-create-price">{fieldLabel('price')}</Label>
              <Input
                id="ops-product-create-price"
                value={price}
                inputMode="decimal"
                disabled={submitting}
                autoComplete="off"
                aria-invalid={fieldErrors.price === undefined ? undefined : true}
                aria-describedby={
                  fieldErrors.price === undefined ? undefined : 'ops-product-create-price-error'
                }
                onChange={(event) => setPrice(event.target.value)}
              />
              <FieldError id="ops-product-create-price-error" message={fieldErrors.price} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ops-product-create-quantity">{fieldLabel('quantity')}</Label>
              <Input
                id="ops-product-create-quantity"
                value={quantity}
                inputMode="numeric"
                disabled={submitting}
                autoComplete="off"
                aria-invalid={fieldErrors.quantity === undefined ? undefined : true}
                aria-describedby={
                  fieldErrors.quantity === undefined
                    ? undefined
                    : 'ops-product-create-quantity-error'
                }
                onChange={(event) => setQuantity(event.target.value)}
              />
              <FieldError id="ops-product-create-quantity-error" message={fieldErrors.quantity} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ops-product-create-currency">{fieldLabel('currency')}</Label>
              <Input
                id="ops-product-create-currency"
                value={currency}
                disabled={submitting}
                autoComplete="off"
                onChange={(event) => setCurrency(event.target.value)}
              />
            </div>
          </div>

          {isEtsy ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-product-create-taxonomy-id">{fieldLabel('taxonomyId')}</Label>
                  <Input
                    id="ops-product-create-taxonomy-id"
                    value={taxonomyId}
                    inputMode="numeric"
                    disabled={submitting}
                    autoComplete="off"
                    aria-invalid={fieldErrors.taxonomyId === undefined ? undefined : true}
                    aria-describedby={
                      fieldErrors.taxonomyId === undefined
                        ? undefined
                        : 'ops-product-create-taxonomy-id-error'
                    }
                    onChange={(event) => setTaxonomyId(event.target.value)}
                  />
                  <FieldError
                    id="ops-product-create-taxonomy-id-error"
                    message={fieldErrors.taxonomyId}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-product-create-shipping-profile-id">
                    {fieldLabel('shippingProfileId')}
                  </Label>
                  <Input
                    id="ops-product-create-shipping-profile-id"
                    value={shippingProfileId}
                    inputMode="numeric"
                    disabled={submitting}
                    autoComplete="off"
                    aria-invalid={fieldErrors.shippingProfileId === undefined ? undefined : true}
                    aria-describedby={
                      fieldErrors.shippingProfileId === undefined
                        ? undefined
                        : 'ops-product-create-shipping-profile-id-error'
                    }
                    onChange={(event) => setShippingProfileId(event.target.value)}
                  />
                  <FieldError
                    id="ops-product-create-shipping-profile-id-error"
                    message={fieldErrors.shippingProfileId}
                  />
                </div>
                <SelectField
                  id="ops-product-create-who-made"
                  label={fieldLabel('whoMade')}
                  value={whoMade}
                  disabled={submitting}
                  options={[
                    { value: 'i_did', label: t('opsProducts.create.option.whoMade.iDid') },
                    {
                      value: 'someone_else',
                      label: t('opsProducts.create.option.whoMade.someoneElse'),
                    },
                    {
                      value: 'collective',
                      label: t('opsProducts.create.option.whoMade.collective'),
                    },
                  ]}
                  onValueChange={setWhoMade}
                />
                <SelectField
                  id="ops-product-create-when-made"
                  label={fieldLabel('whenMade')}
                  value={whenMade}
                  disabled={submitting}
                  options={[
                    {
                      value: 'made_to_order',
                      label: t('opsProducts.create.option.whenMade.madeToOrder'),
                    },
                    {
                      value: '2020_2026',
                      label: t('opsProducts.create.option.whenMade.from2020'),
                    },
                    {
                      value: 'before_2020',
                      label: t('opsProducts.create.option.whenMade.before2020'),
                    },
                  ]}
                  onValueChange={setWhenMade}
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-product-create-tags">{fieldLabel('tags')}</Label>
                  <Input
                    id="ops-product-create-tags"
                    value={tags}
                    placeholder={t('opsProducts.create.field.tagsPlaceholder')}
                    disabled={submitting}
                    autoComplete="off"
                    onChange={(event) => setTags(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-product-create-materials">{fieldLabel('materials')}</Label>
                  <Input
                    id="ops-product-create-materials"
                    value={materials}
                    placeholder={t('opsProducts.create.field.materialsPlaceholder')}
                    disabled={submitting}
                    autoComplete="off"
                    onChange={(event) => setMaterials(event.target.value)}
                  />
                </div>
              </div>
            </>
          ) : null}

          {isAmazon ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-product-create-sku">{fieldLabel('sku')}</Label>
                  <Input
                    id="ops-product-create-sku"
                    value={sku}
                    disabled={submitting}
                    autoComplete="off"
                    aria-invalid={fieldErrors.sku === undefined ? undefined : true}
                    aria-describedby={
                      fieldErrors.sku === undefined ? undefined : 'ops-product-create-sku-error'
                    }
                    onChange={(event) => setSku(event.target.value)}
                  />
                  <FieldError id="ops-product-create-sku-error" message={fieldErrors.sku} />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-product-create-product-type">
                    {fieldLabel('productType')}
                  </Label>
                  <Input
                    id="ops-product-create-product-type"
                    value={productType}
                    disabled={submitting}
                    autoComplete="off"
                    aria-invalid={fieldErrors.productType === undefined ? undefined : true}
                    aria-describedby={
                      fieldErrors.productType === undefined
                        ? undefined
                        : 'ops-product-create-product-type-error'
                    }
                    onChange={(event) => setProductType(event.target.value)}
                  />
                  <FieldError
                    id="ops-product-create-product-type-error"
                    message={fieldErrors.productType}
                  />
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ops-product-create-attributes-json">
                  {fieldLabel('attributesJson')}
                </Label>
                <Textarea
                  id="ops-product-create-attributes-json"
                  className="min-h-24 font-mono text-xs"
                  value={attributesJson}
                  placeholder={t('opsProducts.create.field.attributesJsonPlaceholder')}
                  disabled={submitting}
                  aria-invalid={fieldErrors.attributesJson === undefined ? undefined : true}
                  aria-describedby={
                    fieldErrors.attributesJson === undefined
                      ? undefined
                      : 'ops-product-create-attributes-json-error'
                  }
                  onChange={(event) => setAttributesJson(event.target.value)}
                />
                <FieldError
                  id="ops-product-create-attributes-json-error"
                  message={fieldErrors.attributesJson}
                />
              </div>
            </>
          ) : null}

          <DialogFooter className="-mx-4 -mb-4 mt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={onClose}
            >
              {t('opsProducts.create.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting}>
              {submitting ? t('opsProducts.create.submitting') : t('opsProducts.create.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

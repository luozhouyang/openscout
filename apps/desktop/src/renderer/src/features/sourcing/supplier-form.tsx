import type { JsonObject, Supplier, SupplierUpsert } from '@product-scout/contracts';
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
import { Textarea } from '@product-scout/ui/components/textarea';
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

type SupplierVerificationStatus = Supplier['verificationStatus'];

const VERIFICATION_OPTIONS: readonly SupplierVerificationStatus[] = [
  'unverified',
  'verified',
  'stale',
];

/** Connector platform ids; supplier.platform stays free text over IPC. */
const SUPPLIER_PLATFORMS = ['alibaba', '1688', 'etsy', 'temu'] as const;

const SUPPLIER_PLATFORM_LABELS: Record<(typeof SUPPLIER_PLATFORMS)[number], string> = {
  alibaba: 'Alibaba',
  '1688': '1688',
  etsy: 'Etsy',
  temu: 'Temu',
};

const KNOWN_SUPPLIER_PLATFORMS = new Set<string>(SUPPLIER_PLATFORMS);

/** Canonicalize a known platform; an unknown legacy value is kept verbatim. */
function normalizePlatform(value: string): string {
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  return KNOWN_SUPPLIER_PLATFORMS.has(lower) ? lower : trimmed;
}

function metadataNote(metadata: JsonObject | undefined): string {
  const note = metadata?.note;
  return typeof note === 'string' ? note : '';
}

export interface SupplierFormProps {
  /** Existing supplier when editing; omit to create a new one. */
  supplier?: Supplier;
  /** True while the parent persists the saved supplier. */
  submitting?: boolean;
  onSave: (input: SupplierUpsert) => Promise<void>;
  onCancel?: () => void;
}

/**
 * Create/edit form for a supplier. Optional fields are omitted from the
 * payload when blank rather than stored as empty strings, and numeric fields
 * are validated client-side before the backend sees them.
 */
export function SupplierForm({
  supplier,
  submitting = false,
  onSave,
  onCancel,
}: SupplierFormProps) {
  const t = useT();
  const [name, setName] = useState(supplier?.name ?? '');
  const [platform, setPlatform] = useState(normalizePlatform(supplier?.platform ?? ''));
  const [url, setUrl] = useState(supplier?.url ?? '');
  const [country, setCountry] = useState(supplier?.country ?? '');
  const [contact, setContact] = useState(supplier?.contact ?? '');
  const [minimumOrderQuantity, setMinimumOrderQuantity] = useState(
    supplier?.minimumOrderQuantity === undefined ? '' : String(supplier.minimumOrderQuantity),
  );
  const [leadTimeDays, setLeadTimeDays] = useState(
    supplier?.leadTimeDays === undefined ? '' : String(supplier.leadTimeDays),
  );
  const [verificationStatus, setVerificationStatus] = useState<SupplierVerificationStatus>(
    supplier?.verificationStatus ?? 'unverified',
  );
  const [verifiedAt, setVerifiedAt] = useState(toDateTimeInputValue(supplier?.verifiedAt));
  const [note, setNote] = useState(metadataNote(supplier?.metadata));
  const [formError, setFormError] = useState<string | undefined>(undefined);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setFormError(undefined);

    const trimmedName = name.trim();
    if (trimmedName === '') {
      setFormError(t('sourcing.supplier.form.nameRequired'));
      return;
    }

    const trimmedUrl = url.trim();
    if (trimmedUrl !== '' && !isHttpUrl(trimmedUrl)) {
      setFormError(t('sourcing.supplier.form.urlInvalid'));
      return;
    }

    const moq = parseOptionalInteger(minimumOrderQuantity);
    if (moq === null || (moq !== undefined && moq <= 0)) {
      setFormError(t('sourcing.supplier.form.moqInvalid'));
      return;
    }

    const leadTime = parseOptionalInteger(leadTimeDays);
    if (leadTime === null || (leadTime !== undefined && leadTime < 0)) {
      setFormError(t('sourcing.supplier.form.leadTimeInvalid'));
      return;
    }

    const metadata: JsonObject = { ...supplier?.metadata };
    const trimmedNote = note.trim();
    if (trimmedNote === '') {
      delete metadata.note;
    } else {
      metadata.note = trimmedNote;
    }

    const verifiedAtValue = fromDateTimeInputValue(verifiedAt);
    const trimmedPlatform = platform.trim();
    const trimmedCountry = country.trim();
    const trimmedContact = contact.trim();

    const input: SupplierUpsert = {
      ...(supplier === undefined ? {} : { id: supplier.id }),
      name: trimmedName,
      ...(trimmedPlatform === '' ? {} : { platform: trimmedPlatform }),
      ...(trimmedUrl === '' ? {} : { url: trimmedUrl }),
      ...(trimmedCountry === '' ? {} : { country: trimmedCountry }),
      ...(trimmedContact === '' ? {} : { contact: trimmedContact }),
      ...(moq === undefined ? {} : { minimumOrderQuantity: moq }),
      ...(leadTime === undefined ? {} : { leadTimeDays: leadTime }),
      verificationStatus,
      ...(verifiedAtValue === undefined ? {} : { verifiedAt: verifiedAtValue }),
      metadata,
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
          {supplier === undefined
            ? t('sourcing.supplier.form.createTitle')
            : t('sourcing.supplier.form.editTitle', { name: supplier.name })}
        </CardTitle>
        <CardDescription>
          {supplier === undefined
            ? t('sourcing.supplier.form.createDescription')
            : t('sourcing.supplier.form.editDescription')}
        </CardDescription>
      </CardHeader>
      <form onSubmit={(event) => void handleSubmit(event)}>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="supplier-name">{t('sourcing.supplier.form.name')}</Label>
              <Input
                id="supplier-name"
                value={name}
                placeholder={t('sourcing.supplier.form.namePlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setName(event.target.value)}
              />
            </div>

            <SelectField
              id="supplier-platform"
              label={t('sourcing.supplier.form.platform')}
              value={platform}
              options={[
                { value: '', label: t('sourcing.supplier.form.platformNone') },
                ...SUPPLIER_PLATFORMS.map((value) => ({
                  value,
                  label: SUPPLIER_PLATFORM_LABELS[value],
                })),
                ...(platform.trim() !== '' && !KNOWN_SUPPLIER_PLATFORMS.has(platform.trim())
                  ? [{ value: platform, label: platform }]
                  : []),
              ]}
              onValueChange={setPlatform}
            />

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="supplier-url">{t('sourcing.supplier.form.url')}</Label>
              <Input
                id="supplier-url"
                value={url}
                placeholder={t('sourcing.supplier.form.urlPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setUrl(event.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="supplier-country">{t('sourcing.supplier.form.country')}</Label>
              <Input
                id="supplier-country"
                value={country}
                placeholder={t('sourcing.supplier.form.countryPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setCountry(event.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="supplier-contact">{t('sourcing.supplier.form.contact')}</Label>
              <Input
                id="supplier-contact"
                value={contact}
                placeholder={t('sourcing.supplier.form.contactPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setContact(event.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="supplier-moq">{t('sourcing.supplier.form.moq')}</Label>
              <Input
                id="supplier-moq"
                inputMode="numeric"
                value={minimumOrderQuantity}
                placeholder={t('sourcing.supplier.form.moqPlaceholder')}
                onChange={(event) => setMinimumOrderQuantity(event.target.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="supplier-lead-time">{t('sourcing.supplier.form.leadTime')}</Label>
              <Input
                id="supplier-lead-time"
                inputMode="numeric"
                value={leadTimeDays}
                placeholder={t('sourcing.supplier.form.leadTimePlaceholder')}
                onChange={(event) => setLeadTimeDays(event.target.value)}
              />
            </div>

            <SelectField
              id="supplier-verification"
              label={t('sourcing.supplier.form.verificationStatus')}
              value={verificationStatus}
              options={VERIFICATION_OPTIONS.map((status) => ({
                value: status,
                label: t(`sourcing.supplier.verification.${status}`),
              }))}
              onValueChange={(value) => {
                setVerificationStatus(value as SupplierVerificationStatus);
              }}
            />

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="supplier-verified-at">{t('sourcing.supplier.form.verifiedAt')}</Label>
              <Input
                id="supplier-verified-at"
                type="datetime-local"
                value={verifiedAt}
                onChange={(event) => setVerifiedAt(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {t('sourcing.supplier.form.verifiedAtHint')}
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="supplier-note">{t('sourcing.supplier.form.metadataNote')}</Label>
            <Textarea
              id="supplier-note"
              value={note}
              placeholder={t('sourcing.supplier.form.metadataNotePlaceholder')}
              onChange={(event) => setNote(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {t('sourcing.supplier.form.metadataNoteHint')}
            </p>
          </div>

          {formError === undefined ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('sourcing.error.saveSupplierTitle')}</AlertTitle>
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
            {submitting ? t('sourcing.actions.saving') : t('sourcing.actions.saveSupplier')}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

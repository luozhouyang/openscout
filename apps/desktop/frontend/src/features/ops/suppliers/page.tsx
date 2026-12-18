import type {
  OpsSaveSupplierInput,
  OpsSupplier,
} from '../../../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/models';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';
import { Textarea } from '@openscout/ui/components/textarea';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { EmptyState } from '../../../components/empty-state';
import { LoadingState } from '../../../components/loading-state';
import { PageHeader } from '../../../components/page-header';
import { PageShell } from '../../../components/page-shell';
import { redactFailureReason } from '../../../components/task-diagnostics';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { useT } from '../../../i18n';
import { OpsSuppliersService } from '../../../lib/bindings';

type SupplierFormMode = { kind: 'create' } | { kind: 'edit'; supplier: OpsSupplier };

function toErrorMessage(caught: unknown, fallback: string): string {
  const raw =
    caught instanceof Error
      ? caught.message
      : typeof caught === 'string'
        ? caught
        : typeof caught === 'object' && caught !== null && 'message' in caught
          ? (caught as { message?: unknown }).message
          : undefined;
  return (typeof raw === 'string' ? redactFailureReason(raw) : undefined) ?? fallback;
}

function parseOptionalNonNegativeInteger(value: string): number | undefined | null {
  const trimmed = value.trim();
  if (trimmed === '') {
    return undefined;
  }
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\/\S+$/i.test(value);
}

function isValidJsonObject(value: string): boolean {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

interface SupplierFormProps {
  supplier?: OpsSupplier;
  onSave: (input: OpsSaveSupplierInput) => Promise<void>;
  onCancel: () => void;
}

function SupplierForm({ supplier, onSave, onCancel }: SupplierFormProps) {
  const t = useT();
  const [name, setName] = useState(supplier?.name ?? '');
  const [platform, setPlatform] = useState(supplier?.platform ?? '');
  const [contact, setContact] = useState(supplier?.contact ?? '');
  const [country, setCountry] = useState(supplier?.country ?? '');
  const [url, setUrl] = useState(supplier?.url ?? '');
  const [leadTimeDays, setLeadTimeDays] = useState(
    supplier?.leadTimeDays === undefined || supplier?.leadTimeDays === null
      ? ''
      : String(supplier.leadTimeDays),
  );
  const [minimumOrderQuantity, setMinimumOrderQuantity] = useState(
    supplier?.minimumOrderQuantity === undefined || supplier?.minimumOrderQuantity === null
      ? ''
      : String(supplier.minimumOrderQuantity),
  );
  const [verificationStatus, setVerificationStatus] = useState(supplier?.verificationStatus ?? '');
  const [verifiedAt, setVerifiedAt] = useState(supplier?.verifiedAt ?? '');
  const [metadataJson, setMetadataJson] = useState(supplier?.metadataJson ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | undefined>(undefined);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setFormError(undefined);
    const trimmedName = name.trim();
    if (trimmedName === '') {
      setFormError(t('opsSuppliers.form.nameRequired'));
      return;
    }
    const trimmedUrl = url.trim();
    if (trimmedUrl !== '' && !isHttpUrl(trimmedUrl)) {
      setFormError(t('opsSuppliers.form.urlInvalid'));
      return;
    }
    const leadTime = parseOptionalNonNegativeInteger(leadTimeDays);
    if (leadTime === null) {
      setFormError(t('opsSuppliers.form.leadTimeInvalid'));
      return;
    }
    const moq = parseOptionalNonNegativeInteger(minimumOrderQuantity);
    if (moq === null) {
      setFormError(t('opsSuppliers.form.moqInvalid'));
      return;
    }
    const trimmedMetadata = metadataJson.trim();
    if (trimmedMetadata !== '' && !isValidJsonObject(trimmedMetadata)) {
      setFormError(t('opsSuppliers.form.metadataJsonInvalid'));
      return;
    }
    const trimmedPlatform = platform.trim();
    const trimmedContact = contact.trim();
    const trimmedCountry = country.trim();
    const trimmedVerificationStatus = verificationStatus.trim();
    const trimmedVerifiedAt = verifiedAt.trim();
    const input: OpsSaveSupplierInput = {
      ...(supplier === undefined ? {} : { id: supplier.id }),
      name: trimmedName,
      ...(trimmedPlatform === '' ? {} : { platform: trimmedPlatform }),
      ...(trimmedContact === '' ? {} : { contact: trimmedContact }),
      ...(trimmedCountry === '' ? {} : { country: trimmedCountry }),
      ...(trimmedUrl === '' ? {} : { url: trimmedUrl }),
      ...(leadTime === undefined ? {} : { leadTimeDays: leadTime }),
      ...(moq === undefined ? {} : { minimumOrderQuantity: moq }),
      ...(trimmedVerificationStatus === ''
        ? {}
        : { verificationStatus: trimmedVerificationStatus }),
      ...(trimmedVerifiedAt === '' ? {} : { verifiedAt: trimmedVerifiedAt }),
      ...(trimmedMetadata === '' ? {} : { metadataJson: trimmedMetadata }),
    };
    setSubmitting(true);
    try {
      await onSave(input);
    } catch (caught) {
      setFormError(toErrorMessage(caught, t('opsSuppliers.form.saveErrorFallback')));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>
          {supplier === undefined
            ? t('opsSuppliers.form.createTitle')
            : t('opsSuppliers.form.editTitle', { name: supplier.name })}
        </CardTitle>
        <CardDescription>{t('opsSuppliers.form.description')}</CardDescription>
      </CardHeader>
      <form onSubmit={(event) => void handleSubmit(event)}>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ops-supplier-name">{t('opsSuppliers.form.name')}</Label>
              <Input
                id="ops-supplier-name"
                value={name}
                placeholder={t('opsSuppliers.form.namePlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ops-supplier-platform">{t('opsSuppliers.form.platform')}</Label>
              <Input
                id="ops-supplier-platform"
                value={platform}
                placeholder={t('opsSuppliers.form.platformPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setPlatform(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ops-supplier-contact">{t('opsSuppliers.form.contact')}</Label>
              <Input
                id="ops-supplier-contact"
                value={contact}
                placeholder={t('opsSuppliers.form.contactPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setContact(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ops-supplier-country">{t('opsSuppliers.form.country')}</Label>
              <Input
                id="ops-supplier-country"
                value={country}
                placeholder={t('opsSuppliers.form.countryPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setCountry(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ops-supplier-url">{t('opsSuppliers.form.url')}</Label>
              <Input
                id="ops-supplier-url"
                value={url}
                placeholder={t('opsSuppliers.form.urlPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setUrl(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ops-supplier-lead-time">{t('opsSuppliers.form.leadTime')}</Label>
              <Input
                id="ops-supplier-lead-time"
                inputMode="numeric"
                value={leadTimeDays}
                placeholder={t('opsSuppliers.form.leadTimePlaceholder')}
                onChange={(event) => setLeadTimeDays(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ops-supplier-moq">{t('opsSuppliers.form.moq')}</Label>
              <Input
                id="ops-supplier-moq"
                inputMode="numeric"
                value={minimumOrderQuantity}
                placeholder={t('opsSuppliers.form.moqPlaceholder')}
                onChange={(event) => setMinimumOrderQuantity(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ops-supplier-verification-status">
                {t('opsSuppliers.form.verificationStatus')}
              </Label>
              <Input
                id="ops-supplier-verification-status"
                value={verificationStatus}
                placeholder={t('opsSuppliers.form.verificationStatusPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setVerificationStatus(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ops-supplier-verified-at">{t('opsSuppliers.form.verifiedAt')}</Label>
              <Input
                id="ops-supplier-verified-at"
                value={verifiedAt}
                placeholder={t('opsSuppliers.form.verifiedAtPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setVerifiedAt(event.target.value)}
              />
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ops-supplier-metadata">{t('opsSuppliers.form.metadataJson')}</Label>
            <Textarea
              id="ops-supplier-metadata"
              value={metadataJson}
              placeholder={t('opsSuppliers.form.metadataJsonPlaceholder')}
              onChange={(event) => setMetadataJson(event.target.value)}
            />
          </div>
          {formError === undefined ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('opsSuppliers.form.errorTitle')}</AlertTitle>
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
        </CardContent>
        <CardFooter className="mt-4 justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={submitting}
            onClick={onCancel}
          >
            {t('opsSuppliers.form.cancel')}
          </Button>
          <Button type="submit" size="sm" disabled={submitting}>
            {submitting ? t('opsSuppliers.form.saving') : t('opsSuppliers.form.save')}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

export function SuppliersPage() {
  const t = useT();
  const [query, setQuery] = useState('');
  const [formMode, setFormMode] = useState<SupplierFormMode | undefined>(undefined);
  const [notice, setNotice] = useState<{ name: string } | undefined>(undefined);
  const listInput = { query: query.trim(), limit: 100, offset: 0 };
  const suppliersQuery = useBindingQuery(
    ['ops', 'suppliers', 'list', listInput],
    () => OpsSuppliersService.ListSuppliers(listInput),
    { staleTime: 30_000 },
  );
  const suppliers = suppliersQuery.data?.suppliers ?? [];
  const errorMessage = suppliersQuery.error
    ? toErrorMessage(suppliersQuery.error, t('opsSuppliers.loadErrorFallback'))
    : undefined;

  const handleSave = async (input: OpsSaveSupplierInput): Promise<void> => {
    const saved = await OpsSuppliersService.SaveSupplier(input);
    setFormMode(undefined);
    setNotice({ name: saved?.name || input.name });
    try {
      await suppliersQuery.refetch();
    } catch {
      // The save already succeeded; the list query reports its own errors.
    }
  };

  return (
    <PageShell>
      <PageHeader
        title={t('opsSuppliers.title')}
        description={t('opsSuppliers.description')}
        actions={
          <Button
            size="sm"
            onClick={() => {
              setNotice(undefined);
              setFormMode({ kind: 'create' });
            }}
          >
            {t('opsSuppliers.add')}
          </Button>
        }
      />
      {notice === undefined ? null : (
        <Alert>
          <CircleCheck />
          <AlertTitle>{t('opsSuppliers.notice.savedTitle')}</AlertTitle>
          <AlertDescription>
            {t('opsSuppliers.notice.saved', { name: notice.name })}
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-1.5 sm:max-w-sm">
        <Label htmlFor="ops-suppliers-search">{t('opsSuppliers.searchLabel')}</Label>
        <Input
          id="ops-suppliers-search"
          type="search"
          value={query}
          placeholder={t('opsSuppliers.searchPlaceholder')}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {formMode === undefined ? null : (
        <SupplierForm
          key={formMode.kind === 'edit' ? formMode.supplier.id : 'new-supplier'}
          {...(formMode.kind === 'edit' ? { supplier: formMode.supplier } : {})}
          onSave={handleSave}
          onCancel={() => setFormMode(undefined)}
        />
      )}
      {suppliersQuery.isLoading && suppliersQuery.data === undefined ? (
        <LoadingState label={t('opsSuppliers.loading')} rows={4} />
      ) : (
        <>
          {errorMessage === undefined ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('opsSuppliers.loadErrorTitle')}</AlertTitle>
              <AlertDescription>
                <p>{errorMessage}</p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  onClick={() => {
                    void suppliersQuery.refetch();
                  }}
                >
                  {t('opsSuppliers.retry')}
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {suppliers.length === 0 ? (
            errorMessage === undefined && !suppliersQuery.isLoading ? (
              <EmptyState
                title={t('opsSuppliers.empty')}
                description={t('opsSuppliers.emptyDescription')}
              />
            ) : null
          ) : (
            <Card>
              <CardContent className="px-0">
                <Table aria-label={t('opsSuppliers.table.caption')}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('opsSuppliers.table.name')}</TableHead>
                      <TableHead>{t('opsSuppliers.table.platform')}</TableHead>
                      <TableHead>{t('opsSuppliers.table.contact')}</TableHead>
                      <TableHead>{t('opsSuppliers.table.country')}</TableHead>
                      <TableHead>{t('opsSuppliers.table.url')}</TableHead>
                      <TableHead>{t('opsSuppliers.table.leadTime')}</TableHead>
                      <TableHead>{t('opsSuppliers.table.moq')}</TableHead>
                      <TableHead>{t('opsSuppliers.table.verificationStatus')}</TableHead>
                      <TableHead>{t('opsSuppliers.table.metadata')}</TableHead>
                      <TableHead>{t('opsSuppliers.table.actions')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {suppliers.map((supplier) => (
                      <TableRow key={supplier.id}>
                        <TableCell>{supplier.name}</TableCell>
                        <TableCell>{supplier.platform || t('opsSuppliers.notProvided')}</TableCell>
                        <TableCell>{supplier.contact || t('opsSuppliers.notProvided')}</TableCell>
                        <TableCell>{supplier.country || t('opsSuppliers.notProvided')}</TableCell>
                        <TableCell>{supplier.url || t('opsSuppliers.notProvided')}</TableCell>
                        <TableCell>
                          {supplier.leadTimeDays === undefined || supplier.leadTimeDays === null
                            ? t('opsSuppliers.notProvided')
                            : supplier.leadTimeDays}
                        </TableCell>
                        <TableCell>
                          {supplier.minimumOrderQuantity === undefined ||
                          supplier.minimumOrderQuantity === null
                            ? t('opsSuppliers.notProvided')
                            : supplier.minimumOrderQuantity}
                        </TableCell>
                        <TableCell>
                          {supplier.verificationStatus || t('opsSuppliers.notProvided')}
                        </TableCell>
                        <TableCell>
                          {supplier.metadataJson || t('opsSuppliers.notProvided')}
                        </TableCell>
                        <TableCell>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-label={t('opsSuppliers.table.editAria', {
                              name: supplier.name,
                            })}
                            onClick={() => {
                              setNotice(undefined);
                              setFormMode({ kind: 'edit', supplier });
                            }}
                          >
                            {t('opsSuppliers.table.edit')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </PageShell>
  );
}

import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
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
import { CircleAlert, Package } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { EmptyState } from '../../../components/empty-state';
import { LoadingState } from '../../../components/loading-state';
import { PageHeader } from '../../../components/page-header';
import { PageShell } from '../../../components/page-shell';
import { SelectField } from '../../../components/select-field';
import { redactFailureReason } from '../../../components/task-diagnostics';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { useT } from '../../../i18n';
import { OpsProductsService, OpsStoresService } from '../../../lib/bindings';
import { formatMinor, minorToInputValue as formatMinorToInput } from '../shared/format';

const CONNECTION_LIST_INPUT = { limit: 100 };
const PRODUCT_LIST_LIMIT = 100;

interface ProductCapabilities {
  productsWrite?: boolean;
}

interface ConnectionRecord {
  id: string;
  platform?: string;
  shopExternalId?: string;
  shopName?: string;
  capabilities?: ProductCapabilities;
}

interface ProductRecord {
  id: string;
  connectionId?: string;
  externalListingId?: string;
  title?: string;
  status?: string;
  priceMinor?: number;
  currency?: string;
  selectionProductId?: string | null;
}

function errorMessage(cause: unknown, fallback: string): string {
  const raw =
    cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : undefined;
  return redactFailureReason(raw) ?? fallback;
}

/** Format an integer minor-unit amount for display without floating point. */
export function formatMinorAmount(priceMinor: number, currency: string): string {
  return formatMinor(priceMinor, currency);
}

/** Convert a minor-unit integer to a two-decimal input value without floats. */
export function minorToInputValue(priceMinor: number): string {
  return formatMinorToInput(priceMinor);
}

/**
 * Parse a decimal price string into integer minor units using string
 * arithmetic so values like 19.99 never pass through floating point.
 */
export function parsePriceToMinor(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d{0,2})?$/.test(trimmed)) {
    return null;
  }
  const [whole = '', fraction = ''] = trimmed.split('.');
  if (whole === '') {
    return null;
  }
  const paddedFraction = `${fraction}00`.slice(0, 2);
  const minor = Number(whole) * 100 + Number(paddedFraction);
  if (!Number.isSafeInteger(minor) || minor < 0) {
    return null;
  }
  return minor;
}

function connectionLabel(connection: ConnectionRecord, fallback: string): string {
  const shopName = connection.shopName?.trim();
  if (shopName !== undefined && shopName !== '') {
    return shopName;
  }
  const externalId = connection.shopExternalId?.trim();
  if (externalId !== undefined && externalId !== '') {
    return externalId;
  }
  return connection.id === '' ? fallback : connection.id;
}

/**
 * Products page for the ops workspace. Reads synchronized platform products
 * and only allows editing when the product's connection declares the
 * productsWrite capability.
 */
export function ProductsPage() {
  const t = useT();
  const [connectionId, setConnectionId] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');

  const connectionsQuery = useBindingQuery(
    ['ops', 'products', 'connections', CONNECTION_LIST_INPUT],
    () => OpsStoresService.ListConnections(CONNECTION_LIST_INPUT),
  );

  const listInput = {
    ...(connectionId === '' ? {} : { connectionId }),
    ...(appliedQuery === '' ? {} : { query: appliedQuery }),
    limit: PRODUCT_LIST_LIMIT,
    offset: 0,
  };

  const productsQuery = useBindingQuery(['ops', 'products', 'list', listInput], () =>
    OpsProductsService.ListProducts(listInput),
  );

  const [editingProduct, setEditingProduct] = useState<ProductRecord | undefined>(undefined);
  const [editTitle, setEditTitle] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editError, setEditError] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  const connections = (connectionsQuery.data?.connections ?? []) as ConnectionRecord[];
  const connectionsById = new Map(connections.map((connection) => [connection.id, connection]));
  const products = (productsQuery.data?.products ?? []) as ProductRecord[];

  const canEditProduct = (product: ProductRecord): boolean => {
    const connection =
      product.connectionId === undefined ? undefined : connectionsById.get(product.connectionId);
    return connection?.capabilities?.productsWrite === true;
  };

  const queryError =
    productsQuery.error === null || productsQuery.error === undefined
      ? undefined
      : errorMessage(productsQuery.error, t('opsProducts.errorFallback'));

  const connectionsError =
    connectionsQuery.error === null || connectionsQuery.error === undefined
      ? undefined
      : errorMessage(connectionsQuery.error, t('opsProducts.connectionsErrorFallback'));

  const startEdit = (product: ProductRecord): void => {
    if (!canEditProduct(product)) {
      return;
    }
    setEditingProduct(product);
    setEditTitle(product.title ?? '');
    setEditPrice(minorToInputValue(product.priceMinor ?? 0));
    setEditError(undefined);
    setNotice(undefined);
  };

  const closeEdit = (): void => {
    if (saving) {
      return;
    }
    setEditingProduct(undefined);
    setEditError(undefined);
  };

  const handleSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setAppliedQuery(searchDraft.trim());
  };

  const handleUpdate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (editingProduct === undefined) {
      return;
    }
    setEditError(undefined);
    if (!canEditProduct(editingProduct)) {
      setEditError(t('opsProducts.editUnsupported'));
      return;
    }
    const title = editTitle.trim();
    if (title === '') {
      setEditError(t('opsProducts.edit.titleRequired'));
      return;
    }
    const priceMinor = parsePriceToMinor(editPrice);
    if (priceMinor === null) {
      setEditError(t('opsProducts.edit.priceInvalid'));
      return;
    }
    setSaving(true);
    try {
      await OpsProductsService.UpdateProduct({
        id: editingProduct.id,
        title,
        priceMinor,
      });
      setEditingProduct(undefined);
      setEditError(undefined);
      setNotice(t('opsProducts.updateSuccess'));
      await productsQuery.refetch();
    } catch (cause) {
      setEditError(errorMessage(cause, t('opsProducts.errorFallback')));
    } finally {
      setSaving(false);
    }
  };

  const editingCanWrite = editingProduct === undefined ? false : canEditProduct(editingProduct);

  const emptyValue = t('opsProducts.table.emptyValue');

  return (
    <PageShell>
      <PageHeader
        title={t('opsProducts.title')}
        description={t('opsProducts.description')}
        actions={
          <Button
            variant="outline"
            size="sm"
            disabled={productsQuery.isFetching}
            onClick={() => void productsQuery.refetch()}
          >
            {t('opsProducts.refresh')}
          </Button>
        }
      />

      <Card size="sm">
        <CardContent className="pt-4">
          <form
            className="grid gap-4 sm:grid-cols-[1fr_2fr_auto] sm:items-end"
            onSubmit={handleSearch}
          >
            <SelectField
              id="products-filter-connection"
              label={t('opsProducts.filter.connection')}
              value={connectionId}
              options={[
                { value: '', label: t('opsProducts.filter.allConnections') },
                ...connections.map((connection) => ({
                  value: connection.id,
                  label: connectionLabel(connection, connection.id),
                })),
              ]}
              onValueChange={setConnectionId}
            />
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="products-search">{t('opsProducts.filter.search')}</Label>
              <Input
                id="products-search"
                value={searchDraft}
                placeholder={t('opsProducts.filter.searchPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setSearchDraft(event.target.value)}
              />
            </div>
            <Button type="submit" variant="outline" size="sm">
              {t('opsProducts.filter.submit')}
            </Button>
          </form>
        </CardContent>
      </Card>

      {notice !== undefined ? (
        <Alert>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      ) : null}

      {editingProduct !== undefined ? (
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('opsProducts.edit.title')}</CardTitle>
            <CardDescription>
              {editingCanWrite
                ? t('opsProducts.edit.description')
                : t('opsProducts.editUnsupported')}
            </CardDescription>
          </CardHeader>
          <form onSubmit={(event) => void handleUpdate(event)}>
            <CardContent className="flex flex-col gap-4">
              {editError !== undefined ? (
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertTitle>{t('opsProducts.edit.error')}</AlertTitle>
                  <AlertDescription>{editError}</AlertDescription>
                </Alert>
              ) : null}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="product-edit-title">{t('opsProducts.edit.titleLabel')}</Label>
                  <Input
                    id="product-edit-title"
                    value={editTitle}
                    disabled={saving || !editingCanWrite}
                    autoComplete="off"
                    onChange={(event) => setEditTitle(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="product-edit-price">{t('opsProducts.edit.priceLabel')}</Label>
                  <Input
                    id="product-edit-price"
                    value={editPrice}
                    inputMode="decimal"
                    disabled={saving || !editingCanWrite}
                    aria-describedby="product-edit-price-hint"
                    autoComplete="off"
                    onChange={(event) => setEditPrice(event.target.value)}
                  />
                  <p id="product-edit-price-hint" className="text-xs text-muted-foreground">
                    {t('opsProducts.edit.priceHint')}
                  </p>
                </div>
              </div>
            </CardContent>
            <CardFooter className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" disabled={saving || !editingCanWrite}>
                {saving ? t('opsProducts.edit.saving') : t('opsProducts.edit.save')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving}
                onClick={closeEdit}
              >
                {t('opsProducts.edit.cancel')}
              </Button>
            </CardFooter>
          </form>
        </Card>
      ) : null}

      {connectionsError !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('opsProducts.connectionsError')}</AlertTitle>
          <AlertDescription>
            <p>{connectionsError}</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => void connectionsQuery.refetch()}
            >
              {t('opsProducts.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {queryError !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('opsProducts.error')}</AlertTitle>
          <AlertDescription>
            <p>{queryError}</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => void productsQuery.refetch()}
            >
              {t('opsProducts.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {productsQuery.isLoading ? <LoadingState label={t('opsProducts.loading')} /> : null}

      {!productsQuery.isLoading && products.length === 0 && queryError === undefined ? (
        <EmptyState
          icon={Package}
          title={t('opsProducts.empty')}
          description={t('opsProducts.emptyDescription')}
        />
      ) : null}

      {!productsQuery.isLoading && products.length > 0 ? (
        <div className="rounded-lg border border-border">
          <Table aria-label={t('opsProducts.table.aria')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('opsProducts.table.title')}</TableHead>
                <TableHead>{t('opsProducts.table.status')}</TableHead>
                <TableHead>{t('opsProducts.table.price')}</TableHead>
                <TableHead>{t('opsProducts.table.externalListingId')}</TableHead>
                <TableHead>{t('opsProducts.table.selectionProductId')}</TableHead>
                <TableHead>{t('opsProducts.table.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {products.map((product) => {
                const title = (product.title ?? '').trim();
                const displayTitle = title === '' ? emptyValue : title;
                const status = (product.status ?? '').trim();
                const listingId = (product.externalListingId ?? '').trim();
                const selectionProductId = product.selectionProductId?.trim() ?? '';
                const editable = canEditProduct(product);
                const price =
                  typeof product.priceMinor === 'number'
                    ? formatMinorAmount(product.priceMinor, product.currency ?? '')
                    : undefined;
                return (
                  <TableRow key={product.id}>
                    <TableCell className="max-w-xs truncate whitespace-normal">
                      {displayTitle}
                    </TableCell>
                    <TableCell>
                      {status === '' ? emptyValue : <Badge variant="outline">{status}</Badge>}
                    </TableCell>
                    <TableCell>{price ?? emptyValue}</TableCell>
                    <TableCell>{listingId === '' ? emptyValue : listingId}</TableCell>
                    <TableCell>
                      {selectionProductId === ''
                        ? t('opsProducts.table.unlinked')
                        : selectionProductId}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <Button
                          variant="outline"
                          size="xs"
                          aria-label={t('opsProducts.action.editNamed', {
                            name: title === '' ? listingId || product.id : title,
                          })}
                          disabled={!editable || saving}
                          onClick={() => startEdit(product)}
                        >
                          {t('opsProducts.action.edit')}
                        </Button>
                        {!editable ? (
                          <span className="max-w-xs text-xs text-muted-foreground">
                            {t('opsProducts.editUnsupported')}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </PageShell>
  );
}

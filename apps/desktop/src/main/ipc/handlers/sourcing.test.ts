import type { Supplier, SupplierQuote } from '@openscout/contracts';
import { describe, expect, it, vi } from 'vitest';

import { createSourcingIpcHandlers, type SourcingRecordSource } from './sourcing';

const SUPPLIERS: Supplier[] = [
  { id: 's1', name: 'Printful', platform: 'etsy', verificationStatus: 'verified', metadata: {} },
  {
    id: 's2',
    name: 'Printify',
    platform: 'printify',
    verificationStatus: 'verified',
    metadata: {},
  },
  {
    id: 's3',
    name: 'Printer Hub',
    platform: 'etsy',
    verificationStatus: 'unverified',
    metadata: {},
  },
];

const QUOTES: SupplierQuote[] = [
  {
    id: 'q1',
    supplierId: 's1',
    productId: 'p1',
    unitPrice: 4.5,
    currency: 'USD',
    minimumOrderQuantity: 1,
  },
  {
    id: 'q2',
    supplierId: 's1',
    productId: 'p2',
    unitPrice: 6,
    currency: 'USD',
    minimumOrderQuantity: 10,
  },
  {
    id: 'q3',
    supplierId: 's2',
    productId: 'p2',
    unitPrice: 5.5,
    currency: 'USD',
    minimumOrderQuantity: 5,
  },
];

function stubSource(): SourcingRecordSource {
  return {
    listSuppliers: vi.fn(() => SUPPLIERS),
    listQuotes: vi.fn((supplierId: string) => QUOTES.filter((q) => q.supplierId === supplierId)),
    listQuotesByProduct: vi.fn((productId: string) =>
      QUOTES.filter((q) => q.productId === productId),
    ),
    listAllQuotes: vi.fn(() => QUOTES),
    findSupplier: vi.fn((id: string) => SUPPLIERS.find((supplier) => supplier.id === id)),
    upsertSupplier: vi.fn((supplier: Supplier) => supplier),
    deleteSupplier: vi.fn(() => true),
    upsertQuote: vi.fn((quote: SupplierQuote) => quote),
    deleteQuote: vi.fn(() => true),
  };
}

describe('sourcing.listSuppliers', () => {
  it('returns every persisted supplier with default pagination', async () => {
    const source = stubSource();
    const handlers = createSourcingIpcHandlers({ profits: source });

    await expect(handlers['sourcing.listSuppliers']({})).resolves.toEqual(SUPPLIERS);
    expect(source.listSuppliers).toHaveBeenCalledTimes(1);
  });

  it('filters by name (case-insensitive) and platform and pages the result', async () => {
    const source = stubSource();
    const handlers = createSourcingIpcHandlers({ profits: source });

    await expect(handlers['sourcing.listSuppliers']({ query: 'PRINTFUL' })).resolves.toEqual([
      SUPPLIERS[0],
    ]);
    await expect(handlers['sourcing.listSuppliers']({ platform: 'ETSY' })).resolves.toEqual([
      SUPPLIERS[0],
      SUPPLIERS[2],
    ]);
    await expect(
      handlers['sourcing.listSuppliers']({ query: 'print', platform: 'etsy' }),
    ).resolves.toEqual([SUPPLIERS[0], SUPPLIERS[2]]);
    await expect(handlers['sourcing.listSuppliers']({ limit: 1, offset: 1 })).resolves.toEqual([
      SUPPLIERS[1],
    ]);
  });

  it('returns an empty list for unmatched filters instead of fabricating suppliers', async () => {
    const handlers = createSourcingIpcHandlers({ profits: stubSource() });
    await expect(handlers['sourcing.listSuppliers']({ query: 'acme' })).resolves.toEqual([]);
  });
});

describe('sourcing.getQuotes', () => {
  it('loads quotes by supplier', async () => {
    const source = stubSource();
    const handlers = createSourcingIpcHandlers({ profits: source });

    await expect(handlers['sourcing.getQuotes']({ supplierId: 's1' })).resolves.toEqual([
      QUOTES[0],
      QUOTES[1],
    ]);
    expect(source.listQuotes).toHaveBeenCalledWith('s1');
    expect(source.listQuotesByProduct).not.toHaveBeenCalled();
    expect(source.listAllQuotes).not.toHaveBeenCalled();
  });

  it('loads quotes by product', async () => {
    const source = stubSource();
    const handlers = createSourcingIpcHandlers({ profits: source });

    await expect(handlers['sourcing.getQuotes']({ productId: 'p2' })).resolves.toEqual([
      QUOTES[1],
      QUOTES[2],
    ]);
    expect(source.listQuotesByProduct).toHaveBeenCalledWith('p2');
    expect(source.listQuotes).not.toHaveBeenCalled();
  });

  it('narrows supplier quotes by product when both ids are supplied', async () => {
    const source = stubSource();
    const handlers = createSourcingIpcHandlers({ profits: source });

    await expect(
      handlers['sourcing.getQuotes']({ supplierId: 's1', productId: 'p2' }),
    ).resolves.toEqual([QUOTES[1]]);
    expect(source.listQuotes).toHaveBeenCalledWith('s1');
  });

  it('returns all persisted quotes when no filter is supplied', async () => {
    const source = stubSource();
    const handlers = createSourcingIpcHandlers({ profits: source });

    await expect(handlers['sourcing.getQuotes']({})).resolves.toEqual(QUOTES);
    expect(source.listAllQuotes).toHaveBeenCalledTimes(1);
  });

  it('returns an empty list when nothing is persisted', async () => {
    const source: SourcingRecordSource = {
      listSuppliers: vi.fn(() => []),
      listQuotes: vi.fn(() => []),
      listQuotesByProduct: vi.fn(() => []),
      listAllQuotes: vi.fn(() => []),
      findSupplier: vi.fn(() => undefined),
      upsertSupplier: vi.fn((supplier) => supplier),
      deleteSupplier: vi.fn(() => false),
      upsertQuote: vi.fn((quote) => quote),
      deleteQuote: vi.fn(() => false),
    };
    const handlers = createSourcingIpcHandlers({ profits: source });

    await expect(handlers['sourcing.getQuotes']({ supplierId: 's1' })).resolves.toEqual([]);
  });
});

describe('sourcing.saveSupplier', () => {
  it('generates an id and defaults the metadata when omitted', async () => {
    const source = stubSource();
    const handlers = createSourcingIpcHandlers({ profits: source, createId: () => 'supplier-new' });

    await expect(
      handlers['sourcing.saveSupplier']({
        name: '  Shenzhen Prints  ',
        verificationStatus: 'unverified',
      }),
    ).resolves.toEqual({
      id: 'supplier-new',
      name: 'Shenzhen Prints',
      verificationStatus: 'unverified',
      metadata: {},
    });
    expect(source.upsertSupplier).toHaveBeenCalledWith({
      id: 'supplier-new',
      name: 'Shenzhen Prints',
      verificationStatus: 'unverified',
      metadata: {},
    });
  });

  it('keeps an existing id and copies every persisted field', async () => {
    const source = stubSource();
    const handlers = createSourcingIpcHandlers({ profits: source, createId: () => 'ignored' });

    const saved = await handlers['sourcing.saveSupplier']({
      id: 's1',
      name: 'Printful',
      platform: 'etsy',
      country: 'US',
      minimumOrderQuantity: 10,
      leadTimeDays: 3,
      verificationStatus: 'verified',
      metadata: { tier: 'gold' },
    });

    expect(saved).toMatchObject({
      id: 's1',
      name: 'Printful',
      platform: 'etsy',
      country: 'US',
      minimumOrderQuantity: 10,
      leadTimeDays: 3,
      verificationStatus: 'verified',
      metadata: { tier: 'gold' },
    });
    expect(source.upsertSupplier).toHaveBeenCalledWith(
      expect.objectContaining({ id: 's1', name: 'Printful' }),
    );
  });

  it('defaults an omitted verification status to unverified', async () => {
    const source = stubSource();
    const handlers = createSourcingIpcHandlers({ profits: source, createId: () => 'supplier-new' });

    const saved = await handlers['sourcing.saveSupplier']({
      name: 'No status',
    } as never);

    expect(saved.verificationStatus).toBe('unverified');
  });
});

describe('sourcing.deleteSupplier', () => {
  it('delegates the cascading delete and reports idempotent misses', async () => {
    const source = stubSource();
    const handlers = createSourcingIpcHandlers({ profits: source });

    await expect(handlers['sourcing.deleteSupplier']({ id: 's1' })).resolves.toEqual({
      deleted: true,
    });
    expect(source.deleteSupplier).toHaveBeenCalledWith('s1');

    source.deleteSupplier = vi.fn(() => false);
    await expect(handlers['sourcing.deleteSupplier']({ id: 's1' })).resolves.toEqual({
      deleted: false,
    });
  });
});

describe('sourcing.saveQuote', () => {
  it('requires the supplier to exist', async () => {
    const source = stubSource();
    const handlers = createSourcingIpcHandlers({ profits: source, createId: () => 'quote-new' });

    await expect(
      handlers['sourcing.saveQuote']({
        supplierId: 'missing',
        unitPrice: 3.5,
        currency: 'USD',
        minimumOrderQuantity: 100,
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'supplier_not_found', supplierId: 'missing' },
    });
    expect(source.upsertQuote).not.toHaveBeenCalled();
  });

  it('generates an id and persists the quote', async () => {
    const source = stubSource();
    const handlers = createSourcingIpcHandlers({ profits: source, createId: () => 'quote-new' });

    await expect(
      handlers['sourcing.saveQuote']({
        supplierId: 's1',
        productId: 'p1',
        unitPrice: 3.5,
        currency: 'USD',
        minimumOrderQuantity: 100,
      }),
    ).resolves.toEqual({
      id: 'quote-new',
      supplierId: 's1',
      productId: 'p1',
      unitPrice: 3.5,
      currency: 'USD',
      minimumOrderQuantity: 100,
    });
    expect(source.findSupplier).toHaveBeenCalledWith('s1');
    expect(source.upsertQuote).toHaveBeenCalledWith({
      id: 'quote-new',
      supplierId: 's1',
      productId: 'p1',
      unitPrice: 3.5,
      currency: 'USD',
      minimumOrderQuantity: 100,
    });
  });
});

describe('sourcing.deleteQuote', () => {
  it('delegates the delete and reports idempotent misses', async () => {
    const source = stubSource();
    const handlers = createSourcingIpcHandlers({ profits: source });

    await expect(handlers['sourcing.deleteQuote']({ id: 'q1' })).resolves.toEqual({
      deleted: true,
    });
    expect(source.deleteQuote).toHaveBeenCalledWith('q1');

    source.deleteQuote = vi.fn(() => false);
    await expect(handlers['sourcing.deleteQuote']({ id: 'q1' })).resolves.toEqual({
      deleted: false,
    });
  });
});

import { describe, expect, it, vi } from 'vitest';
import type * as ApiTypes from '@openscout/api-schema';
import { serializeIpcError } from '@openscout/contracts';

import { createBindingApi, type BindingApiDeps } from '../../src/lib/binding-api';
import { IpcClientError } from '../../src/lib/ipc';

function createProductsMocks() {
  return {
    ListProducts: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    GetProduct: vi.fn().mockResolvedValue({
      product: { id: 'p1', canonicalName: 'Name', description: null },
      listings: [],
      keywords: [],
      competitors: [],
      opportunities: [],
      pendingMatches: [],
      summary: { id: 'p1', canonicalName: 'Name' },
      evidenceIds: [],
      warnings: [],
    }),
    UpdateProduct: vi.fn().mockResolvedValue({ id: 'p1', description: null }),
    MergeProducts: vi.fn().mockResolvedValue({ id: 'p1' }),
    SplitProduct: vi.fn().mockResolvedValue({ id: 'p2' }),
    ArchiveProduct: vi.fn().mockResolvedValue({ id: 'p1' }),
    DeleteProduct: vi.fn().mockResolvedValue({ deleted: true }),
    ListProductMatches: vi.fn().mockResolvedValue({ groups: [], total: 0 }),
    ResolveProductMatch: vi.fn().mockResolvedValue({ merged: true }),
    UpdateProductKeywords: vi.fn().mockResolvedValue([]),
    UpdateProductCompetitors: vi.fn().mockResolvedValue([]),
    UpdateProductOpportunities: vi.fn().mockResolvedValue([]),
    GetProductEvidence: vi.fn().mockResolvedValue([]),
    ListProductKeywordFacets: vi.fn().mockResolvedValue([]),
  };
}

describe('createBindingApi migrated services', () => {
  it('maps extension operations and opens the store URL when requested', async () => {
    const openWindow = vi.fn();
    const mocks = {
      GetStatus: vi.fn().mockResolvedValue({
        installed: true,
        connected: false,
        pendingRequest: null,
        updateRecommended: false,
      }),
      OpenStorePage: vi.fn().mockResolvedValue({ ok: true }),
      RespondPairing: vi.fn().mockResolvedValue({ ok: true }),
      RevokePairing: vi.fn().mockResolvedValue({ revoked: true }),
    };
    const api = createBindingApi({ extension: mocks, openWindow });

    const status = await api.extension.getStatus();
    expect(status).toEqual({
      installed: true,
      connected: false,
      updateRecommended: false,
    });
    expect(Object.prototype.hasOwnProperty.call(status, 'pendingRequest')).toBe(false);

    await expect(api.extension.openStorePage()).resolves.toEqual({ ok: true });
    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(openWindow.mock.calls[0]?.[0]).toContain('chromewebstore');

    await expect(
      api.extension.respondPairing({ requestId: 'req-1', approve: true }),
    ).resolves.toEqual({ ok: true });
    expect(mocks.RespondPairing).toHaveBeenCalledWith({ requestId: 'req-1', approve: true });

    await expect(api.extension.revokePairing()).resolves.toEqual({ revoked: true });
    expect(mocks.RevokePairing).toHaveBeenCalledWith();
  });

  it('maps database operations', async () => {
    const mocks = {
      GetInfo: vi.fn().mockResolvedValue({
        path: '/tmp/openscout.db',
        sizeBytes: 10,
        schemaVersion: '1',
        walMode: true,
      }),
      Backup: vi.fn().mockResolvedValue({
        filePath: '/tmp/backup.db',
        sizeBytes: 10,
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    };
    const api = createBindingApi({ database: mocks });

    await expect(api.database.getInfo()).resolves.toEqual({
      path: '/tmp/openscout.db',
      sizeBytes: 10,
      schemaVersion: '1',
      walMode: true,
    });
    await expect(api.database.backup({ destinationPath: '/tmp/x.db' })).resolves.toEqual({
      filePath: '/tmp/backup.db',
      sizeBytes: 10,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(mocks.GetInfo).toHaveBeenCalledWith();
    expect(mocks.Backup).toHaveBeenCalledWith({ destinationPath: '/tmp/x.db' });
  });

  it('maps platforms operations and supports generated aliases', async () => {
    const platform = { id: 'amazon', name: 'Amazon', displayName: 'Amazon', enabled: true };
    const mocks = {
      ListPlatforms: vi.fn().mockResolvedValue([platform]),
      SetPlatformEnabled: vi.fn().mockResolvedValue({ ...platform, enabled: false }),
      UpdatePlatform: vi.fn().mockResolvedValue({ ...platform, displayName: 'AMZ' }),
    };
    const api = createBindingApi({ platforms: mocks });

    await expect(api.platforms.list()).resolves.toEqual([platform]);
    await expect(api.platforms.setEnabled({ id: 'amazon', enabled: false })).resolves.toEqual({
      ...platform,
      enabled: false,
    });
    await expect(api.platforms.update({ id: 'amazon', displayName: 'AMZ' })).resolves.toEqual({
      ...platform,
      displayName: 'AMZ',
    });
    expect(mocks.ListPlatforms).toHaveBeenCalledWith();
    expect(mocks.SetPlatformEnabled).toHaveBeenCalledWith({ id: 'amazon', enabled: false });
    expect(mocks.UpdatePlatform).toHaveBeenCalledWith({ id: 'amazon', displayName: 'AMZ' });

    const aliasList = vi.fn().mockResolvedValue([platform]);
    const aliased = createBindingApi({ platforms: { List: aliasList } });
    await expect(aliased.platforms.list()).resolves.toEqual([platform]);
    expect(aliasList).toHaveBeenCalledWith();
  });

  it('maps every migrated product operation to ProductsService', async () => {
    const products = createProductsMocks();
    const api = createBindingApi({ products });

    await api.products.list({ query: 'shoe' });
    await api.products.get({ id: 'p1' });
    await api.products.update({ id: 'p1', notes: 'note' });
    await api.products.merge({ targetId: 'p1', sourceIds: ['p2'] });
    await api.products.split({ productId: 'p1', listingId: 'l1' });
    await api.products.archive({ id: 'p1' });
    await api.products.delete({ id: 'p1' });
    await api.products.listMatches({ limit: 10, offset: 0 });
    await api.products.resolveMatch({ matchId: 'm1', action: 'reject' });
    await api.products.updateKeywords({ productId: 'p1', add: [{ keywordId: 'k1' }] });
    await api.products.updateCompetitors({ productId: 'p1', add: ['l1'] });
    await api.products.updateOpportunities({ productId: 'p1', add: ['o1'] });
    await api.products.getEvidence({ productId: 'p1', limit: 5 });
    await api.products.listKeywordFacets();

    expect(products.ListProducts).toHaveBeenCalledWith({ query: 'shoe' });
    expect(products.GetProduct).toHaveBeenCalledWith({ id: 'p1' });
    expect(products.UpdateProduct).toHaveBeenCalledWith({ id: 'p1', notes: 'note' });
    expect(products.MergeProducts).toHaveBeenCalledWith({ targetId: 'p1', sourceIds: ['p2'] });
    expect(products.SplitProduct).toHaveBeenCalledWith({ productId: 'p1', listingId: 'l1' });
    expect(products.ArchiveProduct).toHaveBeenCalledWith({ id: 'p1' });
    expect(products.DeleteProduct).toHaveBeenCalledWith({ id: 'p1' });
    expect(products.ListProductMatches).toHaveBeenCalledWith({ limit: 10, offset: 0 });
    expect(products.ResolveProductMatch).toHaveBeenCalledWith({
      matchId: 'm1',
      action: 'reject',
    });
    expect(products.UpdateProductKeywords).toHaveBeenCalledWith({
      productId: 'p1',
      add: [{ keywordId: 'k1' }],
    });
    expect(products.UpdateProductCompetitors).toHaveBeenCalledWith({
      productId: 'p1',
      add: ['l1'],
    });
    expect(products.UpdateProductOpportunities).toHaveBeenCalledWith({
      productId: 'p1',
      add: ['o1'],
    });
    expect(products.GetProductEvidence).toHaveBeenCalledWith({ productId: 'p1', limit: 5 });
    expect(products.ListProductKeywordFacets).toHaveBeenCalledWith();
  });

  it('normalizes nested generated output models to plain objects and drops nulls', async () => {
    const products = createProductsMocks();
    const api = createBindingApi({ products });

    const detail = await api.products.get({ id: 'p1' });

    expect(detail.product).toEqual({ id: 'p1', canonicalName: 'Name' });
    expect(Object.prototype.hasOwnProperty.call(detail.product, 'description')).toBe(false);
    expect(Object.getPrototypeOf(detail.product)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(detail)).toBe(Object.prototype);
  });

  it('maps profit operations including the generated CalculateProfit alias', async () => {
    const calculation = {
      revenue: 10,
      totalVariableCost: 4,
      grossProfit: 6,
      netProfit: 5,
      grossMargin: 0.6,
      netMargin: 0.5,
      breakEvenPrice: 1,
    };
    const mocks = {
      CalculateUnitEconomics: vi.fn().mockResolvedValue(calculation),
      CalculatePayback: vi.fn().mockResolvedValue({ method: 'unit_economics_payback_v1' }),
      SimulatePricing: vi.fn().mockResolvedValue([]),
      SaveScenario: vi.fn().mockResolvedValue({ id: 's1' }),
      ListScenarios: vi.fn().mockResolvedValue([]),
      DeleteScenario: vi.fn().mockResolvedValue({ deleted: true }),
    };
    const api = createBindingApi({ profit: mocks });
    const calculationInput = {
      sellingPrice: 10,
      quantity: 1,
      costs: {
        purchaseCost: 1,
        productionCost: 1,
        packagingCost: 1,
        inboundShipping: 1,
        outboundShipping: 1,
        platformFees: 1,
        paymentFees: 1,
        advertisingCost: 1,
        refundAllowance: 1,
        taxCost: 1,
        otherCosts: 1,
        currency: 'USD',
      },
      feeRule: { platform: 'amazon', market: 'US', effectiveFrom: '2026-01-01' },
    } as unknown as ApiTypes.ProfitCalculateInput;

    await api.profit.calculate(calculationInput);
    await api.profit.calculatePayback({
      netProfitPerUnit: 1,
      purchaseCostPerUnit: 1,
      fixedCosts: 1,
      minimumOrderQuantity: 1,
      currency: 'USD',
    });
    await api.profit.simulate({
      base: calculationInput,
    });
    await api.profit.saveScenario({ name: 'base', input: calculationInput });
    await api.profit.listScenarios({});
    await api.profit.deleteScenario({ id: 's1' });

    expect(mocks.CalculateUnitEconomics).toHaveBeenCalledWith(calculationInput);
    expect(mocks.CalculatePayback).toHaveBeenCalledTimes(1);
    expect(mocks.SimulatePricing).toHaveBeenCalledWith({ base: calculationInput });
    expect(mocks.SaveScenario).toHaveBeenCalledWith({ name: 'base', input: calculationInput });
    expect(mocks.ListScenarios).toHaveBeenCalledWith({});
    expect(mocks.DeleteScenario).toHaveBeenCalledWith({ id: 's1' });

    const alias = vi.fn().mockResolvedValue(calculation);
    const aliased = createBindingApi({ profit: { CalculateProfit: alias } });
    await aliased.profit.calculate(calculationInput);
    expect(alias).toHaveBeenCalledWith(calculationInput);
  });

  it('maps every report operation to ReportsService', async () => {
    const report = {
      id: 'r1',
      taskId: 't1',
      opportunityIds: [],
      productIds: [],
      format: 'markdown',
      filePath: '/tmp/r1.md',
      generatedAt: '2026-01-01T00:00:00.000Z',
      evidenceIds: [],
    };
    const mocks = {
      ListReports: vi.fn().mockResolvedValue([report]),
      ExportReport: vi.fn().mockResolvedValue({ ...report, id: 'r2' }),
      GenerateForProduct: vi.fn().mockResolvedValue({ ...report, id: 'r3' }),
      DeleteReport: vi.fn().mockResolvedValue({ deleted: true }),
      OpenReport: vi.fn().mockResolvedValue({ opened: true }),
    };
    const api = createBindingApi({ reports: mocks });

    await expect(api.reports.list({ productId: 'p1' })).resolves.toEqual([report]);
    await api.reports.export({ reportId: 'r1', format: 'markdown' });
    await api.reports.generateForProduct({
      productId: 'p1',
      marketId: 'us',
      format: 'markdown',
    });
    await expect(api.reports.delete({ reportId: 'r1' })).resolves.toEqual({ deleted: true });
    await expect(api.reports.open({ reportId: 'r1' })).resolves.toEqual({ opened: true });

    expect(mocks.ListReports).toHaveBeenCalledWith({ productId: 'p1' });
    expect(mocks.ExportReport).toHaveBeenCalledWith({ reportId: 'r1', format: 'markdown' });
    expect(mocks.GenerateForProduct).toHaveBeenCalledWith({
      productId: 'p1',
      marketId: 'us',
      format: 'markdown',
    });
    expect(mocks.DeleteReport).toHaveBeenCalledWith({ reportId: 'r1' });
    expect(mocks.OpenReport).toHaveBeenCalledWith({ reportId: 'r1' });
  });

  it('wraps migrated binding errors as IpcClientError with Go structured fields', async () => {
    const encoded = serializeIpcError({
      code: 'NOT_FOUND',
      message: 'report missing',
      retryable: false,
      context: { reportId: 'r1' },
    });
    const deps: BindingApiDeps = {
      reports: {
        ListReports: vi.fn().mockRejectedValue(new Error(encoded)),
      },
    };
    const api = createBindingApi(deps);

    const error = await api.reports.list({}).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IpcClientError);
    expect(error).toMatchObject({
      code: 'NOT_FOUND',
      message: 'report missing',
      retryable: false,
      context: { reportId: 'r1' },
    });
  });
});

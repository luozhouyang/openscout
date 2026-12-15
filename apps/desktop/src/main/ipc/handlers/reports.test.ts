import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Evidence, Opportunity, ResearchReport } from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildPersistedReportDocument,
  createReportsIpcHandlers,
  type ReportsIpcDependencies,
} from './reports.ts';

let directory: string;

const report: ResearchReport = {
  id: 'report-1',
  taskId: 'task-1',
  opportunityIds: ['opp-1'],
  productIds: ['product-1'],
  format: 'markdown',
  filePath: '/old/report.md',
  generatedAt: '2026-12-01T00:00:00.000Z',
  evidenceIds: ['ev-1', 'ev-9'],
};

const opportunity: Opportunity = {
  id: 'opp-1',
  name: 'Travel organizer',
  description: 'Compression packing cube',
  targetMarkets: ['US'],
  platforms: ['amazon'],
  status: 'shortlisted',
  score: 82,
  confidence: 0.8,
  createdAt: '2026-12-01T00:00:00.000Z',
};

const evidence: Evidence = {
  id: 'ev-1',
  sourceType: 'marketplace',
  sourceUrl: 'https://example.com/listing',
  observedAt: '2026-12-01T00:00:00.000Z',
  collectedAt: '2026-12-01T00:00:00.000Z',
  fieldPath: 'price',
  normalizedValue: '29.99 USD',
  confidence: 0.9,
  metadata: {},
};

const history: ResearchReport[] = [
  report,
  {
    ...report,
    id: 'report-2',
    taskId: 'task-2',
    opportunityIds: ['opp-2'],
    format: 'pdf',
    filePath: '/old/report-2.pdf',
    generatedAt: '2026-12-02T00:00:00.000Z',
  },
  {
    ...report,
    id: 'report-3',
    taskId: 'task-1',
    opportunityIds: ['opp-1'],
    format: 'markdown',
    filePath: '/old/report-3.md',
    generatedAt: '2026-12-03T00:00:00.000Z',
  },
];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'reports-ipc-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function dependencies(overrides: Partial<ReportsIpcDependencies> = {}): ReportsIpcDependencies {
  return {
    research: {
      findReport: (id) => (id === report.id ? report : undefined),
      listReportRecords: () => history,
      deleteReport: () => true,
    },
    opportunities: { findById: (id) => (id === opportunity.id ? opportunity : undefined) },
    evidence: { findByIds: (ids) => (ids.includes(evidence.id) ? [evidence] : []) },
    appPaths: { reports: directory },
    now: () => new Date('2026-12-07T00:00:00.000Z'),
    createId: () => 'export-1',
    ...overrides,
  };
}

describe('buildPersistedReportDocument', () => {
  it('rebuilds only facts persisted in the database', () => {
    const document = buildPersistedReportDocument(report, {
      opportunities: [opportunity],
      evidence: [evidence],
    });

    expect(document.title).toContain('Travel organizer');
    expect(document.opportunity).toContain('Compression packing cube');
    expect(document.sources).toEqual([
      {
        title: 'price',
        url: 'https://example.com/listing',
        note: '2026-12-01T00:00:00.000Z',
      },
    ]);
    expect(document.risks?.some((risk) => risk.includes('1 条报告证据'))).toBe(true);
    expect(document.risks?.some((risk) => risk.includes('未随报告记录持久化'))).toBe(true);
    expect(document.opportunityIds).toEqual(['opp-1']);
    expect(document.productIds).toEqual(['product-1']);
    expect(document.evidenceIds).toEqual(['ev-1', 'ev-9']);
  });
});

describe('reports.list IPC handler', () => {
  it('passes task and format filters with the default pagination', async () => {
    const listReportRecords = vi.fn(() => [history[2]!]);
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: { findReport: () => undefined, listReportRecords, deleteReport: () => false },
      }),
    );

    await expect(
      handlers['reports.list']({ taskId: 'task-1', format: 'markdown' }),
    ).resolves.toEqual([history[2]]);
    expect(listReportRecords).toHaveBeenCalledWith({
      taskId: 'task-1',
      format: 'markdown',
      limit: 50,
      offset: 0,
    });
  });

  it('forwards the product filter with the default pagination', async () => {
    const listReportRecords = vi.fn(() => [history[0]!]);
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: { findReport: () => undefined, listReportRecords, deleteReport: () => false },
      }),
    );

    await expect(handlers['reports.list']({ productId: 'product-1' })).resolves.toEqual([
      history[0],
    ]);
    expect(listReportRecords).toHaveBeenCalledWith({
      productId: 'product-1',
      limit: 50,
      offset: 0,
    });
  });

  it('honors explicit limit and offset', async () => {
    const listReportRecords = vi.fn(() => []);
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: { findReport: () => undefined, listReportRecords, deleteReport: () => false },
      }),
    );

    await expect(handlers['reports.list']({ limit: 5, offset: 10 })).resolves.toEqual([]);
    expect(listReportRecords).toHaveBeenCalledWith({ limit: 5, offset: 10 });
  });

  it('filters by opportunity before applying pagination', async () => {
    const listReportRecords = vi.fn(() => history);
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: { findReport: () => undefined, listReportRecords, deleteReport: () => false },
      }),
    );

    const result = await handlers['reports.list']({
      opportunityId: 'opp-1',
      limit: 1,
      offset: 1,
    });

    expect(result.map((record) => record.id)).toEqual(['report-3']);
    // Pagination happens in memory after the opportunity filter.
    expect(listReportRecords).toHaveBeenCalledWith({});
  });
});

describe('reports.export IPC handler', () => {
  it('loads the persisted report and exports the requested format', async () => {
    const handlers = createReportsIpcHandlers(dependencies());
    const result = await handlers['reports.export']({
      reportId: 'report-1',
      format: 'markdown',
    });

    expect(result).toMatchObject({
      id: 'export-1',
      taskId: 'task-1',
      opportunityIds: ['opp-1'],
      productIds: ['product-1'],
      format: 'markdown',
      generatedAt: '2026-12-07T00:00:00.000Z',
      evidenceIds: ['ev-1'],
    });
    await expect(readFile(result.filePath, 'utf8')).resolves.toContain('Travel organizer');
  });

  it('re-exports using the stored report document when present', async () => {
    const storedDocument = {
      title: 'Stored six-question report',
      customers: 'pain-point-from-stored-document',
      entryPlan: 'entry-plan-from-stored-document',
    };
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: {
          ...dependencies().research,
          findReportDocument: () => storedDocument,
        },
      }),
    );

    const exported = await handlers['reports.export']({ reportId: report.id, format: 'markdown' });
    const content = await readFile(exported.filePath, 'utf8');
    expect(content).toContain('Stored six-question report');
    expect(content).toContain('pain-point-from-stored-document');
    expect(content).toContain('entry-plan-from-stored-document');
    expect(exported.productIds).toEqual(['product-1']);
  });

  it('falls back to the rebuilt document when no stored document exists', async () => {
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: { ...dependencies().research, findReportDocument: () => undefined },
      }),
    );

    const exported = await handlers['reports.export']({ reportId: report.id, format: 'markdown' });
    await expect(readFile(exported.filePath, 'utf8')).resolves.toContain('Travel organizer');
  });

  it('lets the caller override persisted product ids on re-export', async () => {
    const handlers = createReportsIpcHandlers(dependencies());

    const result = await handlers['reports.export']({
      reportId: 'report-1',
      format: 'markdown',
      productIds: ['product-2'],
    });

    expect(result.productIds).toEqual(['product-2']);
  });

  it('uses the injected PDF renderer', async () => {
    const handlers = createReportsIpcHandlers(
      dependencies({
        pdfRenderer: async ({ html }) => {
          expect(html).toContain('Travel organizer');
          return Buffer.from('%PDF-1.7 report');
        },
      }),
    );

    const result = await handlers['reports.export']({
      reportId: 'report-1',
      format: 'pdf',
    });

    expect(result.filePath.endsWith('.pdf')).toBe(true);
    await expect(readFile(result.filePath, 'utf8')).resolves.toBe('%PDF-1.7 report');
  });

  it('rejects an unknown report id', async () => {
    const handlers = createReportsIpcHandlers(dependencies());

    await expect(
      handlers['reports.export']({ reportId: 'missing', format: 'markdown' }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    } satisfies Partial<AppError>);
  });

  it('reports PDF as not implemented when no Electron adapter is injected', async () => {
    const handlers = createReportsIpcHandlers(dependencies());

    await expect(
      handlers['reports.export']({ reportId: 'report-1', format: 'pdf' }),
    ).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    } satisfies Partial<AppError>);
  });
});

describe('reports.generateForProduct IPC handler', () => {
  const builtDocument = {
    title: 'Linen tote 六问研究报告',
    generatedAt: '2026-12-15T00:00:00.000Z',
    executiveSummary: 'summary',
    customers: 'customer-pain-from-product-report',
    entryPlan: 'entry-plan-from-product-report',
    evidence: [{ id: 'ev-1', title: 'price' }],
  };

  it('delegates to ProductReportService, exports markdown and persists the document snapshot', async () => {
    const buildDocument = vi.fn(async () => ({
      title: builtDocument.title,
      document: builtDocument,
      evidenceIds: ['ev-1'],
    }));
    const saveReport = vi.fn(
      (input: {
        id: string;
        taskId: string;
        opportunityIds: string[];
        productIds?: string[];
        format: 'markdown' | 'pdf' | 'csv' | 'xlsx';
        filePath: string;
        generatedAt: string;
        evidenceIds: string[];
        document?: unknown;
      }) => ({
        id: input.id,
        taskId: input.taskId,
        opportunityIds: input.opportunityIds,
        productIds: input.productIds ?? [],
        format: input.format,
        filePath: input.filePath,
        generatedAt: input.generatedAt,
        evidenceIds: input.evidenceIds,
      }),
    );
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: {
          ...dependencies().research,
          saveReport,
        },
        productReports: { buildDocument },
      }),
    );

    const reportRow = await handlers['reports.generateForProduct']({
      productId: 'p1',
      marketId: 'US',
      format: 'markdown',
    });

    expect(buildDocument).toHaveBeenCalledWith({
      productId: 'p1',
      market: expect.objectContaining({
        id: 'US',
        countryCode: 'US',
        name: 'United States',
        currency: 'USD',
      }),
    });
    const content = await readFile(reportRow.filePath, 'utf8');
    expect(content).toContain('customer-pain-from-product-report');
    expect(content).toContain('entry-plan-from-product-report');
    expect(saveReport).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'export-1',
        taskId: 'product:p1',
        productIds: ['p1'],
        document: builtDocument,
      }),
    );
    expect(reportRow).toMatchObject({
      id: 'export-1',
      taskId: 'product:p1',
      productIds: ['p1'],
      format: 'markdown',
    });
  });

  it('reports NOT_IMPLEMENTED when product report generation is not wired', async () => {
    const handlers = createReportsIpcHandlers(dependencies());

    await expect(
      handlers['reports.generateForProduct']({
        productId: 'p1',
        marketId: 'US',
        format: 'markdown',
      }),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' } satisfies Partial<AppError>);
  });
});

describe('reports.delete IPC handler', () => {
  it('deletes the record and removes a file inside the reports directory', async () => {
    const filePath = join(directory, 'generated-report.md');
    await writeFile(filePath, '# report', 'utf8');
    const record: ResearchReport = { ...report, filePath };
    const deleteReport = vi.fn(() => true);
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: {
          findReport: (id) => (id === record.id ? record : undefined),
          listReportRecords: () => [],
          deleteReport,
        },
      }),
    );

    await expect(handlers['reports.delete']({ reportId: 'report-1' })).resolves.toEqual({
      deleted: true,
    });
    expect(deleteReport).toHaveBeenCalledWith('report-1');
    await expect(readFile(filePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps the row when a safe file path cannot be unlinked', async () => {
    const filePath = join(directory, 'report-as-directory');
    await mkdir(filePath, { recursive: true });
    const record: ResearchReport = { ...report, filePath };
    const deleteReport = vi.fn(() => true);
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: {
          findReport: (id) => (id === record.id ? record : undefined),
          listReportRecords: () => [],
          deleteReport,
        },
      }),
    );

    await expect(handlers['reports.delete']({ reportId: 'report-1' })).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    expect(deleteReport).not.toHaveBeenCalled();
  });

  it('is idempotent for a missing report', async () => {
    const deleteReport = vi.fn(() => false);
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: {
          findReport: () => undefined,
          listReportRecords: () => [],
          deleteReport,
        },
      }),
    );

    await expect(handlers['reports.delete']({ reportId: 'missing' })).resolves.toEqual({
      deleted: false,
    });
    expect(deleteReport).not.toHaveBeenCalled();
  });

  it('never deletes a file outside the reports directory', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'reports-outside-'));
    const filePath = join(outside, 'secret.md');
    await writeFile(filePath, 'keep me', 'utf8');
    const record: ResearchReport = { ...report, filePath };
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: {
          findReport: () => record,
          listReportRecords: () => [],
          deleteReport: () => true,
        },
      }),
    );

    try {
      await expect(handlers['reports.delete']({ reportId: 'report-1' })).resolves.toEqual({
        deleted: true,
      });
      await expect(readFile(filePath, 'utf8')).resolves.toBe('keep me');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('does not follow a symlink out of the reports directory', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'reports-outside-'));
    const secret = join(outside, 'secret.md');
    const link = join(directory, 'report-link.md');
    await writeFile(secret, 'keep me', 'utf8');
    await symlink(secret, link);
    const record: ResearchReport = { ...report, filePath: link };
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: {
          findReport: () => record,
          listReportRecords: () => [],
          deleteReport: () => true,
        },
      }),
    );

    try {
      await expect(handlers['reports.delete']({ reportId: 'report-1' })).resolves.toEqual({
        deleted: true,
      });
      await expect(readFile(secret, 'utf8')).resolves.toBe('keep me');
      await expect(readFile(link, 'utf8')).resolves.toBe('keep me');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe('reports.open IPC handler', () => {
  it('opens a file inside the reports directory through the injected port', async () => {
    const filePath = join(directory, 'open-me.md');
    await writeFile(filePath, '# report', 'utf8');
    const record: ResearchReport = { ...report, filePath };
    const openPath = vi.fn(async () => '');
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: {
          findReport: () => record,
          listReportRecords: () => [],
          deleteReport: () => true,
        },
        openPath,
      }),
    );

    await expect(handlers['reports.open']({ reportId: 'report-1' })).resolves.toEqual({
      opened: true,
    });
    expect(openPath).toHaveBeenCalledWith(filePath);
  });

  it('reports opened false when the platform refuses to launch the file', async () => {
    const filePath = join(directory, 'open-me.md');
    await writeFile(filePath, '# report', 'utf8');
    const record: ResearchReport = { ...report, filePath };
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: {
          findReport: () => record,
          listReportRecords: () => [],
          deleteReport: () => true,
        },
        openPath: async () => 'no handler',
      }),
    );

    await expect(handlers['reports.open']({ reportId: 'report-1' })).resolves.toEqual({
      opened: false,
    });
  });

  it('rejects a missing report with INVALID_INPUT', async () => {
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: {
          findReport: () => undefined,
          listReportRecords: () => [],
          deleteReport: () => false,
        },
        openPath: async () => '',
      }),
    );

    await expect(handlers['reports.open']({ reportId: 'missing' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'not_found', reportId: 'missing' },
    } satisfies Partial<AppError>);
  });

  it('rejects a file path outside the reports directory with INVALID_INPUT', async () => {
    const openPath = vi.fn(async () => '');
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: {
          findReport: () => report,
          listReportRecords: () => [],
          deleteReport: () => true,
        },
        openPath,
      }),
    );

    await expect(handlers['reports.open']({ reportId: 'report-1' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'unsafe_path' },
    } satisfies Partial<AppError>);
    expect(openPath).not.toHaveBeenCalled();
  });

  it('rejects a symlink that escapes the reports directory', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'reports-open-outside-'));
    const secret = join(outside, 'secret.md');
    const link = join(directory, 'open-link.md');
    await writeFile(secret, 'secret', 'utf8');
    await symlink(secret, link);
    const openPath = vi.fn(async () => '');
    const handlers = createReportsIpcHandlers(
      dependencies({
        research: {
          findReport: () => ({ ...report, filePath: link }),
          listReportRecords: () => [],
          deleteReport: () => true,
        },
        openPath,
      }),
    );

    try {
      await expect(handlers['reports.open']({ reportId: 'report-1' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        context: { reason: 'unsafe_path' },
      } satisfies Partial<AppError>);
      expect(openPath).not.toHaveBeenCalled();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

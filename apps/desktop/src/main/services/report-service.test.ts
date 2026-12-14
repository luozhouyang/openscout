import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ReportService,
  ReportServiceError,
  exportReport,
  type ReportExportData,
} from './report-service.ts';

let directory: string;

const data: ReportExportData = {
  taskId: 'task-1',
  title: 'Opportunity Report',
  executiveSummary: 'Summary',
  opportunity: 'Opportunity',
  customers: 'Customers',
  market: 'Market',
  competition: 'Competition',
  profit: 'Profit',
  sourcing: 'Sourcing',
  entryPlan: 'Entry',
  sources: ['https://example.com'],
  risks: ['Risk'],
  opportunityIds: ['opp-1'],
  evidenceIds: ['ev-1'],
};

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'report-service-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('ReportService', () => {
  it('writes a markdown export under the injected reports directory', async () => {
    const service = new ReportService({
      reportsDir: directory,
      now: () => new Date('2026-12-07T12:34:56.789Z'),
      createId: () => 'report-1',
    });

    const report = await service.export('markdown', data);

    expect(report).toEqual({
      id: 'report-1',
      taskId: 'task-1',
      opportunityIds: ['opp-1'],
      productIds: [],
      format: 'markdown',
      filePath: join(directory, '2026-12-07T12-34-56-789Z-report-1.md'),
      generatedAt: '2026-12-07T12:34:56.789Z',
      evidenceIds: ['ev-1'],
    });
    await expect(readFile(report.filePath, 'utf8')).resolves.toContain('# Opportunity Report');
    expect(await readdir(directory)).toEqual(['2026-12-07T12-34-56-789Z-report-1.md']);
  });

  it('persists unique product ids on the generated record', async () => {
    const service = new ReportService({
      reportsDir: directory,
      now: () => new Date('2026-12-07T12:34:56.789Z'),
      createId: () => 'report-products',
    });

    const report = await service.export('markdown', {
      ...data,
      productIds: ['product-1', ' product-2 ', 'product-1', '  '],
    });

    expect(report.productIds).toEqual(['product-1', 'product-2']);
  });

  it('writes csv and xlsx through the same atomic path', async () => {
    const service = new ReportService({
      reportsDir: directory,
      now: () => new Date('2026-12-07T00:00:00.000Z'),
      createId: () => 'report-2',
    });

    const csv = await service.export('csv', data);
    const xlsx = await service.export('xlsx', data);

    expect(csv.filePath.endsWith('.csv')).toBe(true);
    expect(xlsx.filePath.endsWith('.xlsx')).toBe(true);
    await expect(readFile(csv.filePath, 'utf8')).resolves.toContain('执行摘要');
    const bytes = await readFile(xlsx.filePath);
    expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
    expect((await readdir(directory)).sort()).toEqual([
      '2026-12-07T00-00-00-000Z-report-2.csv',
      '2026-12-07T00-00-00-000Z-report-2.xlsx',
    ]);
  });

  it('uses the injected pdf renderer for pdf exports', async () => {
    const service = new ReportService({
      reportsDir: directory,
      now: () => new Date('2026-12-07T00:00:00.000Z'),
      createId: () => 'report-3',
      pdfRenderer: async ({ html, title }) => {
        expect(title).toBe('Opportunity Report');
        expect(html).toContain('<h1>Opportunity Report</h1>');
        return Buffer.from('%PDF-1.7 fake');
      },
    });

    const report = await service.export('pdf', data);

    expect(report.filePath.endsWith('.pdf')).toBe(true);
    await expect(readFile(report.filePath, 'utf8')).resolves.toBe('%PDF-1.7 fake');
  });

  it('refuses to invent a pdf without a renderer', async () => {
    const service = new ReportService({ reportsDir: directory });

    await expect(service.export('pdf', data)).rejects.toMatchObject({
      code: 'pdf_unavailable',
    } satisfies Partial<ReportServiceError>);
    expect(await readdir(directory)).toEqual([]);
  });

  it('sanitizes ids so a report can never escape the reports directory', async () => {
    const service = new ReportService({
      reportsDir: directory,
      now: () => new Date('2026-12-07T00:00:00.000Z'),
      createId: () => '../../outside?report',
    });

    const report = await service.export('markdown', data);

    expect(report.filePath).toBe(join(directory, '2026-12-07T00-00-00-000Z-outside-report.md'));
    expect((await readdir(directory)).length).toBe(1);
  });

  it('rejects an empty task id before touching the filesystem', async () => {
    const service = new ReportService({ reportsDir: directory });

    await expect(service.export('markdown', { ...data, taskId: '  ' })).rejects.toMatchObject({
      code: 'invalid_input',
    } satisfies Partial<ReportServiceError>);
    expect(await readdir(directory)).toEqual([]);
  });

  it('rejects an empty reports directory', () => {
    expect(() => new ReportService({ reportsDir: '   ' })).toThrow(ReportServiceError);
  });

  it('filters evidence ids that are missing from the appendix', async () => {
    const service = new ReportService({
      reportsDir: directory,
      now: () => new Date('2026-12-07T00:00:00.000Z'),
      createId: () => 'report-5',
    });

    const report = await service.export('markdown', {
      ...data,
      evidenceIds: ['ev-1', 'ev-9'],
      evidence: [{ id: 'ev-1', title: 'Observed listing' }],
    });

    expect(report.evidenceIds).toEqual(['ev-1']);
  });

  it('cleans up the temporary file when the final rename fails', async () => {
    const service = new ReportService({
      reportsDir: directory,
      now: () => new Date('2026-12-07T00:00:00.000Z'),
      createId: () => 'report-6',
    });
    const conflictingTarget = join(directory, '2026-12-07T00-00-00-000Z-report-6.md');
    await mkdir(conflictingTarget);

    await expect(service.export('markdown', data)).rejects.toMatchObject({
      code: 'write_failed',
    } satisfies Partial<ReportServiceError>);

    expect(await readdir(directory)).toEqual(['2026-12-07T00-00-00-000Z-report-6.md']);
  });

  it('exports through the functional wrapper', async () => {
    const report = await exportReport('markdown', data, {
      reportsDir: directory,
      now: () => new Date('2026-12-07T00:00:00.000Z'),
      createId: () => 'report-4',
    });

    expect(report.id).toBe('report-4');
    await expect(readFile(report.filePath, 'utf8')).resolves.toContain('## 执行摘要');
  });
});

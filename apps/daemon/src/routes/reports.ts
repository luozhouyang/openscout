import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  IdSchema,
  ReportFormatSchema,
  ReportsExportInputSchema,
  ReportsGenerateForProductInputSchema,
} from '@openscout/contracts';
import {
  EvidenceRepository,
  OpportunityRepository,
  ResearchReportRepository,
} from '@openscout/database';
import type { DatabaseClient } from '@openscout/database';
import { ProductReportService, ReportsService, resolveSafeReportFile } from '@openscout/core';
import { getDaemonContext } from './context.ts';
import { validationHook } from './validation.ts';
import { reportSchemas } from '@openscout/api-schema';

const { ReportListQuerySchema, ReportIdParamsSchema } = reportSchemas;

function reportsService(db: DatabaseClient): ReportsService {
  const context = getDaemonContext();
  return new ReportsService({
    research: new ResearchReportRepository(db),
    opportunities: new OpportunityRepository(db),
    evidence: new EvidenceRepository(db),
    productReports: ProductReportService.fromDatabase(db),
    appPaths: { reports: context.appPaths.reports },
    openPath: async () => '',
  });
}

function reportMimeType(format: string): string {
  switch (format) {
    case 'markdown':
      return 'text/markdown; charset=utf-8';
    case 'csv':
      return 'text/csv; charset=utf-8';
    case 'pdf':
      return 'application/pdf';
    case 'xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'html':
      return 'text/html; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

export const reportRoutes = new Hono();

reportRoutes.get(
  '/reports',
  zValidator('query', ReportListQuerySchema, validationHook),
  async (c) => {
    const service = reportsService(c.get('db'));
    return c.json(await service.list(c.req.valid('query')));
  },
);
reportRoutes.post(
  '/reports/export',
  zValidator('json', ReportsExportInputSchema, validationHook),
  async (c) => {
    const service = reportsService(c.get('db'));
    return c.json(await service.export(c.req.valid('json')), 201);
  },
);
reportRoutes.post(
  '/reports/generate',
  zValidator('json', ReportsGenerateForProductInputSchema, validationHook),
  async (c) => {
    const service = reportsService(c.get('db'));
    return c.json(await service.generateForProduct(c.req.valid('json')), 201);
  },
);
reportRoutes.delete(
  '/reports/:reportId',
  zValidator('param', ReportIdParamsSchema, validationHook),
  async (c) => {
    const service = reportsService(c.get('db'));
    return c.json(await service.delete(c.req.valid('param')));
  },
);
reportRoutes.post(
  '/reports/:reportId/open',
  zValidator('param', ReportIdParamsSchema, validationHook),
  async (c) => {
    const service = reportsService(c.get('db'));
    return c.json(await service.open(c.req.valid('param')));
  },
);
reportRoutes.get(
  '/reports/:reportId/file',
  zValidator('param', ReportIdParamsSchema, validationHook),
  async (c) => {
    const context = getDaemonContext();
    const research = new ResearchReportRepository(c.get('db'));
    const report = research.findReport(c.req.valid('param').reportId);
    if (report === undefined) {
      return c.json({ error: 'not_found' }, 404);
    }
    try {
      const safePath = await resolveSafeReportFile(context.appPaths.reports, report.filePath);
      const data = await readFile(safePath);
      const filename =
        safePath
          .split('/')
          .pop()
          ?.replace(/["\r\n]/g, '_') ?? 'report';
      return c.body(new Uint8Array(data), 200, {
        'Content-Type': reportMimeType(report.format),
        'Content-Disposition': `inline; filename="${filename}"`,
      });
    } catch {
      return c.json({ error: 'report_file_not_found' }, 404);
    }
  },
);

import type {
  Evidence,
  Market,
  Opportunity,
  ReportFormat,
  ResearchReport,
} from '@openscout/contracts';
import type { ReportDocument } from '@openscout/report-engine';
import { AppError } from '@openscout/shared';

import { resolveMarket } from './market-service.ts';
import {
  resolveSafeReportFile,
  deleteReportFileDetailed,
  openReportFile,
  ReportFileError,
} from './report-file.ts';
import { ReportService, ReportServiceError } from './report-service.ts';
import type { PdfRenderer, ReportExportData } from './report-service.ts';

export const REPORTS_IPC_CHANNELS = [
  'reports.list',
  'reports.export',
  'reports.delete',
  'reports.open',
  'reports.generateForProduct',
] as const;

export type ReportsIpcChannel = (typeof REPORTS_IPC_CHANNELS)[number];

export interface ReportsServiceHandlers {
  list: (
    input: ReportListQuery & { opportunityId?: string | undefined },
  ) => Promise<ResearchReport[]>;
  export: (input: {
    reportId: string;
    format: ReportFormat;
    productIds?: readonly string[] | undefined;
  }) => Promise<ResearchReport>;
  delete: (input: { reportId: string }) => Promise<{ deleted: boolean }>;
  open: (input: { reportId: string }) => Promise<{ opened: boolean }>;
  generateForProduct: (input: {
    productId: string;
    marketId: string;
    format: ReportFormat;
  }) => Promise<ResearchReport>;
}

export interface ReportListQuery {
  taskId?: string | undefined;
  productId?: string | undefined;
  format?: ReportFormat | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface ReportRecordSource {
  findReport(id: string): ResearchReport | undefined;
  listReportRecords(query?: ReportListQuery): ResearchReport[];
  /** Deletes the persisted record; returns `false` when it was absent. */
  deleteReport(id: string): boolean;
  /** Raw document snapshot saved with the report; absent for legacy records. */
  findReportDocument?: ((id: string) => Record<string, unknown> | undefined) | undefined;
  /** Persists a generated product report row; absent when reports are read-only. */
  saveReport?:
    | ((input: {
        id: string;
        taskId: string;
        opportunityIds: string[];
        productIds?: string[];
        format: ReportFormat;
        filePath: string;
        generatedAt: string;
        evidenceIds: string[];
        document?: unknown;
      }) => ResearchReport)
    | undefined;
}

export interface OpportunityRecordSource {
  findById(id: string): Opportunity | undefined;
}

export interface EvidenceRecordSource {
  findByIds(ids: string[]): Evidence[];
}

export interface ProductReportSource {
  buildDocument(input: {
    productId: string;
    market: Market;
  }): Promise<{ title: string; document: ReportDocument; evidenceIds: string[] }>;
}

export interface ReportsDependencies {
  research: ReportRecordSource;
  /** Product six-question report assembler; absent fails closed. */
  productReports?: ProductReportSource | undefined;
  opportunities?: OpportunityRecordSource | undefined;
  evidence?: EvidenceRecordSource | undefined;
  appPaths: { reports: string };
  pdfRenderer?: PdfRenderer | undefined;
  /** Electron's `shell.openPath`; resolves to an empty string on success. */
  openPath?: ((filePath: string) => Promise<string>) | undefined;
  now?: (() => Date) | undefined;
  createId?: (() => string) | undefined;
}

export interface PersistedReportSources {
  opportunities: readonly Opportunity[];
  evidence: readonly Evidence[];
}

function evidenceSummary(evidence: Evidence): string | undefined {
  return evidence.methodology ?? evidence.normalizedValue ?? evidence.rawValue;
}

function evidenceTitle(evidence: Evidence): string | undefined {
  return evidence.fieldPath ?? evidence.sourceId ?? evidence.id;
}

/**
 * Rebuilds the format-neutral document from persisted rows.
 *
 * Only facts that exist in SQLite are rendered. Sections the schema does not
 * persist (customers, market performance, competition, profit, sourcing, entry
 * plan) stay empty and the report engine prints `无可用数据`; the risk section
 * calls the gap out explicitly.
 */
export function buildPersistedReportDocument(
  report: ResearchReport,
  sources: PersistedReportSources,
): ReportExportData {
  const opportunityNames = sources.opportunities
    .map((opportunity) => opportunity.name.trim())
    .filter((name) => name.length > 0);
  const title =
    opportunityNames.length === 0
      ? `商品机会研究报告 ${report.id}`
      : `商品机会研究报告：${opportunityNames.join('、')}`;

  const opportunityLines = sources.opportunities.map((opportunity) => {
    const score = opportunity.score === undefined ? '' : `，评分 ${opportunity.score}`;
    const description =
      opportunity.description === undefined ? '' : `：${opportunity.description.trim()}`;
    return `${opportunity.name.trim()}${score}${description}`;
  });

  const risks: string[] = [];
  const missingEvidence = Math.max(0, report.evidenceIds.length - sources.evidence.length);
  if (missingEvidence > 0) {
    risks.push(`数据缺口：${missingEvidence} 条报告证据在数据库中不存在。`);
  }
  const missingOpportunities = Math.max(
    0,
    report.opportunityIds.length - sources.opportunities.length,
  );
  if (missingOpportunities > 0) {
    risks.push(`数据缺口：${missingOpportunities} 个报告机会在数据库中不存在。`);
  }
  risks.push(
    '数据缺口：目标消费者、市场表现、竞争格局、利润测算、采购与进入计划未随报告记录持久化。',
  );

  return {
    taskId: report.taskId,
    title,
    executiveSummary: `本报告从本地数据库重建：${sources.opportunities.length} 个机会，${sources.evidence.length} 条证据。`,
    ...(opportunityLines.length > 0 ? { opportunity: opportunityLines.join('\n') } : {}),
    sources: sources.evidence.map((evidence) => ({
      title: evidenceTitle(evidence),
      url: evidence.sourceUrl,
      note: evidence.observedAt,
    })),
    risks,
    evidence: sources.evidence.map((evidence) => ({
      id: evidence.id,
      title: evidenceTitle(evidence),
      sourceType: evidence.sourceType,
      sourceUrl: evidence.sourceUrl,
      observedAt: evidence.observedAt,
      confidence: evidence.confidence,
      summary: evidenceSummary(evidence),
    })),
    opportunities: sources.opportunities.map((opportunity) => ({
      id: opportunity.id,
      name: opportunity.name,
      market: opportunity.targetMarkets[0],
      score: opportunity.score,
      confidence: opportunity.confidence,
      description: opportunity.description,
    })),
    opportunityIds: report.opportunityIds,
    productIds: report.productIds ?? [],
    evidenceIds: report.evidenceIds,
  };
}

function loadSources(
  report: ResearchReport,
  dependencies: ReportsDependencies,
): PersistedReportSources {
  const opportunities = report.opportunityIds
    .map((id) => dependencies.opportunities?.findById(id))
    .filter((opportunity): opportunity is Opportunity => opportunity !== undefined);

  const foundEvidence =
    dependencies.evidence === undefined
      ? []
      : dependencies.evidence.findByIds([...report.evidenceIds]);
  const evidenceById = new Map(foundEvidence.map((entry) => [entry.id, entry]));
  const evidence = report.evidenceIds
    .map((id) => evidenceById.get(id))
    .filter((entry): entry is Evidence => entry !== undefined);

  return { opportunities, evidence };
}

/** Maps an unsafe/missing report file to the IPC error the renderer expects. */
function asReportFileAppError(error: ReportFileError): AppError {
  return new AppError('INVALID_INPUT', error.message, {
    cause: error,
    context: { reason: error.reason },
  });
}

function asAppError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }
  if (error instanceof ReportServiceError) {
    const code =
      error.code === 'invalid_input'
        ? 'INVALID_INPUT'
        : error.code === 'pdf_unavailable'
          ? 'NOT_IMPLEMENTED'
          : 'INTERNAL_ERROR';
    return new AppError(code, error.message, {
      cause: error,
      context: { reason: error.code },
    });
  }
  return new AppError('INTERNAL_ERROR', 'Report export failed', { cause: error });
}

/** Creates the `reports.*` handler map. The router owns registration. */
function buildReportsService(dependencies: ReportsDependencies): ReportsServiceHandlers {
  const service = new ReportService({
    reportsDir: dependencies.appPaths.reports,
    ...(dependencies.pdfRenderer === undefined ? {} : { pdfRenderer: dependencies.pdfRenderer }),
    ...(dependencies.now === undefined ? {} : { now: dependencies.now }),
    ...(dependencies.createId === undefined ? {} : { createId: dependencies.createId }),
  });

  return {
    list: async (input) => {
      const limit = input.limit ?? 50;
      const offset = input.offset ?? 0;
      const opportunityId = input.opportunityId;

      // Opportunity ids are stored as JSON, so they cannot be filtered in SQL.
      // Fetch the task/format slice first, filter by opportunity, then page so
      // `limit` always counts matching rows rather than pre-filter rows.
      const query: ReportListQuery = {
        ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
        ...(input.productId === undefined ? {} : { productId: input.productId }),
        ...(input.format === undefined ? {} : { format: input.format }),
        ...(opportunityId === undefined ? { limit, offset } : {}),
      };
      const reports = dependencies.research.listReportRecords(query);

      if (opportunityId === undefined) {
        return reports;
      }

      return reports
        .filter((report) => report.opportunityIds.includes(opportunityId))
        .slice(offset, offset + limit);
    },
    export: async (input) => {
      const report = dependencies.research.findReport(input.reportId);
      if (report === undefined) {
        throw new AppError('INVALID_INPUT', `report not found: ${input.reportId}`, {
          context: { reason: 'not_found', reportId: input.reportId },
        });
      }

      try {
        const stored = dependencies.research.findReportDocument?.(report.id);
        const document: ReportExportData =
          stored !== undefined && typeof stored['title'] === 'string'
            ? {
                ...(stored as unknown as ReportExportData),
                taskId: report.taskId,
                title: stored['title'],
                productIds: report.productIds ?? [],
                evidenceIds: report.evidenceIds,
              }
            : buildPersistedReportDocument(report, loadSources(report, dependencies));
        return await service.export(input.format, {
          ...document,
          ...(input.productIds === undefined ? {} : { productIds: input.productIds }),
        });
      } catch (error) {
        throw asAppError(error);
      }
    },
    delete: async (input) => {
      const report = dependencies.research.findReport(input.reportId);
      if (report === undefined) {
        return { deleted: false };
      }

      // Remove the file before the row so a filesystem failure can leave the
      // record retryable instead of orphaning an unreachable file. An unsafe
      // or symlinked path is skipped; a genuine unlink failure aborts the
      // delete and keeps the row.
      const fileStatus = await deleteReportFileDetailed(
        dependencies.appPaths.reports,
        report.filePath,
      );
      if (fileStatus === 'failed') {
        throw new AppError('INTERNAL_ERROR', 'Report file could not be removed', {
          context: { reason: 'unlink_failed', reportId: input.reportId },
        });
      }
      return { deleted: dependencies.research.deleteReport(input.reportId) };
    },
    open: async (input) => {
      const report = dependencies.research.findReport(input.reportId);
      if (report === undefined) {
        throw new AppError('INVALID_INPUT', `report not found: ${input.reportId}`, {
          context: { reason: 'not_found', reportId: input.reportId },
        });
      }
      if (dependencies.openPath === undefined) {
        throw new AppError('NOT_IMPLEMENTED', 'Opening reports is not available yet');
      }

      try {
        return {
          opened: await openReportFile(
            dependencies.appPaths.reports,
            report.filePath,
            dependencies.openPath,
          ),
        };
      } catch (error) {
        if (error instanceof ReportFileError) {
          throw asReportFileAppError(error);
        }
        throw error;
      }
    },
    generateForProduct: async (input) => {
      if (
        dependencies.productReports === undefined ||
        dependencies.research.saveReport === undefined
      ) {
        throw new AppError('NOT_IMPLEMENTED', 'Product report generation is not wired');
      }
      const productReports = dependencies.productReports;
      const saveReport = dependencies.research.saveReport;
      try {
        const market = resolveMarket(input.marketId);
        const built = await productReports.buildDocument({
          productId: input.productId,
          market,
        });
        const taskId = `product:${input.productId}`;
        const report = await service.export(input.format, {
          ...built.document,
          title: built.title,
          taskId,
          productIds: [input.productId],
          evidenceIds: built.evidenceIds,
        });
        return saveReport({
          id: report.id,
          taskId: report.taskId,
          opportunityIds: report.opportunityIds,
          productIds: report.productIds ?? [input.productId],
          format: report.format,
          filePath: report.filePath,
          generatedAt: report.generatedAt,
          evidenceIds: report.evidenceIds,
          document: built.document,
        });
      } catch (error) {
        throw asAppError(error);
      }
    },
  };
}

export class ReportsService {
  readonly list: ReportsServiceHandlers['list'];
  readonly export: ReportsServiceHandlers['export'];
  readonly delete: ReportsServiceHandlers['delete'];
  readonly open: ReportsServiceHandlers['open'];
  readonly generateForProduct: ReportsServiceHandlers['generateForProduct'];
  constructor(dependencies: ReportsDependencies) {
    const impl = buildReportsService(dependencies);
    this.list = impl.list;
    this.export = impl.export;
    this.delete = impl.delete;
    this.open = impl.open;
    this.generateForProduct = impl.generateForProduct;
  }
}

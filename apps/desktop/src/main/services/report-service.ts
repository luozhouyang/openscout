import { randomUUID } from 'node:crypto';
import { mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { basename, dirname, resolve, sep } from 'node:path';

import type { ReportWriterPort } from '@product-scout/core';
import {
  ResearchReportSchema,
  type ReportFormat,
  type ResearchReport,
} from '@product-scout/contracts';
import {
  generateCsvReport,
  generateHtmlReport,
  generateMarkdownReport,
  generateXlsxReport,
  type ReportDocument,
} from '@product-scout/report-engine';
import { newId } from '@product-scout/shared';

/**
 * Report export service (architecture §15.6, §16.1).
 *
 * Files are written under an injected `reports/` directory as
 * `<timestamp>-<report-id>.<ext>`. The report id is sanitized to a single path
 * segment before it is used, and every write goes through a same-directory
 * temporary file plus `rename`, so a crash can never leave a half-written
 * report behind. PDF is rendered by the Electron shell through an injected
 * `webContents.printToPDF` adapter; the service never invents a PDF.
 */

export type ReportServiceErrorCode =
  | 'invalid_input'
  | 'pdf_unavailable'
  | 'unsafe_path'
  | 'write_failed';

export class ReportServiceError extends Error {
  constructor(
    readonly code: ReportServiceErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ReportServiceError';
  }
}

/** Data needed to export a report. The document itself is format-neutral. */
export interface ReportExportData extends ReportDocument {
  taskId: string;
  opportunityIds?: readonly string[] | undefined;
  /** Products this report covers; persisted so product detail can list it. */
  productIds?: readonly string[] | undefined;
  evidenceIds?: readonly string[] | undefined;
}

export interface PdfRenderInput {
  html: string;
  title: string;
}

/** Electron adapter: `webContents.printToPDF(...)` wrapped by the caller. */
export type PdfRenderer = (input: PdfRenderInput) => Promise<Uint8Array>;

export interface ReportServiceOptions {
  /** Usually `appPaths.reports`. */
  reportsDir: string;
  now?: (() => Date) | undefined;
  createId?: (() => string) | undefined;
  pdfRenderer?: PdfRenderer | undefined;
}

export type ReportExportDestination = ReportServiceOptions;

const EXTENSIONS: Record<ReportFormat, string> = {
  markdown: 'md',
  pdf: 'pdf',
  csv: 'csv',
  xlsx: 'xlsx',
};

function timestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

function safeId(value: string): string {
  const sanitized = value
    .trim()
    .replaceAll(/[^A-Za-z0-9._-]+/g, '-')
    .replaceAll(/^[-.]+|[-.]+$/g, '')
    .slice(0, 120);
  return sanitized.length === 0 ? 'report' : sanitized;
}

function isInside(base: string, candidate: string): boolean {
  const normalizedBase = base.endsWith(sep) ? base : `${base}${sep}`;
  return candidate === base || candidate.startsWith(normalizedBase);
}

function uniqueNonBlank(values: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values ?? []) {
    const trimmed = value.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

async function writeAtomically(filePath: string, payload: string | Uint8Array): Promise<void> {
  const directory = dirname(filePath);
  await mkdir(directory, { recursive: true });

  const temporary = `${filePath}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx');
  try {
    await handle.writeFile(payload);
    // Flush file data before the rename makes it visible.
    await handle.sync();
    await handle.close();
    await rename(temporary, filePath);
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
    throw error;
  }

  // Persist the directory entry too; not all platforms support directory fsync.
  try {
    const directoryHandle = await open(directory, 'r');
    try {
      await directoryHandle.sync();
    } finally {
      await directoryHandle.close();
    }
  } catch {
    // Best-effort: Windows rejects opening directories this way.
  }
}

export class ReportService {
  private readonly reportsDir: string;
  private readonly now: () => Date;
  private readonly createId: () => string;
  private readonly pdfRenderer: PdfRenderer | undefined;

  constructor(options: ReportServiceOptions) {
    const reportsDir = options.reportsDir.trim();
    if (reportsDir.length === 0) {
      throw new ReportServiceError('invalid_input', 'reportsDir must be a non-empty path');
    }
    this.reportsDir = resolve(reportsDir);
    this.now = options.now ?? (() => new Date());
    this.createId = options.createId ?? newId;
    this.pdfRenderer = options.pdfRenderer;
  }

  /**
   * Generates and writes one report. Returns the persisted `ResearchReport`
   * record; the caller owns any database bookkeeping.
   */
  async export(format: ReportFormat, data: ReportExportData): Promise<ResearchReport> {
    const taskId = data.taskId.trim();
    if (taskId.length === 0) {
      throw new ReportServiceError('invalid_input', 'report taskId must be a non-empty string');
    }
    if (data.title.trim().length === 0) {
      throw new ReportServiceError('invalid_input', 'report title must be a non-empty string');
    }
    const extension = EXTENSIONS[format];
    if (extension === undefined) {
      throw new ReportServiceError('invalid_input', `unsupported report format: ${String(format)}`);
    }

    const generatedAt = this.now();
    const reportId = safeId(this.createId());
    const fileName = `${timestamp(generatedAt)}-${reportId}.${extension}`;

    let reportsRoot: string;
    try {
      await mkdir(this.reportsDir, { recursive: true });
      reportsRoot = await realpath(this.reportsDir);
    } catch (error) {
      throw new ReportServiceError('write_failed', 'failed to prepare the reports directory', {
        cause: error,
      });
    }

    const filePath = resolve(this.reportsDir, fileName);
    const containingDirectory = await realpath(dirname(filePath)).catch(() => undefined);
    if (
      basename(filePath) !== fileName ||
      containingDirectory === undefined ||
      !isInside(reportsRoot, containingDirectory)
    ) {
      throw new ReportServiceError('unsafe_path', `refusing to write outside reports: ${fileName}`);
    }

    let payload: string | Uint8Array;
    switch (format) {
      case 'markdown':
        payload = generateMarkdownReport(data);
        break;
      case 'csv':
        payload = generateCsvReport(data);
        break;
      case 'xlsx':
        payload = await generateXlsxReport(data);
        break;
      case 'pdf': {
        if (this.pdfRenderer === undefined) {
          throw new ReportServiceError(
            'pdf_unavailable',
            'PDF export requires the Electron printToPDF adapter',
          );
        }
        const rendered = await this.pdfRenderer({
          html: generateHtmlReport(data),
          title: data.title,
        });
        payload = rendered;
        break;
      }
    }

    try {
      await writeAtomically(filePath, payload);
    } catch (error) {
      throw new ReportServiceError('write_failed', `failed to write report ${fileName}`, {
        cause: error,
      });
    }

    const appendixIds = uniqueNonBlank((data.evidence ?? []).map((entry) => entry.id));
    const requestedEvidenceIds = uniqueNonBlank([...(data.evidenceIds ?? []), ...appendixIds]);
    const evidenceIds =
      data.evidence === undefined
        ? requestedEvidenceIds
        : requestedEvidenceIds.filter((id) => appendixIds.includes(id));

    return ResearchReportSchema.parse({
      id: reportId,
      taskId,
      opportunityIds: uniqueNonBlank(data.opportunityIds),
      productIds: uniqueNonBlank(data.productIds),
      format,
      filePath,
      generatedAt: generatedAt.toISOString(),
      evidenceIds,
    });
  }
}

/**
 * Adapts the run service's report writer to this service. The run document is
 * format-neutral; the desktop persists it as Markdown and lets the user export
 * another format later from the reports screen.
 */
export function createReportWriter(reportService: ReportService): ReportWriterPort {
  return {
    async write({ researchId, document, evidenceIds }) {
      const report = await reportService.export('markdown', {
        ...document,
        taskId: researchId,
        evidenceIds,
      });
      return { reportId: report.id, filePath: report.filePath };
    },
  };
}

/** Functional wrapper matching the brief's `exportReport(format, data, destination)`. */
export function exportReport(
  format: ReportFormat,
  data: ReportExportData,
  destination: ReportExportDestination,
): Promise<ResearchReport> {
  return new ReportService(destination).export(format, data);
}

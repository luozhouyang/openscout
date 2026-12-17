import ExcelJS from 'exceljs';
import type { Workbook } from 'exceljs';
import JSZip from 'jszip';

import {
  buildReportSections,
  formatSectionEvidence,
  type ReportDocument,
} from '../templates/sections.ts';
import { sectionContentWithEvidence } from './markdown.ts';

type Cell = string | number;

/** Excel's hard cell text limit; longer values trigger a repair prompt. */
export const MAX_XLSX_CELL_LENGTH = 32_767;

function truncateCell(value: string): string {
  if (value.length <= MAX_XLSX_CELL_LENGTH) {
    return value;
  }
  return `${value.slice(0, MAX_XLSX_CELL_LENGTH - 1)}…`;
}

function cell(value: string | number | undefined): Cell {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : '';
  }
  return truncateCell(value ?? '');
}

function addSheet(
  workbook: Workbook,
  name: string,
  rows: readonly (readonly Cell[])[],
  widths: readonly number[],
): void {
  const sheet = workbook.addWorksheet(name, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  widths.forEach((width, index) => {
    sheet.getColumn(index + 1).width = width;
  });
  for (const row of rows) {
    sheet.addRow([...row]);
  }
  sheet.getRow(1).font = { bold: true };
}

/**
 * exceljs writes the archive through JSZip, which stamps every entry with the
 * wall clock at a 2-second DOS resolution even when the workbook metadata is
 * pinned. Two exports of the same document could then differ by a timestamp
 * and stop being byte-identical, so entries are reset to a fixed instant.
 */
const FIXED_ZIP_DATE = new Date(Date.UTC(1980, 0, 1));

async function withStableZipTimestamps(buffer: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  for (const entry of Object.values(zip.files)) {
    entry.date = FIXED_ZIP_DATE;
  }
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

/**
 * XLSX export (architecture §15.6).
 *
 * Summary rows come from the same canonical section list as every other
 * format. The three analysis sheets required by the brief (Opportunities,
 * Profit Scenarios, Evidence) follow in a fixed order; empty tables still get
 * their header row so a reader knows the analysis ran and found nothing.
 *
 * Workbook metadata is pinned to the Unix epoch so identical input produces
 * identical bytes. Strings longer than Excel's 32,767-character cell limit are
 * truncated with an ellipsis instead of producing a file Excel must repair.
 */
export async function generateXlsxReport(document: ReportDocument): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const epoch = new Date(0);
  workbook.creator = 'OpenScout';
  workbook.lastModifiedBy = 'OpenScout';
  workbook.title = document.title;
  workbook.created = epoch;
  workbook.modified = epoch;
  workbook.lastPrinted = epoch;

  addSheet(
    workbook,
    'Summary',
    [
      ['Section', 'Heading', 'Content', 'Evidence'],
      ...buildReportSections(document).map((section) => [
        section.key,
        section.heading,
        sectionContentWithEvidence(section, document),
        formatSectionEvidence(section),
      ]),
    ],
    [22, 20, 80, 24],
  );

  addSheet(
    workbook,
    'Opportunities',
    [
      ['ID', 'Name', 'Market', 'Score', 'Confidence', 'Description'],
      ...(document.opportunities ?? []).map((opportunity) => [
        cell(opportunity.id),
        cell(opportunity.name),
        cell(opportunity.market),
        cell(opportunity.score),
        cell(opportunity.confidence),
        cell(opportunity.description),
      ]),
    ],
    [28, 32, 10, 10, 12, 48],
  );

  addSheet(
    workbook,
    'Profit Scenarios',
    [
      ['ID', 'Name', 'Currency', 'Selling Price', 'Quantity', 'Net Profit', 'Net Margin'],
      ...(document.profitScenarios ?? []).map((scenario) => [
        cell(scenario.id),
        cell(scenario.name),
        cell(scenario.currency),
        cell(scenario.sellingPrice),
        cell(scenario.quantity),
        cell(scenario.netProfit),
        cell(scenario.netMargin),
      ]),
    ],
    [28, 28, 10, 14, 10, 12, 12],
  );

  addSheet(
    workbook,
    'Evidence',
    [
      ['ID', 'Title', 'Type', 'URL', 'Observed At', 'Confidence', 'Summary'],
      ...(document.evidence ?? []).map((evidence) => [
        cell(evidence.id),
        cell(evidence.title),
        cell(evidence.sourceType),
        cell(evidence.sourceUrl),
        cell(evidence.observedAt),
        cell(evidence.confidence),
        cell(evidence.summary),
      ]),
    ],
    [24, 36, 16, 48, 26, 12, 56],
  );

  const buffer = await workbook.xlsx.writeBuffer();
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer as ArrayBuffer);
  return withStableZipTimestamps(bytes);
}

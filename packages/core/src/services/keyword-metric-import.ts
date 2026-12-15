import type { KeywordMetricName } from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

import { normalizeKeywordDisplay } from '@product-scout/intelligence';

export interface ParsedKeywordMetricRow {
  term: string;
  metric: KeywordMetricName;
  value: number;
  marketId?: string;
  platformId?: string;
  unit?: string;
  periodStart?: string;
  periodEnd?: string;
  observedAt?: string;
  confidence?: number;
}

export interface ParsedKeywordMetricImport {
  rows: ParsedKeywordMetricRow[];
  skipped: number;
  warnings: string[];
}

const METRICS: readonly KeywordMetricName[] = [
  'search_volume',
  'competition',
  'difficulty',
  'trend_index',
];

const CSV_COLUMNS: Readonly<Record<string, string>> = {
  term: 'term',
  metric: 'metric',
  value: 'value',
  market: 'market',
  marketid: 'market',
  platform: 'platform',
  platformid: 'platform',
  unit: 'unit',
  periodstart: 'periodStart',
  periodend: 'periodEnd',
  observedat: 'observedAt',
  confidence: 'confidence',
};

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;
const DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/u;

function invalid(message: string): AppError {
  return new AppError('INVALID_INPUT', message);
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const daysPerMonth = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysPerMonth[month - 1]!;
}

function normalizeIsoDate(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  const dateOnly = DATE_ONLY_PATTERN.exec(trimmed);
  if (dateOnly !== null) {
    if (!isValidCalendarDate(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]))) {
      return undefined;
    }
    const ms = Date.parse(`${trimmed}T00:00:00.000Z`);
    if (!Number.isFinite(ms)) return undefined;
    return new Date(ms).toISOString();
  }
  const dateTime = DATE_TIME_PATTERN.exec(trimmed);
  if (dateTime === null) return undefined;
  if (!isValidCalendarDate(Number(dateTime[1]), Number(dateTime[2]), Number(dateTime[3]))) {
    return undefined;
  }
  if (Number(dateTime[4]) > 23 || Number(dateTime[5]) > 59 || Number(dateTime[6]) > 59) {
    return undefined;
  }
  const offset = dateTime[7]!;
  if (offset !== 'Z') {
    const offsetHour = Number(offset.slice(1, 3));
    const offsetMinute = Number(offset.slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) return undefined;
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

/** Parses quoted CSV with escaped quotes, CRLF and trailing blank lines. */
function parseCsv(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let quoteClosed = false;
  const source = content.startsWith('\uFEFF') ? content.slice(1) : content;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
          quoteClosed = true;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"' && !quoteClosed && cell.trim() === '') {
      cell = '';
      quoted = true;
      continue;
    }
    if (char === ',') {
      row.push(cell);
      cell = '';
      quoteClosed = false;
      continue;
    }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') {
        index += 1;
      }
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      quoteClosed = false;
      continue;
    }
    cell += char;
  }
  if (quoted) {
    throw invalid('Malformed CSV: unclosed quoted field');
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((entry) => entry.some((value) => value.trim() !== ''));
}

function parseNumeric(raw: unknown): number | undefined {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : undefined;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === '') return undefined;
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : undefined;
  }
  return undefined;
}

function readOptionalString(raw: unknown, field: string, issues: string[]): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    issues.push(`${field} must be a string`);
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

function recordValue(record: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined) return record[key];
  }
  return undefined;
}

function validateRow(
  raw: unknown,
  rowNumber: number,
): { row: ParsedKeywordMetricRow } | { warning: string } {
  const label = `Row ${rowNumber}`;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { warning: `${label}: row must be an object` };
  }
  const record = raw as Record<string, unknown>;
  const issues: string[] = [];

  const termRaw = recordValue(record, 'term');
  let term = '';
  if (typeof termRaw !== 'string' || normalizeKeywordDisplay(termRaw).length === 0) {
    issues.push('term is required');
  } else {
    term = normalizeKeywordDisplay(termRaw);
  }

  const metricRaw = recordValue(record, 'metric');
  let metric: KeywordMetricName | undefined;
  if (typeof metricRaw !== 'string' || metricRaw.trim().length === 0) {
    issues.push('metric is required');
  } else {
    const candidate = metricRaw.trim().toLowerCase() as KeywordMetricName;
    if (!METRICS.includes(candidate)) {
      issues.push(`metric must be one of ${METRICS.join(', ')}`);
    } else {
      metric = candidate;
    }
  }

  const valueRaw = recordValue(record, 'value');
  const value = parseNumeric(valueRaw);
  if (value === undefined || value < 0) {
    issues.push('value must be a finite non-negative number');
  }

  const marketId = readOptionalString(recordValue(record, 'market', 'marketId'), 'market', issues);
  const platformId = readOptionalString(
    recordValue(record, 'platform', 'platformId'),
    'platform',
    issues,
  );
  const unit = readOptionalString(recordValue(record, 'unit'), 'unit', issues);

  const readDate = (field: 'periodStart' | 'periodEnd' | 'observedAt'): string | undefined => {
    const rawValue = recordValue(record, field);
    if (rawValue === undefined || rawValue === null) return undefined;
    if (typeof rawValue !== 'string') {
      issues.push(`${field} must be an ISO date string`);
      return undefined;
    }
    if (rawValue.trim() === '') return undefined;
    const normalized = normalizeIsoDate(rawValue);
    if (normalized === undefined) {
      issues.push(`${field} must be an ISO date string`);
      return undefined;
    }
    return normalized;
  };
  const periodStart = readDate('periodStart');
  const periodEnd = readDate('periodEnd');
  const observedAt = readDate('observedAt');

  const confidenceRaw = recordValue(record, 'confidence');
  let confidence: number | undefined;
  if (confidenceRaw === undefined || confidenceRaw === null) {
    confidence = undefined;
  } else if (typeof confidenceRaw === 'string' && confidenceRaw.trim() === '') {
    confidence = undefined;
  } else {
    const parsed = parseNumeric(confidenceRaw);
    if (parsed === undefined || parsed < 0 || parsed > 1) {
      issues.push('confidence must be a number between 0 and 1');
    } else {
      confidence = parsed;
    }
  }

  if (issues.length > 0) {
    return { warning: `${label}: ${issues.join('; ')}` };
  }
  return {
    row: {
      term,
      metric: metric!,
      value: value!,
      ...(marketId === undefined ? {} : { marketId }),
      ...(platformId === undefined ? {} : { platformId }),
      ...(unit === undefined ? {} : { unit }),
      ...(periodStart === undefined ? {} : { periodStart }),
      ...(periodEnd === undefined ? {} : { periodEnd }),
      ...(observedAt === undefined ? {} : { observedAt }),
      ...(confidence === undefined ? {} : { confidence }),
    },
  };
}

function parseJsonRecords(content: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw invalid('Invalid JSON metric import');
  }
  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (parsed !== null && typeof parsed === 'object') {
    const rows = (parsed as Record<string, unknown>)['rows'];
    if (Array.isArray(rows)) {
      return rows;
    }
  }
  throw invalid('JSON metric import must be an array of rows or an object with a rows array');
}

function parseCsvRecords(content: string): Record<string, unknown>[] {
  const table = parseCsv(content);
  const headerRow = table[0];
  if (headerRow === undefined) {
    throw invalid('CSV metric import is empty');
  }
  const indices = new Map<string, number>();
  headerRow.forEach((cell, index) => {
    const normalized = cell.trim().toLowerCase();
    const column = CSV_COLUMNS[normalized];
    if (column !== undefined && !indices.has(column)) {
      indices.set(column, index);
    }
  });
  const missing = ['term', 'metric', 'value'].filter((column) => !indices.has(column));
  if (missing.length > 0) {
    throw invalid(`CSV header must include ${missing.join(', ')}`);
  }
  return table.slice(1).map((cells) => {
    const record: Record<string, unknown> = {};
    for (const [column, index] of indices) {
      record[column] = cells[index] ?? '';
    }
    return record;
  });
}

export function parseKeywordMetricImport(
  format: 'json' | 'csv',
  content: string,
): ParsedKeywordMetricImport {
  const records = format === 'json' ? parseJsonRecords(content) : parseCsvRecords(content);
  const rows: ParsedKeywordMetricRow[] = [];
  const warnings: string[] = [];
  records.forEach((record, index) => {
    const result = validateRow(record, index + 1);
    if ('warning' in result) {
      warnings.push(result.warning);
    } else {
      rows.push(result.row);
    }
  });
  return { rows, skipped: warnings.length, warnings };
}

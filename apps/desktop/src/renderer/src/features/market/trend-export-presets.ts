import type { TrendImportRequest } from '@product-scout/contracts';

const HEADER = 'kind,keyword,market,observedAt,periodStart,periodEnd,searchVolume,trendIndex,value';

type CsvRows = string[][];

function parseCsvRows(content: string): CsvRows {
  const rows: CsvRows = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index]!;
    if (quoted) {
      if (char === '"' && content[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (char !== '\r' && char !== '\uFEFF') {
      cell += char;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((entry) => entry.some((value) => value.trim() !== ''));
}

function csvEscape(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;
const MONTH_ONLY_PATTERN = /^(\d{4})-(\d{2})$/u;
const DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/u;

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const daysPerMonth = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysPerMonth[month - 1]!;
}

function normalizeIsoDate(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  const dateOnly = DATE_ONLY_PATTERN.exec(trimmed);
  if (dateOnly !== null) {
    if (!isValidCalendarDate(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]))) {
      return undefined;
    }
    const ms = Date.parse(`${trimmed}T00:00:00.000Z`);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
  }
  const monthOnly = MONTH_ONLY_PATTERN.exec(trimmed);
  if (monthOnly !== null) {
    const month = Number(monthOnly[2]);
    if (month < 1 || month > 12) return undefined;
    return new Date(Date.UTC(Number(monthOnly[1]), month - 1, 1)).toISOString();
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
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function isGoogleTrendsDateHeader(cell: string): boolean {
  return /^(date|week|month|day)$/i.test(cell.trim());
}

function googleTrendsValueIndex(header: string[], dateIndex: number): number {
  for (let index = header.length - 1; index >= 0; index -= 1) {
    if (index === dateIndex) continue;
    if (/^(is partial|partial)$/i.test(header[index]!.trim())) continue;
    return index;
  }
  return -1;
}

function keywordPlannerVolumeIndex(header: string[], keywordIndex: number): number {
  return header.findIndex((cell, index) => {
    if (index === keywordIndex) return false;
    const normalized = cell.trim().toLowerCase();
    return (
      /avg\.?\s*monthly\s*searches/u.test(normalized) ||
      /search\s*volume/u.test(normalized) ||
      normalized.includes('volume')
    );
  });
}

const SOURCE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

export interface GoogleTrendsCsvInput {
  keyword: string;
  marketId?: string | undefined;
  content: string;
}

export function convertGoogleTrendsCsv(input: GoogleTrendsCsvInput): TrendImportRequest {
  const keyword = input.keyword.trim();
  if (keyword === '') throw new Error('Google Trends CSV import requires a keyword');
  const marketId = (input.marketId ?? '').trim().toUpperCase();
  if (marketId.length > 16) {
    throw new Error('Google Trends CSV market must be at most 16 characters');
  }
  const rows = parseCsvRows(input.content);
  if (rows.length < 2) throw new Error('Google Trends CSV has no data rows');
  const header = rows[0]!.map((cell) => cell.trim());
  const dateIndex = header.findIndex(isGoogleTrendsDateHeader);
  if (dateIndex < 0) {
    throw new Error('Google Trends CSV header must contain a Date/Week/Month column');
  }
  const valueIndex = googleTrendsValueIndex(header, dateIndex);
  if (valueIndex < 0) {
    throw new Error('Google Trends CSV header must contain a value column');
  }
  const fields = [HEADER];
  for (const row of rows.slice(1)) {
    const observedAt = normalizeIsoDate(row[dateIndex] ?? '');
    if (observedAt === undefined) continue;
    const rawValue = (row[valueIndex] ?? '').trim().replaceAll(',', '');
    const value = rawValue === '' ? Number.NaN : Number(rawValue);
    if (!Number.isFinite(value) || value < 0) continue;
    fields.push(
      [
        'keyword',
        csvEscape(keyword),
        marketId,
        observedAt,
        '',
        '',
        '',
        csvEscape(String(value)),
        '',
      ].join(','),
    );
  }
  if (fields.length === 1) throw new Error('Google Trends CSV has no valid date/value rows');
  return {
    format: 'csv',
    content: fields.join('\n'),
    source: {
      id: 'google-trends-export',
      type: 'third_party',
      methodology: 'Google Trends exported relative search interest (0-100)',
    },
  };
}

export interface KeywordPlannerCsvInput {
  sourceId: string;
  content: string;
  observedAt: string;
}

export function convertKeywordPlannerCsv(input: KeywordPlannerCsvInput): TrendImportRequest {
  const sourceId = input.sourceId.trim();
  if (!SOURCE_ID_PATTERN.test(sourceId)) {
    throw new Error(
      'Keyword Planner CSV requires a source id using lowercase letters, digits, dots, dashes or underscores',
    );
  }
  const observedAt = normalizeIsoDate(input.observedAt);
  if (observedAt === undefined) {
    throw new Error('Keyword Planner CSV requires a valid observedAt date');
  }
  const rows = parseCsvRows(input.content);
  if (rows.length < 2) throw new Error('Keyword Planner CSV has no data rows');
  const header = rows[0]!.map((cell) => cell.trim().toLowerCase());
  const keywordIndex = header.findIndex((cell) => cell.includes('keyword'));
  const volumeIndex = keywordPlannerVolumeIndex(header, keywordIndex);
  if (keywordIndex < 0 || volumeIndex < 0) {
    throw new Error(
      'Keyword Planner CSV must contain Keyword and Avg. monthly searches (or search volume) columns',
    );
  }
  const fields = [HEADER];
  for (const [offset, row] of rows.slice(1).entries()) {
    const rowNumber = offset + 2;
    const keyword = (row[keywordIndex] ?? '').trim();
    if (keyword === '') {
      throw new Error(`Keyword Planner CSV row ${rowNumber} is missing a keyword`);
    }
    const rawVolume = (row[volumeIndex] ?? '').trim().replaceAll(',', '');
    const volume = rawVolume === '' ? Number.NaN : Number(rawVolume);
    if (!Number.isInteger(volume) || volume < 0) {
      throw new Error(`Keyword Planner CSV row ${rowNumber} has an invalid monthly search volume`);
    }
    fields.push(
      [
        'keyword',
        csvEscape(keyword),
        '',
        observedAt,
        '',
        '',
        csvEscape(String(volume)),
        '',
        '',
      ].join(','),
    );
  }
  return {
    format: 'csv',
    content: fields.join('\n'),
    source: {
      id: sourceId,
      type: 'third_party',
      methodology: 'Keyword Planner exported average monthly searches',
    },
  };
}

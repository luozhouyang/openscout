import {
  TrendImportKeywordPointSchema,
  TrendImportPeriodPointSchema,
  TrendImportRequestSchema,
  TrendImportSeriesSchema,
  type TrendImportError,
  type TrendImportRequest,
  type TrendImportSeries,
} from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

export interface ParsedTrendImport {
  format: 'json' | 'csv';
  source: TrendImportRequest['source'];
  series: TrendImportSeries[];
  errors: TrendImportError[];
  warnings: string[];
}

type KeywordPoint = {
  observedAt: string;
  searchVolume?: number;
  trendIndex?: number;
};

type PeriodPoint = {
  periodStart: string;
  periodEnd: string;
  value: number;
};

const MAX_POINTS = 20_000;

function invalid(message: string): AppError {
  return new AppError('INVALID_INPUT', message);
}

function normalizeDate(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  const candidate = /^\d{4}-\d{2}-\d{2}$/u.test(trimmed) ? `${trimmed}T00:00:00.000Z` : trimmed;
  const ms = Date.parse(candidate);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

function normalizeMarketId(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed.toUpperCase();
}

function normalizeSource(request: TrendImportRequest): TrendImportRequest['source'] {
  return {
    ...request.source,
    ...(request.source.url === undefined ? {} : { url: sanitizeSourceUrl(request.source.url) }),
  };
}

function parseCsvRows(content: string): string[][] {
  const rows: string[][] = [];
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
    } else if (char !== '\r') cell += char;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((entry) => entry.some((value) => value.trim() !== ''));
}

function parseNumber(raw: string, integer: boolean): number | undefined {
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) return undefined;
  if (integer && !Number.isInteger(value)) return undefined;
  return value;
}

function addSeriesPoint(
  grouped: Map<string, TrendImportSeries>,
  kind: 'keyword' | 'period',
  keyword: string,
  marketId: string | undefined,
  point: KeywordPoint | PeriodPoint,
): void {
  const key = `${kind}\u0000${keyword.toLowerCase()}\u0000${marketId ?? ''}`;
  const existing = grouped.get(key);
  if (existing === undefined) {
    grouped.set(key, {
      kind,
      keyword,
      ...(marketId === undefined ? {} : { marketId }),
      points: [point],
    } as TrendImportSeries);
  } else {
    (existing.points as Array<typeof point>).push(point);
  }
}

export function sanitizeSourceUrl(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  try {
    const url = new URL(raw);
    return `${url.origin}${url.pathname}`;
  } catch {
    return undefined;
  }
}

export function parseTrendImport(raw: unknown): ParsedTrendImport {
  const requestResult = TrendImportRequestSchema.safeParse(raw);
  if (!requestResult.success) {
    throw invalid(
      `Invalid trend import request: ${requestResult.error.issues[0]?.message ?? 'invalid input'}`,
    );
  }
  const request = requestResult.data;
  const source = normalizeSource(request);
  if (request.format === 'json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(request.content);
    } catch {
      throw invalid('Invalid JSON trend import file');
    }
    const root =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)
        : undefined;
    if (root?.['version'] !== 1 || !Array.isArray(root['series'])) {
      throw invalid('Trend import JSON must contain version: 1 and a series array');
    }
    if (root['series'].length > 500) throw invalid('Trend import supports at most 500 series');
    const errors: TrendImportError[] = [];
    const series: TrendImportSeries[] = [];
    let totalPoints = 0;
    for (let seriesIndex = 0; seriesIndex < root['series'].length; seriesIndex += 1) {
      const rawSeries = root['series'][seriesIndex];
      const result = TrendImportSeriesSchema.safeParse(rawSeries);
      if (!result.success) {
        errors.push({
          seriesIndex,
          field: String(result.error.issues[0]?.path.join('.') ?? 'series'),
          message: result.error.issues[0]?.message ?? 'invalid series',
        });
        continue;
      }
      const marketId = normalizeMarketId(result.data.marketId);
      const validPoints: Array<KeywordPoint | PeriodPoint> = [];
      for (let pointIndex = 0; pointIndex < result.data.points.length; pointIndex += 1) {
        const point = result.data.points[pointIndex]!;
        if (result.data.kind === 'keyword') {
          const checked = TrendImportKeywordPointSchema.safeParse(point);
          if (checked.success) {
            validPoints.push({
              observedAt: normalizeDate(checked.data.observedAt) ?? checked.data.observedAt,
              ...(checked.data.searchVolume === undefined
                ? {}
                : { searchVolume: checked.data.searchVolume }),
              ...(checked.data.trendIndex === undefined
                ? {}
                : { trendIndex: checked.data.trendIndex }),
            });
          } else {
            errors.push({
              seriesIndex,
              field: `points.${pointIndex}`,
              message: checked.error.issues[0]?.message ?? 'invalid point',
            });
          }
        } else {
          const checked = TrendImportPeriodPointSchema.safeParse(point);
          if (checked.success) {
            const periodStart = normalizeDate(checked.data.periodStart);
            const periodEnd = normalizeDate(checked.data.periodEnd);
            if (periodStart === undefined || periodEnd === undefined || periodStart > periodEnd) {
              errors.push({
                seriesIndex,
                field: `points.${pointIndex}`,
                message: 'invalid period range',
              });
            } else validPoints.push({ ...checked.data, periodStart, periodEnd });
          } else {
            errors.push({
              seriesIndex,
              field: `points.${pointIndex}`,
              message: checked.error.issues[0]?.message ?? 'invalid point',
            });
          }
        }
      }
      if (validPoints.length === 0) continue;
      series.push({
        ...result.data,
        ...(marketId === undefined ? {} : { marketId }),
        points: validPoints,
      } as TrendImportSeries);
      totalPoints += validPoints.length;
    }
    if (totalPoints > MAX_POINTS) throw invalid('Trend import supports at most 20000 points');
    return { format: 'json', source, series, errors, warnings: [] };
  }

  const rows = parseCsvRows(request.content);
  if (rows.length === 0) throw invalid('CSV trend import is empty');
  const header = rows[0]!.map((column) => column.trim());
  const required = [
    'kind',
    'keyword',
    'observedAt',
    'periodStart',
    'periodEnd',
    'searchVolume',
    'trendIndex',
    'value',
  ];
  for (const column of required) {
    if (!header.includes(column))
      throw invalid(`CSV trend import is missing required column: ${column}`);
  }
  if (rows.length - 1 > MAX_POINTS) throw invalid('Trend import supports at most 20000 points');
  const indexOf = (name: string): number => header.indexOf(name);
  const cell = (row: string[], name: string): string => row[indexOf(name)]?.trim() ?? '';
  const grouped = new Map<string, TrendImportSeries>();
  const errors: TrendImportError[] = [];
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]!;
    const line = rowIndex + 1;
    const kind = cell(row, 'kind');
    const keyword = cell(row, 'keyword');
    const marketRaw = cell(row, 'market');
    if ((kind !== 'keyword' && kind !== 'period') || keyword === '') {
      errors.push({
        row: line,
        field: kind === '' ? 'kind' : 'keyword',
        message: 'kind must be keyword|period and keyword is required',
      });
      continue;
    }
    const marketId = normalizeMarketId(marketRaw);
    if (kind === 'keyword') {
      const observedAt = normalizeDate(cell(row, 'observedAt'));
      const searchRaw = cell(row, 'searchVolume');
      const trendRaw = cell(row, 'trendIndex');
      const searchVolume = searchRaw === '' ? undefined : parseNumber(searchRaw, true);
      const trendIndex = trendRaw === '' ? undefined : parseNumber(trendRaw, false);
      if (observedAt === undefined) {
        errors.push({ row: line, field: 'observedAt', message: 'invalid observedAt' });
        continue;
      }
      if (searchRaw !== '' && searchVolume === undefined) {
        errors.push({ row: line, field: 'searchVolume', message: 'invalid searchVolume' });
        continue;
      }
      if (trendRaw !== '' && trendIndex === undefined) {
        errors.push({ row: line, field: 'trendIndex', message: 'invalid trendIndex' });
        continue;
      }
      if (searchVolume === undefined && trendIndex === undefined) {
        errors.push({
          row: line,
          field: 'value',
          message: 'searchVolume or trendIndex is required',
        });
        continue;
      }
      addSeriesPoint(grouped, 'keyword', keyword, marketId, {
        observedAt,
        ...(searchVolume === undefined ? {} : { searchVolume }),
        ...(trendIndex === undefined ? {} : { trendIndex }),
      });
    } else {
      const periodStart = normalizeDate(cell(row, 'periodStart'));
      const periodEnd = normalizeDate(cell(row, 'periodEnd'));
      const rawValue = cell(row, 'value');
      const value = parseNumber(rawValue, false);
      if (periodStart === undefined) {
        errors.push({ row: line, field: 'periodStart', message: 'invalid periodStart' });
        continue;
      }
      if (periodEnd === undefined) {
        errors.push({ row: line, field: 'periodEnd', message: 'invalid periodEnd' });
        continue;
      }
      if (periodStart > periodEnd) {
        errors.push({
          row: line,
          field: 'periodStart',
          message: 'periodStart must not be after periodEnd',
        });
        continue;
      }
      if (value === undefined) {
        errors.push({ row: line, field: 'value', message: 'invalid value' });
        continue;
      }
      addSeriesPoint(grouped, 'period', keyword, marketId, { periodStart, periodEnd, value });
    }
  }
  return { format: 'csv', source, series: [...grouped.values()], errors, warnings: [] };
}

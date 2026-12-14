export type ImportCoverage = 'complete' | 'limited';

export type SemrushImportResult = {
  sourceFile: string;
  format: 'csv' | 'xlsx';
  periods: Array<{
    period: string;
    domain: string;
    database: string;
    coverage: ImportCoverage;
    rowCount: number;
    supportedMetrics: string[];
    warnings: string[];
    data: Record<string, unknown>[];
  }>;
  warnings: string[];
};

const aliases: Record<string, string[]> = {
  date: ['date', 'report date', 'report_date', 'period', 'month', 'display date', 'display_date'],
  domain: ['domain', 'target', 'root domain', 'website'],
  database: ['database', 'country', 'market', 'regional database'],
  keyword: ['keyword', 'phrase', 'query', 'search term'],
  position: ['position', 'rank', 'ranking', 'organic position'],
  url: ['url', 'landing page', 'landing_page', 'ranking url'],
  rank: ['semrush rank', 'semrush_rank', 'rank'],
  organic_keywords: ['organic keywords', 'organic_keywords', 'keywords', 'ranking keywords', 'keyword count'],
  organic_traffic: ['organic traffic', 'organic_traffic', 'estimated traffic', 'traffic'],
  organic_traffic_cost: ['organic traffic cost', 'organic_traffic_cost', 'traffic cost', 'organic cost'],
  positions_1_3: ['positions 1-3', 'positions_1_3', 'top 3 keywords', 'keywords top 3'],
  positions_4_10: ['positions 4-10', 'positions_4_10', 'top 10 keywords', 'keywords top 10'],
  positions_11_20: ['positions 11-20', 'positions_11_20'],
  positions_21_30: ['positions 21-30', 'positions_21_30'],
  positions_31_40: ['positions 31-40', 'positions_31_40'],
  positions_41_50: ['positions 41-50', 'positions_41_50'],
  positions_51_60: ['positions 51-60', 'positions_51_60'],
  positions_61_70: ['positions 61-70', 'positions_61_70'],
  positions_71_80: ['positions 71-80', 'positions_71_80'],
  positions_81_90: ['positions 81-90', 'positions_81_90'],
  positions_91_100: ['positions 91-100', 'positions_91_100'],
};

const cleanHeader = (value: string) => value.toLowerCase().trim().replace(/[\uFEFF]/g, '').replace(/[._-]+/g, ' ').replace(/\s+/g, ' ');
const numberValue = (value: unknown) => {
  const text = String(value ?? '').replace(/[%,$\s]/g, '').trim();
  if (!text || /^n\/?a$/i.test(text) || text === '-') return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
};

export function normalizePeriod(value: unknown): string | null {
  const raw = String(value ?? '').trim();
  const iso = raw.match(/^(\d{4})[-/]?(\d{2})(?:[-/]?(\d{2}))?/);
  if (iso) return `${iso[1]}-${iso[2]}`;
  const month = raw.match(/^(January|February|March|April|May|June|July|August|September|October|November|December)[\s,]+(\d{4})$/i);
  if (month) return `${month[2]}-${String(['january','february','march','april','may','june','july','august','september','october','november','december'].indexOf(month[1].toLowerCase()) + 1).padStart(2, '0')}`;
  const numeric = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (numeric) return `${numeric[3]}-${numeric[1].padStart(2, '0')}`;
  return null;
}

function splitDelimited(text: string): string[][] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim());
  if (!lines.length) return [];
  const delimiter = ['\t', ',', ';', '|'].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
  return lines.map(line => {
    const values: string[] = []; let current = ''; let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const character = line[i];
      if (character === '"' && line[i + 1] === '"' && quoted) { current += '"'; i += 1; continue; }
      if (character === '"') { quoted = !quoted; continue; }
      if (character === delimiter && !quoted) { values.push(current.trim()); current = ''; } else current += character;
    }
    values.push(current.trim());
    return values;
  });
}

export function parseSemrushDelimited(text: string): Record<string, unknown>[] {
  const rows = splitDelimited(text);
  if (rows.length < 2) return [];
  const headers = rows[0].map(cleanHeader);
  return rows.slice(1).map(values => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ''])));
}

function findColumn(headers: string[], keys: string[]) {
  return headers.find(header => keys.includes(header) || keys.includes(cleanHeader(header)));
}

function canonicalRows(input: Record<string, unknown>[]) {
  const headers = [...new Set(input.flatMap(row => Object.keys(row)))];
  const columns = Object.fromEntries(Object.entries(aliases).map(([key, names]) => [key, findColumn(headers, names)]));
  const rows = input.map(row => Object.fromEntries(Object.entries(columns).filter(([, column]) => column && row[column!] !== '').map(([key, column]) => [key, row[column!]])));
  return { headers, columns, rows };
}

export function convertSemrushRows(input: Record<string, unknown>[], options: { sourceFile: string; format: 'csv' | 'xlsx'; domain?: string; database?: string }): SemrushImportResult {
  const { columns, rows } = canonicalRows(input);
  const warnings: string[] = [];
  const hasKeywordPositions = Boolean(columns.keyword && columns.position);
  const hasTrendMetrics = Boolean(columns.date && (columns.organic_keywords || columns.organic_traffic || columns.rank || columns.organic_traffic_cost));
  if (!columns.date) warnings.push('No reporting date column was detected. Rows cannot be converted into monthly snapshots.');
  if (!hasKeywordPositions && !hasTrendMetrics) warnings.push('No supported keyword-position, ranking-distribution or historical trend columns were detected.');
  const grouped = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) {
    const period = normalizePeriod(row.date);
    if (period) grouped.set(period, [...(grouped.get(period) ?? []), row]);
  }
  const periods = [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([period, periodRows]) => {
    const first = periodRows[0];
    const data: Record<string, unknown> = { date: period };
    const supportedMetrics: string[] = [];
    const periodWarnings: string[] = [];
    const sourceDomain = String(first.domain ?? options.domain ?? '').trim();
    const database = String(first.database ?? options.database ?? '').trim();
    if (!sourceDomain) periodWarnings.push('Domain is missing; provide SEMRUSH_DOMAIN or include a domain column.');
    if (!database) periodWarnings.push('Database is missing; provide SEMRUSH_DATABASE or include a database column.');
    for (const key of ['rank', 'organic_keywords', 'organic_traffic', 'organic_traffic_cost', 'positions_1_3', 'positions_4_10', 'positions_11_20', 'positions_21_30', 'positions_31_40', 'positions_41_50', 'positions_51_60', 'positions_61_70', 'positions_71_80', 'positions_81_90', 'positions_91_100']) {
      const value = numberValue(first[key]);
      if (value !== null) { data[key] = value; supportedMetrics.push(key); }
    }
    if (hasKeywordPositions) {
      const positions = periodRows.map(row => numberValue(row.position)).filter((value): value is number => value !== null && value > 0);
      if (!positions.length) periodWarnings.push('Position column was detected but contained no numeric positions.');
      else {
        data.organic_keywords = positions.length;
        data.avg_position = positions.reduce((sum, value) => sum + value, 0) / positions.length;
        data.positions_1_3 = positions.filter(value => value <= 3).length;
        data.positions_4_10 = positions.filter(value => value >= 4 && value <= 10).length;
        data.positions_11_20 = positions.filter(value => value >= 11 && value <= 20).length;
        data.positions_21_30 = positions.filter(value => value >= 21 && value <= 30).length;
        data.positions_31_40 = positions.filter(value => value >= 31 && value <= 40).length;
        data.positions_41_50 = positions.filter(value => value >= 41 && value <= 50).length;
        data.positions_51_60 = positions.filter(value => value >= 51 && value <= 60).length;
        data.positions_61_70 = positions.filter(value => value >= 61 && value <= 70).length;
        data.positions_71_80 = positions.filter(value => value >= 71 && value <= 80).length;
        data.positions_81_90 = positions.filter(value => value >= 81 && value <= 90).length;
        data.positions_91_100 = positions.filter(value => value >= 91 && value <= 100).length;
        supportedMetrics.push('avg_position', 'ranking_distribution');
      }
    }
    if (!supportedMetrics.length) periodWarnings.push('No supported numeric metrics were found for this period.');
    const coverage: ImportCoverage = hasKeywordPositions ? 'complete' : 'limited';
    if (coverage === 'limited') periodWarnings.push('Limited export: individual keyword positions were not supplied; ranking distributions and average position were not calculated.');
    return { period, domain: sourceDomain, database, coverage, rowCount: periodRows.length, supportedMetrics: [...new Set(supportedMetrics)], warnings: periodWarnings, data: [data] };
  });
  if (!periods.length && columns.date) warnings.push('No valid YYYY-MM, YYYY-MM-DD or Month YYYY reporting dates were found.');
  return { sourceFile: options.sourceFile, format: options.format, periods, warnings };
}

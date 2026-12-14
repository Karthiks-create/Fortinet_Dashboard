import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
import fs from 'node:fs/promises';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { convertSemrushRows, parseSemrushDelimited } from '../lib/semrush-import';
import { writeSnapshot } from '../lib/semrush-snapshots';

const importDirectory = path.join(process.cwd(), 'data', 'imports', 'semrush');
const domain = process.env.SEMRUSH_DOMAIN ?? '';
const database = process.env.SEMRUSH_DATABASE ?? 'us';

async function filesToImport() {
  const explicit = process.argv.find(value => value.startsWith('--file='))?.slice(7);
  if (explicit) return [path.resolve(explicit)];
  await fs.mkdir(importDirectory, { recursive: true });
  return (await fs.readdir(importDirectory)).filter(name => /\.(csv|xlsx|xls)$/i.test(name)).map(name => path.join(importDirectory, name));
}

async function readRows(file: string) {
  const extension = path.extname(file).toLowerCase();
  if (extension === '.csv') return { format: 'csv' as const, rows: parseSemrushDelimited(await fs.readFile(file, 'utf8')) };
  const workbook = XLSX.read(await fs.readFile(file), { type: 'buffer', cellDates: true, raw: false });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error(`No worksheet found in ${path.basename(file)}.`);
  return { format: 'xlsx' as const, rows: XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' }) };
}

async function main() {
  const files = await filesToImport();
  if (!files.length) { console.log(`No CSV or Excel files found in ${importDirectory}`); return; }
  const dryRun = process.argv.includes('--dry-run');
  const output: unknown[] = [];
  for (const file of files) {
    const parsed = await readRows(file);
    const result = convertSemrushRows(parsed.rows, { sourceFile: path.basename(file), format: parsed.format, domain, database });
    const written: string[] = [];
    if (!dryRun) for (const period of result.periods) {
      if (!period.domain || !period.database || !period.data.length || !period.supportedMetrics.length) continue;
      await writeSnapshot({ client: 'fortinet', domain: period.domain, database: period.database, snapshotType: 'historical', reportingPeriod: period.period, period: period.period, sourcePeriod: period.period, retrievedAt: new Date().toISOString(), reportType: 'manual_import', coverage: period.coverage, rowCount: period.data.length, apiUnits: null, data: period.data });
      written.push(`data/fortinet/semrush/${period.period}.json`);
    }
    output.push({ ...result, written });
  }
  console.log(JSON.stringify({ importDirectory, dryRun, files: output }, null, 2));
}

void main().catch(error => { console.error(error instanceof Error ? error.message : 'Semrush import failed'); process.exitCode = 1; });

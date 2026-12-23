/**
 * Records raw GSC Search Analytics rows to a local, gitignored fixture so tests can
 * replay real data offline. Free: GSC only, no Claude request, no Semrush units.
 * Usage: npx tsx scripts/record-gsc-fixture.ts <dimension> <start> <end> <output.json.gz>
 */
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
for (const line of fs.readFileSync('.env.local', 'utf8').split(/\r?\n/)) { const m = line.match(/^([A-Z0-9_]+)=(.*)$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^"|"$/g, ''); }

async function main() {
  const [dimension = 'query', start = '2026-09-01', end = '2026-11-30', output = 'data/anthropic/live-test/run5/gsc-query-2026-09-01-2026-11-30.json.gz'] = process.argv.slice(2);
  const { getGoogleAccessToken } = await import('../lib/connectors/google-auth');
  const site = process.env.GSC_SITE_URL; if (!site) throw new Error('GSC_SITE_URL is not configured.');
  const token = await getGoogleAccessToken(['https://www.googleapis.com/auth/webmasters.readonly']);
  const rows: unknown[] = []; let requests = 0;
  for (let page = 0; page < 20; page += 1) {
    requests += 1;
    const response = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ startDate: start, endDate: end, type: 'web', dataState: 'final', dimensions: [dimension], rowLimit: 25000, startRow: page * 25000 }) });
    if (!response.ok) throw new Error(`GSC ${response.status}`);
    const batch = ((await response.json()) as { rows?: unknown[] }).rows ?? [];
    rows.push(...batch);
    if (batch.length < 25000) break;
  }
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, gzipSync(JSON.stringify({ dimension, start, end, recordedAt: new Date().toISOString(), requests, rows })));
  console.log(JSON.stringify({ dimension, start, end, requests, rows: rows.length, output }));
}
main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });

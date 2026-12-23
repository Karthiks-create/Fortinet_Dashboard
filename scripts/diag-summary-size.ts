/**
 * Diagnostic (no Claude call): runs a GSC tool against live GSC with the
 * server's credentials and reports the size of the summary Claude would read.
 * Usage: npx tsx scripts/diag-summary-size.ts <tool> '<json input>' [start] [end]
 */
import fs from 'node:fs';
for (const line of fs.readFileSync('.env.local', 'utf8').split(/\r?\n/)) { const m = line.match(/^([A-Z0-9_]+)=(.*)$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^"|"$/g, ''); }
const CHARS_PER_TOKEN = 3.19; // calibrated on the live November round (5,084 tokens)
async function main() {
  const { GscToolSession } = await import('../lib/gsc-ai-tools');
  const [tool, input = '{}', start = '2026-11-01', end = '2026-11-30'] = process.argv.slice(2);
  const session = new GscToolSession({ start, end }, 'diagnostic');
  const outcome = await session.execute(tool, JSON.parse(input));
  const json = JSON.stringify(outcome.summary);
  const parts = Object.fromEntries(Object.entries(outcome.summary).map(([k, v]) => [k, JSON.stringify(v).length]));
  console.log(JSON.stringify({ tool, gscRequests: outcome.gscRequests, rows: outcome.recordsRetrieved, truncated: outcome.truncated, summaryChars: json.length, estTokens: Math.round(json.length / CHARS_PER_TOKEN), nonAscii: (json.match(/[^\x00-\x7f]/g) || []).length, parts }, null, 1));
}
main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exit(1); });

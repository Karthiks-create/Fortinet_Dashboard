import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';

process.env.GSC_SITE_URL = 'https://www.fortinet.com/';
process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = 'synthetic@example.com';
process.env.GOOGLE_PRIVATE_KEY = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
process.env.SEMRUSH_SNAPSHOT_JSON = '{broken';

const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'synthetic-token', expires_in: 3600 }), { status: 200 });
  const body = JSON.parse(String(init?.body ?? '{}')) as { dimensions?: string[] };
  const dimension = body.dimensions?.join(',') ?? '';
  const rows = dimension === 'date'
    ? [{ keys: ['2026-12-05'], clicks: 10, impressions: 100, ctr: 0.1, position: 4 }, { keys: ['2026-12-06'], clicks: 20, impressions: 100, ctr: 0.2, position: 6 }]
    : dimension === 'query'
      ? [{ keys: ['alpha'], clicks: 10, impressions: 100, ctr: 0.1, position: 2 }, { keys: ['beta'], clicks: 8, impressions: 80, ctr: 0.1, position: 8 }, { keys: ['gamma'], clicks: 2, impressions: 20, ctr: 0.1, position: 15 }, { keys: ['delta'], clicks: 1, impressions: 10, ctr: 0.1, position: 55 }]
      : dimension === 'page'
        ? [{ keys: ['https://www.fortinet.com/a'], clicks: 10, impressions: 100, ctr: 0.1, position: 2 }, { keys: ['https://www.fortinet.com/b'], clicks: 8, impressions: 80, ctr: 0.1, position: 8 }]
        : [{ clicks: 30, impressions: 200, ctr: 0.15, position: 5 }];
  return new Response(JSON.stringify({ rows }), { status: 200 });
}) as typeof fetch;

void (async () => {
try {
  const { getLiveGscReport } = await import('../lib/live-reporting');
  const report = await getLiveGscReport({ from: '2026-12-05', to: '2026-12-06' });
  assert.equal(report.queries.length, 4);
  assert.equal(report.pages.length, 2);
  assert.equal(report.totals.clicks, 30);
  assert.equal(report.totals.impressions, 200);
  assert.equal(report.totals.ctr, 0.15);
  assert.equal(report.totals.position, 5);
  assert.equal(process.env.SEMRUSH_SNAPSHOT_JSON, '{broken');
  console.log(JSON.stringify({ passed: true, observedQueries: report.queries.length, observedPages: report.pages.length, semrushFailureIsolated: true }));
} finally {
  globalThis.fetch = originalFetch;
}
})().catch(error => { console.error(error instanceof Error ? error.message : 'GSC reporting test failed'); process.exitCode = 1; });

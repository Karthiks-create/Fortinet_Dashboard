/** GA4 connection, reports and cache against a local stand-in. Offline; no credentials needed. */
import assert from 'node:assert/strict';
import { Ga4Error, ga4Quota, resetGa4Client, runGa4Reports } from '../lib/ga4/client';
import { comparisonRange, intervals, matchingInterval, propertyToday, settledThrough, shiftDays, validateRange } from '../lib/ga4/periods';
import { aiPlatform, buildGa4Report, type Ga4ReportQuery } from '../lib/ga4/reports';
import { ga4Report } from '../lib/ga4/service';
import { ga4ReportsEnabled } from '../lib/provider-access';
import { startFakeGa4 } from './fake-ga4';
import { startFakeUpstash } from './fake-upstash';

const environment = process.env as Record<string, string | undefined>;
let passed = 0; let failures = 0;
async function test(name: string, fn: () => Promise<void> | void) { try { await fn(); passed += 1; console.log(`  ok   ${name}`); } catch (error) { failures += 1; console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.stack : error}`); } }
const nov = { start: '2026-11-01', end: '2026-11-30' };
const query = (extra: Partial<Ga4ReportQuery> = {}): Ga4ReportQuery => ({ report: 'organic', range: nov, grain: 'Weekly', compare: 'previous', filters: {}, ...extra });
const simple = { dateRanges: [{ startDate: '2026-11-01', endDate: '2026-11-02' }], metrics: ['sessions'] };
const kind = (wanted: string) => (error: unknown) => error instanceof Ga4Error && error.kind === wanted;

async function main() {
  const fake = await startFakeGa4();
  Object.assign(environment, { GA4_CLIENT_ID: 'client-id-value', GA4_CLIENT_SECRET: 'client-secret-value', GA4_REFRESH_TOKEN: 'refresh-token-value', GA4_PROPERTY_ID: '1', GA4_TEST_BASE_URL: fake.url }); delete environment.VERCEL; delete environment.SHARED_STORAGE;
  const reset = () => { resetGa4Client(); Object.assign(fake, { tokens: 0, batches: 0, requests: [], peak: 0, intercept: undefined, quotaLeft: 190_000, tokenLifetime: 3600, delayMs: 0 }); };
  const clearReports = () => { (globalThis as unknown as { __boundedStores?: Map<string, { clear?: () => void }> }).__boundedStores?.get('ga4-reports')?.clear?.(); };

  await test('Token: requested once for parallel requests, reused, renewed before it expires', async () => {
    reset(); fake.delayMs = 30; await Promise.all(Array.from({ length: 6 }, () => runGa4Reports([simple]))); assert.equal(fake.tokens, 1); assert(fake.peak <= 4, `at most four requests at once (${fake.peak})`);
    reset(); fake.tokenLifetime = 30; await runGa4Reports([simple]); await runGa4Reports([simple]); assert.equal(fake.tokens, 2);
  });
  await test('Token: one renewal when Google rejects it, then success', async () => { reset(); fake.intercept = (what, count) => what === 'report' && count === 1 ? { status: 401, body: { error: { status: 'UNAUTHENTICATED' } } } : undefined; assert.equal((await runGa4Reports([simple]))[0].rows.length, 1); assert.equal(fake.tokens, 2); });
  await test('Expired or revoked access: clear message, not repeated, nothing secret in it', async () => {
    reset(); fake.intercept = what => what === 'token' ? { status: 400, body: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } } : undefined;
    await assert.rejects(runGa4Reports([simple]), (error: Ga4Error) => { assert.equal(error.kind, 'authorization'); assert(!/refresh-token-value|client-secret-value|access-/.test(`${error.message}${error.detail}${error.stack}`)); return true; }); assert.equal(fake.tokens, 1); assert.equal(fake.batches, 0);
    reset(); fake.intercept = what => what === 'report' ? { status: 403, body: { error: { status: 'PERMISSION_DENIED' } } } : undefined; await assert.rejects(runGa4Reports([simple]), kind('authorization')); assert.equal(fake.batches, 1);
  });
  await test('Connection failures are repeated a little, limits are not', async () => {
    reset(); fake.intercept = (what, count) => what === 'report' && count < 3 ? 'drop' : undefined; await runGa4Reports([simple]); assert.equal(fake.batches, 3);
    reset(); fake.intercept = what => what === 'report' ? { status: 429, body: { error: { status: 'RESOURCE_EXHAUSTED' } } } : undefined; await assert.rejects(runGa4Reports([simple]), kind('quota')); assert.equal(fake.batches, 1);
  });
  await test('Quota reserve: stops before Google does', async () => { reset(); fake.quotaLeft = 9_000; await runGa4Reports([simple]); assert(ga4Quota()); await assert.rejects(runGa4Reports([simple]), kind('quota')); assert.equal(fake.batches, 1); });
  await test('Not configured: refused without a request', async () => { reset(); const secret = environment.GA4_REFRESH_TOKEN; delete environment.GA4_REFRESH_TOKEN; try { await assert.rejects(runGa4Reports([simple]), kind('configuration')); assert.equal(fake.tokens, 0); environment.GA4_REPORTS_ENABLED = 'true'; assert.equal(ga4ReportsEnabled(), false); } finally { environment.GA4_REFRESH_TOKEN = secret; delete environment.GA4_REPORTS_ENABLED; } });
  await test('Credentials cannot be sent to another address', async () => { const { default: fs } = await import('node:fs'); const source = fs.readFileSync('lib/ga4/client.ts', 'utf8'); assert(source.includes('127\\.0\\.0\\.1') && source.includes('!process.env.VERCEL')); });
  await test('Pagination: every page is read; a limit is reported', async () => {
    reset(); let calls = 0; const rows = (from: number, count: number) => Array.from({ length: count }, (_, index) => ({ dimensionValues: [{ value: `p${from + index}` }], metricValues: [{ value: '1' }] }));
    fake.intercept = what => { if (what === 'token') return undefined; calls += 1; return { status: 200, body: { reports: [{ rowCount: 25_000, rows: calls === 1 ? rows(0, 10_000) : calls === 2 ? rows(10_000, 10_000) : rows(20_000, 5000) }] } }; };
    const [all] = await runGa4Reports([{ ...simple, dimensions: ['pagePath'], maxRows: 50_000 }]); assert.equal(all.rows.length, 25_000); assert.equal(new Set(all.rows.map(row => row.dimensions[0])).size, 25_000); assert.equal(all.truncated, false);
    calls = 0; const [cut] = await runGa4Reports([{ ...simple, dimensions: ['pagePath'], maxRows: 5000 }]); assert.equal(cut.rows.length, 5000); assert.equal(cut.truncated, true);
  });

  await test('Periods: property time zone, limits, month and year comparison, intervals', () => {
    assert.equal(propertyToday(new Date('2026-12-23T05:00:00Z')), '2026-12-22'); assert.equal(propertyToday(new Date('2026-12-23T09:00:00Z')), '2026-12-23');
    assert.equal(validateRange(nov), null); for (const range of [{ start: '2026-11-31', end: '2026-12-01' }, { start: '2026-11-10', end: '2026-11-01' }, { start: '2020-01-01', end: '2026-01-01' }, { start: '2026-11-01', end: shiftDays(propertyToday(), 1) }]) assert(validateRange(range), JSON.stringify(range));
    assert.deepEqual(comparisonRange(nov, 'previous'), { start: '2026-10-01', end: '2026-10-31' }); assert.deepEqual(comparisonRange(nov, 'year'), { start: '2025-11-01', end: '2025-11-30' }); assert.deepEqual(comparisonRange({ start: '2024-02-01', end: '2024-02-29' }, 'year'), { start: '2023-02-01', end: '2023-02-28' }); assert.deepEqual(comparisonRange({ start: '2026-11-10', end: '2026-11-16' }, 'previous'), { start: '2026-11-03', end: '2026-11-09' });
    assert.equal(intervals(nov, 'Daily').length, 30); const weeks = intervals(nov, 'Weekly'); assert.deepEqual(weeks[0], { start: '2026-11-01', end: '2026-11-01' }); assert.deepEqual(weeks[1], { start: '2026-11-02', end: '2026-11-08' }); assert.equal(intervals({ start: '2025-10-01', end: '2026-09-30' }, 'Quarterly').length, 4); assert.equal(intervals({ start: '2025-01-01', end: '2026-11-30' }, 'Yearly').length, 2);
    assert(matchingInterval(weeks[1], nov, comparisonRange(nov, 'previous')));
  });
  await test('Report: totals come from requests without a breakdown; weeks are asked for one by one', async () => {
    reset(); const report = await buildGa4Report(query()); const totals = fake.requests.filter(item => !item.dimensions?.length && item.dateRanges.some(range => range.name === 'now')); assert.equal(totals.length, 5, 'the channel, all channels and three sections');
    const days = await runGa4Reports([{ dateRanges: [{ startDate: nov.start, endDate: nov.end }], metrics: ['sessions'], filter: { filter: { fieldName: 'sessionDefaultChannelGroup', stringFilter: { matchType: 'EXACT', value: 'Organic Search' } } } }]); assert.equal(report.totals[1], days[0].rows[0].metrics[0]);
    assert.equal(report.now.length, intervals(nov, 'Weekly').length); assert.equal(report.before.length, report.now.length); assert.equal(report.previousLabel, 'October 2026'); assert(Math.abs(report.totals[8]! - 29) < 1e-9, 'rates in percent');
    const wide = fake.requests.filter(item => !JSON.stringify(item.dimensionFilter ?? '').includes('Organic Search')); assert(wide.length > 0 && wide.every(item => !item.dimensions?.length || item.metrics.length === 1), 'only the overall sessions are asked for without the channel');
  });
  await test('Report: landing pages and session-start pages stay separate; sessions without a page come last, with a neutral note', async () => {
    reset(); const report = await buildGa4Report(query()); const landing = report.tables.find(item => item.tab === 'Landing pages')!; const started = report.tables.find(item => item.tab === 'Session-start pages')!;
    assert.notEqual(landing.rows[0].name, 'Page not recorded'); assert.equal(landing.rows.at(-1)!.name, 'Page not recorded'); assert(landing.rows.at(-1)!.values[0]! > landing.rows[0].values[0]!, 'their sessions stay in the table'); assert(!JSON.stringify(report.tables).includes('(not set)')); assert.equal(started.metrics.length, 2, 'only sessions and users are valid per session_start'); assert(/^Landing pages are available for 20% of these sessions\./.test(landing.note!)); assert.equal(started.note, undefined); assert(report.flags!.includes('No landing page for 80% of sessions'), 'kept for the server log'); assert.equal(report.shareUnit, 'Sessions');
  });
  await test('Report: AI Assistant channel by platform; other AI sources separate and not added', async () => {
    reset(); const report = await buildGa4Report(query({ report: 'llm' })); const platforms = report.tables[0]; assert.deepEqual(platforms.rows.map(row => row.name), ['ChatGPT', 'Google Gemini', 'Perplexity', 'Microsoft Copilot', 'Claude']); assert(!platforms.metrics.some(item => /user/i.test(item.label)), 'users are not summed');
    const outside = report.tables.find(item => item.tab === 'AI sources in other channels')!; assert(outside.rows.every(row => row.note === 'Referral')); const total = platforms.rows.reduce((sum, row) => sum + row.values[0]!, 0); assert(Math.abs(total - report.totals[0]!) <= 5);
    assert.equal(aiPlatform('chatgpt.com / referral'), 'ChatGPT'); for (const name of ['bardoc.co.uk / referral', 'capgemini.sharepoint.com / referral', 'wbtxa.gemini.oneoffice.jp / referral', 'google / organic']) assert.equal(aiPlatform(name), null, name);
  });
  await test('Report: zero key events are explained; downloads and chats are activity', async () => { reset(); const report = await buildGa4Report(query({ report: 'conversion', compare: 'year' })); assert.equal(report.totals[0], 0); assert(report.totals[2]! > 0 && report.totals[3]! > 0); assert(report.notices.some(text => /^Key events are the events marked as conversions in GA4\. This period has none\.$/.test(text)) && report.notices.some(text => /tracked as activity, not as conversions/.test(text)) && report.flags!.includes('No key events recorded')); assert.equal(report.previousLabel, 'November 2025'); });
  await test('Channel reports: every request, comparison and table is limited to one channel, whatever filter is sent', async () => {
    for (const [id, channel] of [['organic', 'Organic Search'], ['direct', 'Direct'], ['llm', 'AI Assistant']] as const) for (const grain of ['Daily', 'Weekly', 'Quarterly'] as const) {
      reset(); const report = await buildGa4Report(query({ report: id, grain, filters: { channel: 'Referral', country: 'India' } })); const outside = fake.requests.filter(item => JSON.stringify(item.dimensionFilter).includes('notExpression')); assert.equal(outside.length, id === 'llm' ? 1 : 0); const overall = fake.requests.filter(item => !JSON.stringify(item.dimensionFilter).includes('sessionDefaultChannelGroup')); assert.equal(overall.length > 0, id !== 'llm', 'only the overall sessions are asked for without a channel'); assert(overall.every(item => item.metrics.length === 1 && item.metrics[0].name === 'sessions'));
      for (const item of fake.requests.filter(entry => !outside.includes(entry) && !overall.includes(entry))) { const text = JSON.stringify(item.dimensionFilter); assert(text.includes(`"fieldName":"sessionDefaultChannelGroup","stringFilter":{"matchType":"EXACT","value":"${channel}"`), `${id} ${grain}`); assert(!text.includes('Referral')); }
      assert(fake.requests.length >= 7 && report.disclaimer.includes(`channel: ${channel}`)); assert(!report.tables.some(table => table.tab === 'Channels')); if (id === 'direct') assert(!report.tables.some(table => table.tab === 'Sources'));
    }
  });
  await test('All channels: property totals are asked for without a channel, not added up; page views and channels are included', async () => {
    reset(); const report = await buildGa4Report(query({ report: 'all' })); assert(fake.requests.every(item => !JSON.stringify(item.dimensionFilter ?? '').includes('sessionDefaultChannelGroup'))); assert(fake.requests.some(item => !item.dimensions?.length && item.metrics.some(entry => entry.name === 'screenPageViews')));
    assert.deepEqual(report.metrics.map(item => item.label), ['Sessions', 'Total Users', 'Active Users', 'Engaged Sessions', 'Engagement Rate', 'Page Views']); assert.equal(report.totals.length, 6); assert(report.now.every(point => point.values.length === 6)); assert.deepEqual(report.tables.map(table => table.tab), ['Channels', 'Sources', 'Session-start pages', 'Landing pages', 'Devices', 'Countries']); assert(report.notices.some(text => /every channel/.test(text)));
    const organic = await buildGa4Report(query()); assert(organic.totals[1]! < report.totals[0]!); assert.equal(organic.totals[0], report.totals[0]); reset(); const direct = await buildGa4Report(query({ report: 'all', filters: { channel: 'Direct' } })); assert.equal(direct.totals[0], (await buildGa4Report(query({ report: 'direct' }))).totals[1]);
  });
  await test('Filters reach every request, including exclusions', async () => { reset(); const report = await buildGa4Report(query({ filters: { country: 'India', device: 'mobile', page: '/products', excludeChat: true, excludePortal: true } })); for (const item of fake.requests) { const text = JSON.stringify(item.dimensionFilter); for (const part of ['India', 'mobile', '/products', 'fortinet.drift.click', 'partnerportal.fortinet.com', 'notExpression']) assert(text.includes(part), part); } assert(/India.*mobile.*chat window excluded, partner portal excluded/.test(report.disclaimer)); });
  await test('Missing values: an answer without rows is zero sessions and an unknown rate', async () => { reset(); fake.emptyRows = true; try { const report = await buildGa4Report(query({ report: 'llm', filters: { country: 'Nowhere' } })); assert.equal(report.totals[0], 0); assert.equal(report.totals[4], null); assert(report.now.every(point => point.values[0] === 0 && point.values[4] === null)); } finally { fake.emptyRows = false; } });
  await test('Recent days are provisional, older ones are not', async () => { reset(); const today = propertyToday(); const recent = await buildGa4Report(query({ report: 'direct', range: { start: shiftDays(today, -6), end: today }, grain: 'Daily' })); assert(/can still change/.test(recent.notices[0]) && recent.provisional); assert.equal((await buildGa4Report(query())).provisional, undefined); assert(settledThrough() < today); assert(!(await buildGa4Report(query())).notices.some(text => /can still change/.test(text))); });
  await test('Invalid periods are refused before any request', async () => { reset(); await assert.rejects(buildGa4Report(query({ range: { start: '2026-12-01', end: '2026-11-01' } })), RangeError); await assert.rejects(buildGa4Report(query({ range: { start: '2024-06-01', end: '2026-06-01' }, grain: 'Weekly' })), RangeError); assert.equal(fake.batches, 0); });
  await test('Cache: parallel and repeated views use one retrieval; refresh asks again only after a minute', async () => { reset(); clearReports(); fake.delayMs = 20; const [a, b] = await Promise.all([ga4Report(query()), ga4Report(query())]); assert.equal(a, b); const used = fake.batches; assert.equal(a.origin, 'live'); const again = await ga4Report(query()); assert.equal(again.origin, 'cache'); assert.equal(again.fetchedAt, a.fetchedAt, 'a copy keeps the time it was retrieved'); await ga4Report(query(), { refresh: true }); assert.equal(fake.batches, used); a.fetchedAt = new Date(Date.now() - 120_000).toISOString(); await ga4Report(query(), { refresh: true }); assert(fake.batches > used); await ga4Report(query({ filters: { device: 'mobile' } })); });
  await test('Too many requests at once are repeated after a pause; a used-up limit is not', async () => { reset(); clearReports(); fake.intercept = (what, count) => what === 'report' && count === 1 ? { status: 429, body: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Exhausted concurrent requests quota.' } } } : undefined; assert.equal((await runGa4Reports([simple])).length, 1); assert.equal(fake.batches, 2); reset(); fake.intercept = what => what === 'report' ? { status: 429, body: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Exhausted property tokens per day.' } } } : undefined; await assert.rejects(runGa4Reports([simple]), kind('quota')); assert.equal(fake.batches, 1); });
  await test('Cache: failures are not kept', async () => { reset(); fake.intercept = what => what === 'report' ? { status: 429, body: {} } : undefined; const other = query({ filters: { country: 'Canada' } }); await assert.rejects(ga4Report(other), kind('quota')); reset(); assert((await ga4Report(other)).totals[0]! > 0); });
  await test('Cache: shared between servers without tokens or secrets; works when the store fails', async () => {
    const store = await startFakeUpstash(); Object.assign(environment, { SHARED_STORAGE: 'redis', KV_REST_API_URL: store.url, KV_REST_API_TOKEN: store.token });
    try {
      reset(); const wanted = query({ filters: { country: 'Japan' } }); await ga4Report(wanted); const used = fake.batches; const key = [...store.data.keys()].find(item => item.includes('ga4'))!; assert(key && Number.isFinite(store.data.get(key)!.expires), 'expires by itself'); assert(!/refresh-token|client-secret|access-/.test(JSON.stringify([...store.data.values()].map(item => item.value))));
      clearReports(); await ga4Report(wanted); assert.equal(fake.batches, used, 'second server reads the shared copy');
      clearReports(); store.intercept = () => { throw new Error('drop'); }; assert((await ga4Report(wanted)).totals[0]! > 0);
    } finally { delete environment.SHARED_STORAGE; await store.close(); }
  });
  await fake.close(); console.log(`${passed} passed, ${failures} failed`); if (failures) process.exitCode = 1;
}
void main();

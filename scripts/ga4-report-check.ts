import dotenv from 'dotenv';
import { UserRefreshClient } from 'google-auth-library';

/**
 * Compares the dashboard's live GA4 reports with separate requests made through Google's own library.
 * Read-only. Prints whether figures agree, not the figures: npx tsx scripts/ga4-report-check.ts
 */
dotenv.config({ path: '.env.local', quiet: true } as dotenv.DotenvConfigOptions);
process.env.GA4_REPORTS_ENABLED = 'true'; delete process.env.GA4_TEST_BASE_URL; delete process.env.SHARED_STORAGE;

async function main() {
  const { buildGa4Report } = await import('../lib/ga4/reports'); const { comparisonRange, propertyToday, shiftDays, settledThrough } = await import('../lib/ga4/periods'); const { ga4Report } = await import('../lib/ga4/service'); const { ga4Quota } = await import('../lib/ga4/client');
  const google = new UserRefreshClient({ clientId: process.env.GA4_CLIENT_ID, clientSecret: process.env.GA4_CLIENT_SECRET, refreshToken: process.env.GA4_REFRESH_TOKEN });
  // The property answers ten requests at once; the dashboard uses up to four of them.
  let busy = 0; const line: (() => void)[] = []; const limited = async <T,>(work: () => Promise<T>): Promise<T> => { if (busy >= 4) await new Promise<void>(done => line.push(done)); else busy += 1; try { return await work(); } finally { const next = line.shift(); if (next) next(); else busy -= 1; } };
  const ask = async (startDate: string, endDate: string, metrics: string[], filter?: unknown, dimensions: string[] = []) => ((await limited(() => google.request<{ rows?: { dimensionValues?: { value: string }[]; metricValues: { value: string }[] }[] }>({ url: `https://analyticsdata.googleapis.com/v1beta/properties/${process.env.GA4_PROPERTY_ID}:runReport`, method: 'POST', data: { dateRanges: [{ startDate, endDate }], metrics: metrics.map(name => ({ name })), dimensions: dimensions.map(name => ({ name })), ...(filter ? { dimensionFilter: filter } : {}), limit: '10000' } }))).data.rows ?? []).map(row => ({ name: (row.dimensionValues ?? []).map(item => item.value).join('|'), values: row.metricValues.map(item => Number(item.value)) }));
  const is = (fieldName: string, value: string) => ({ filter: { fieldName, stringFilter: { value } } }); const both = (...expressions: unknown[]) => ({ andGroup: { expressions } });
  let failed = 0; const check = (name: string, ok: boolean, note = '') => { if (!ok) failed += 1; console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${note ? ` (${note})` : ''}`); };
  const same = (a: (number | null)[], b: number[], rates: number[] = []) => a.length === b.length && a.every((value, i) => Math.abs((value ?? 0) - b[i] * (rates.includes(i) ? 100 : 1)) < 0.001);
  const TRAFFIC = ['sessions', 'totalUsers', 'activeUsers', 'engagedSessions', 'engagementRate']; const nov = { start: '2026-11-01', end: '2026-11-30' };
  const channels = { organic: 'Organic Search', direct: 'Direct', llm: 'AI Assistant' } as const;

  await Promise.all((['organic', 'direct', 'llm'] as const).map(async report => {
    const filter = is('sessionDefaultChannelGroup', channels[report]);
    const [built, now, before, week, devices] = await Promise.all([buildGa4Report({ report, range: nov, grain: 'Weekly', compare: 'previous', filters: {} }), ask(nov.start, nov.end, TRAFFIC, filter), ask('2026-10-01', '2026-10-31', TRAFFIC, filter), ask('2026-11-09', '2026-11-15', TRAFFIC, filter), ask(nov.start, nov.end, ['sessions'], filter, ['deviceCategory'])]);
    check(`${report}: November totals`, same(built.totals, now[0].values, [4])); check(`${report}: October comparison`, same(built.previous, before[0].values, [4]));
    check(`${report}: week of Nov 9, asked separately`, same(built.now.find(point => point.date === '2026-11-09')!.values, week[0].values, [4]));
    check(`${report}: users of the weeks are not simply added`, built.now.reduce((sum, point) => sum + point.values[1]!, 0) > built.totals[1]!);
    check(`${report}: devices`, devices.every(row => built.tables.find(table => table.tab === 'Devices')!.rows.some(item => item.name.toLowerCase() === row.name && item.values[0] === row.values[0])));
    const started = built.tables.find(table => table.tab === 'Session-start pages')!.rows.reduce((sum, row) => sum + row.values[0]!, 0);
    console.log(`       session-start pages cover ${(started / built.totals[0]! * 100).toFixed(0)}% of sessions; landing-page warning: ${built.notices.some(text => /landing page/.test(text))}; tables: ${built.tables.map(table => table.tab).join(', ')}`);
  }));
  // The property totals: asked for without a channel, never added up from channels.
  const WIDE = [...TRAFFIC, 'screenPageViews'];
  const [whole, wNow, wBefore, wChannels, wCountries, wSources, wLanding] = await Promise.all([buildGa4Report({ report: 'all', range: nov, grain: 'Weekly', compare: 'previous', filters: {} }), ask(nov.start, nov.end, WIDE), ask('2026-10-01', '2026-10-31', WIDE), ...['sessionDefaultChannelGroup', 'country', 'sessionSourceMedium', 'landingPage'].map(name => ask(nov.start, nov.end, ['sessions', 'totalUsers', 'engagedSessions', 'engagementRate'], undefined, [name]))]);
  check('all channels: November totals and page views', same(whole.totals, wNow[0].values, [4])); check('all channels: October comparison', same(whole.previous, wBefore[0].values, [4]));
  for (const [tab, rows] of [['Channels', wChannels], ['Countries', wCountries], ['Sources', wSources], ['Landing pages', wLanding]] as const) { const table = whole.tables.find(item => item.tab === tab)!; const known = new Map(rows.map(row => [row.name || '(not set)', row.values])); const wrong = table.rows.filter(row => !known.has(row.name) || !same(row.values, known.get(row.name)!, [3])).length; check(`all channels: ${tab}`, table.rows.length > 0 && wrong === 0, `${table.rows.length} rows, ${wrong} different`); }
  const [conversion, key, events] = await Promise.all([buildGa4Report({ report: 'conversion', range: nov, grain: 'Monthly', compare: 'year', filters: {} }), ask(nov.start, nov.end, ['keyEvents', 'sessionKeyEventRate']), ask(nov.start, nov.end, ['eventCount'], { filter: { fieldName: 'eventName', inListFilter: { values: ['file_download', 'Chat Started'] } } }, ['eventName'])]);
  check('conversion: key events, downloads, chats', same(conversion.totals, [...(key[0]?.values ?? [0, 0]), events.find(row => row.name === 'file_download')!.values[0], events.find(row => row.name === 'Chat Started')!.values[0]], [1])); check('conversion: zero key events are explained', (key[0]?.values[0] ?? 0) > 0 || conversion.notices.some(text => /does not show that there were no business conversions/.test(text)));
  check('conversion: year-over-year label', conversion.previousLabel === 'November 2025');

  const filtered = await buildGa4Report({ report: 'organic', range: nov, grain: 'Daily', compare: 'year', filters: { country: 'United States', device: 'mobile', excludeChat: true, excludePortal: true } });
  const lastYear = comparisonRange(nov, 'year'); const conditions = both(is('sessionDefaultChannelGroup', 'Organic Search'), is('country', 'United States'), is('deviceCategory', 'mobile'), { notExpression: is('hostName', 'fortinet.drift.click') }, { notExpression: is('hostName', 'partnerportal.fortinet.com') });
  const [fNow, fBefore, day] = await Promise.all([ask(nov.start, nov.end, TRAFFIC, conditions), ask(lastYear.start, lastYear.end, TRAFFIC, conditions), ask('2026-11-17', '2026-11-17', TRAFFIC, conditions)]);
  check('filters combined, and year over year', same(filtered.totals, fNow[0].values, [4]) && same(filtered.previous, fBefore[0].values, [4])); check('daily points', filtered.now.length === 30 && same(filtered.now[16].values, day[0].values, [4]));

  const quarters = await buildGa4Report({ report: 'direct', range: { start: '2025-10-01', end: '2026-09-30' }, grain: 'Quarterly', compare: 'previous', filters: {} });
  const [q] = await ask('2026-01-01', '2026-03-31', TRAFFIC, is('sessionDefaultChannelGroup', 'Direct')); check('quarterly points', quarters.now.length === 4 && same(quarters.now[1].values, q.values, [4]));
  const years = await buildGa4Report({ report: 'direct', range: { start: '2025-01-01', end: '2026-11-30' }, grain: 'Yearly', compare: 'previous', filters: {} }); const [y] = await ask('2025-01-01', '2025-12-31', TRAFFIC, is('sessionDefaultChannelGroup', 'Direct')); check('yearly points', years.now.length === 2 && same(years.now[0].values, y.values, [4]));

  const recent = await buildGa4Report({ report: 'direct', range: { start: shiftDays(propertyToday(), -6), end: propertyToday() }, grain: 'Daily', compare: 'previous', filters: {} });
  check('recent days are marked provisional', recent.notices[0]?.startsWith('Provisional') && !quarters.notices.some(text => /Provisional/.test(text)), `processed through ${settledThrough()}`);
  const started = Date.now(); const query = { report: 'llm' as const, range: nov, grain: 'Weekly' as const, compare: 'previous' as const, filters: {} }; const [a, b] = await Promise.all([ga4Report(query), ga4Report(query)]); const first = Date.now() - started; const again = Date.now(); await ga4Report(query);
  const copy = await ga4Report(query); check('identical requests share one retrieval, then use the cache', a === b && a.origin === 'live' && copy.origin === 'cache' && copy.fetchedAt === a.fetchedAt && Date.now() - again < 20, `${first} ms, then ${Date.now() - again} ms`);
  const quota = ga4Quota()?.value; console.log(`  quota left today: ${quota?.tokensPerDay?.remaining}, this hour: ${quota?.tokensPerHour?.remaining}`);
  console.log(failed ? `${failed} checks failed` : 'All live GA4 checks passed'); if (failed) process.exitCode = 1;
}
main().catch(error => { console.error('Stopped:', error?.detail || (error instanceof Error ? error.message : 'unknown error')); process.exitCode = 1; });

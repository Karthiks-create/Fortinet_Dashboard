import http from 'node:http';

/**
 * Local stand-in for Google's token endpoint and the GA4 Data API, with invented figures.
 * Used by the offline tests and to look at the reports without real client data.
 */
type Body = { dateRanges: { startDate: string; endDate: string; name?: string }[]; dimensions?: { name: string }[]; metrics: { name: string }[]; dimensionFilter?: unknown; limit?: string; offset?: string };
type Reply = { status: number; body: unknown };
export type FakeGa4 = { url: string; /** Sessions of single pages in the first and second period, for joins by address. */ pages?: Record<string, [number, number]>; tokens: number; requests: Body[]; batches: number; peak: number; /** Returns an answer instead of the usual one. */ intercept?: (kind: 'token' | 'report', count: number, authorization: string) => Reply | 'drop' | undefined; quotaLeft: number; tokenLifetime: number; delayMs: number; /** Answers without rows, as GA4 gives when nothing was recorded. */ emptyRows?: boolean; close(): Promise<void> };

const DAY = 86_400_000; const days = (from: string, to: string) => Array.from({ length: Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1 }, (_, index) => new Date(Date.parse(from) + index * DAY).toISOString().slice(0, 10));
const CHANNELS: [string, number][] = [['Organic Search', 0.45], ['Direct', 0.36], ['Referral', 0.1], ['Unassigned', 0.05], ['AI Assistant', 0.04]];
const VALUES: Record<string, [string, number][]> = {
  sessionDefaultChannelGroup: CHANNELS, deviceCategory: [['desktop', 0.71], ['mobile', 0.27], ['tablet', 0.02]], country: [['United States', 0.42], ['India', 0.18], ['United Kingdom', 0.12], ['Germany', 0.1], ['Japan', 0.09], ['Brazil', 0.05], ['Canada', 0.04]],
  landingPage: [['(not set)', 0.8], ['/resources/sample-glossary/sample-term', 0.09], ['/products/sample', 0.07], ['/', 0.04]], pagePath: [['/', 0.4], ['/products/sample', 0.24], ['/resources/sample-glossary/sample-term', 0.2], ['/support/sample', 0.16]],
  eventName: [['session_start', 1], ['page_view', 0.2], ['file_download', 0.03], ['Chat Started', 0.004]], sessionSourceMedium: [['google / organic', 0.9], ['bing / organic', 0.1]],
};
const AI: [string, number][] = [['chatgpt.com / ai-assistant', 0.62], ['gemini.google.com / ai-assistant', 0.14], ['perplexity.ai / ai-assistant', 0.12], ['copilot.com / ai-assistant', 0.08], ['claude.ai / ai-assistant', 0.04]];
const perDay = (date: string) => { const at = Date.parse(date) / DAY; return 1000 + (at % 97) * 3 + (new Date(date).getUTCDay() % 6 === 0 ? -350 : 0) + Math.floor((at - 20000) * 0.8); };
const find = (filter: unknown, field: string): string | undefined => { const text = JSON.stringify(filter ?? null); return new RegExp(`(?<!notExpression":\\{"filter":\\{)"fieldName":"${field}","stringFilter":\\{"matchType":"EXACT","value":"([^"]+)"`).exec(text)?.[1]; };

function report(body: Body) {
  const names = (body.dimensions ?? []).map(item => item.name); const several = body.dateRanges.length > 1; const channel = find(body.dimensionFilter, 'sessionDefaultChannelGroup'); const event = find(body.dimensionFilter, 'eventName'); const country = find(body.dimensionFilter, 'country'); const device = find(body.dimensionFilter, 'deviceCategory');
  const outside = JSON.stringify(body.dimensionFilter ?? '').includes('inListFilter') && names.includes('sessionSourceMedium');
  const share = (list: [string, number][], name?: string) => (name ? list.find(item => item[0] === name)?.[1] ?? 0 : 1); const base = (outside ? 0.006 : share(CHANNELS, channel)) * share(VALUES.country, country) * share(VALUES.deviceCategory, device);
  const metrics = (sessions: number, part: number, name?: string) => body.metrics.map(item => ({ value: String({ sessions: Math.round(sessions * part), totalUsers: Math.round(sessions * part * 0.82), activeUsers: Math.round(sessions * part * 0.8), engagedSessions: Math.round(sessions * part * 0.29), engagementRate: 0.29, screenPageViews: Math.round(sessions * part * 0.6), keyEvents: 0, sessionKeyEventRate: 0, eventCount: Math.round(sessions * part * (event ? share(VALUES.eventName, event) : name && VALUES.eventName.some(([value]) => value === name) ? 1 : 3)) }[item.name] ?? 0) }));
  const rows: { dimensionValues: { value: string }[]; metricValues: { value: string }[] }[] = [];
  body.dateRanges.forEach((range, index) => {
    const label = several ? [{ value: range.name ?? `date_range_${index}` }] : []; const list = days(range.startDate, range.endDate);
    if (names[0] === 'date') { for (const date of list) rows.push({ dimensionValues: [{ value: date.replaceAll('-', '') }, ...label], metricValues: metrics(perDay(date) * base, 1) }); return; }
    const total = list.reduce((sum, date) => sum + perDay(date), 0) * base; let combined: { values: string[]; part: number }[] = [{ values: [], part: 1 }];
    for (const name of names) { const options = name === 'sessionSourceMedium' && (channel === 'AI Assistant' && !outside) ? AI : name === 'sessionSourceMedium' && outside ? [['chatgpt.com / referral', 0.7], ['copilot.microsoft.com / referral', 0.3]] as [string, number][] : name === 'sessionDefaultChannelGroup' && outside ? [['Referral', 1]] as [string, number][] : VALUES[name] ?? [['(not set)', 1]]; combined = combined.flatMap(item => options.map(([value, part]) => ({ values: [...item.values, value], part: item.part * part }))); }
    for (const item of combined) rows.push({ dimensionValues: [...item.values.map(value => ({ value })), ...label], metricValues: metrics(total, item.part, item.values.at(-1)) });
  });
  const offset = Number(body.offset ?? 0); const page = rows.slice(offset, offset + Number(body.limit ?? 10000)); if (several && !names.length) page.reverse(); // GA4 does not promise an order
  return { dimensionHeaders: [...names, ...(several ? ['dateRange'] : [])].map(name => ({ name })), metricHeaders: body.metrics.map(item => ({ name: item.name, type: 'TYPE_INTEGER' })), rows: page, rowCount: rows.length, metadata: { currencyCode: 'USD', timeZone: 'America/Los_Angeles' } };
}

export async function startFakeGa4(port = 0): Promise<FakeGa4> {
  let active = 0;
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []; active += 1; fake.peak = Math.max(fake.peak, active);
    request.on('data', chunk => chunks.push(chunk)).on('end', async () => {
      if (fake.delayMs) await new Promise(resolve => setTimeout(resolve, fake.delayMs));
      active -= 1; const send = (reply: Reply) => { response.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body)); }; const kind = request.url === '/token' ? 'token' : 'report';
      if (kind === 'token') fake.tokens += 1; else fake.batches += 1;
      const special = fake.intercept?.(kind, kind === 'token' ? fake.tokens : fake.batches, request.headers.authorization ?? ''); if (special === 'drop') return request.socket.destroy(); if (special) return send(special);
      if (kind === 'token') return send({ status: 200, body: { access_token: `access-${fake.tokens}`, expires_in: fake.tokenLifetime, token_type: 'Bearer' } });
      const { requests } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { requests: Body[] }; fake.requests.push(...requests);
      const joined = (item: Body, reply: ReturnType<typeof report>) => { if (!fake.pages || item.dimensions?.map(entry => entry.name).join() !== 'pagePath' || item.dateRanges.length !== 2) return reply; const wanted = JSON.stringify(item.dimensionFilter); const rows = Object.entries(fake.pages).filter(([page]) => wanted.includes(`"${page}"`)).flatMap(([page, values]) => values.map((sessions, index) => ({ dimensionValues: [{ value: page }, { value: item.dateRanges[index].name ?? `date_range_${index}` }], metricValues: [{ value: String(sessions) }, { value: '0.4' }] }))); return { ...reply, rows, rowCount: rows.length }; };
      const quota = { tokensPerDay: { consumed: 10, remaining: fake.quotaLeft }, tokensPerHour: { consumed: 10, remaining: 39_000 }, concurrentRequests: { consumed: 0, remaining: 10 } };
      send({ status: 200, body: { reports: requests.map(item => ({ ...joined(item, report(item)), ...(fake.emptyRows ? { rows: undefined, rowCount: undefined } : {}), propertyQuota: quota })) } });
    });
  });
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
  const fake: FakeGa4 = { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, tokens: 0, requests: [], batches: 0, peak: 0, quotaLeft: 190_000, tokenLifetime: 3600, delayMs: 0, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
  return fake;
}
if (/fake-ga4\.ts$/.test(process.argv[1] ?? '')) void startFakeGa4(Number(process.argv[2] ?? 3998)).then(fake => console.log(`Invented GA4 data at ${fake.url}`));

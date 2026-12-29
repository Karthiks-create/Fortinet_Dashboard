/** Invented Semrush data for tests, retrieved "yesterday" so that the retention limit does not apply. Import it before anything else. */
import os from 'node:os'
import path from 'node:path'

for (const name of Object.keys(process.env)) if (/^(?:SEMRUSH_|SHARED_|KV_|UPSTASH_)/.test(name)) delete (process.env as Record<string, string | undefined>)[name]
process.env.APP_DATA_DIR = path.join(os.tmpdir(), 'semrush-fixture-none')
export const RETRIEVED = new Date(Date.now() - 86_400_000).toISOString()
const bands = (value: number) => Object.fromEntries(['1_3', '4_10', '11_20', '21_30', '31_40', '41_50', '51_60', '61_70', '71_80', '81_90', '91_100'].map((name, index) => [`positions_${name}`, String(value + index)]))
export const OVERVIEW = { organic_keywords: '7001', organic_traffic: '3002', organic_cost: '503', rank: '94', ...bands(20) }
const keywords = Array.from({ length: 20 }, (_, index) => ({ keyword: `invented term ${index}`, position: String(index + 1), search_volume: String(1000 - index), traffic: String(40 - index), url: `https://www.fortinet.com/invented/${index}` }))
const pages = Array.from({ length: 20 }, (_, index) => ({ url: `https://www.fortinet.com/p${index}`, number_of_keywords: String(90 - index), traffic: String(700 - index), traffic_share: '1.5' }))
const datasets = [{ report: 'domain_organic_organic', rows: Array.from({ length: 20 }, (_, index) => ({ domain: `rival${index}.example`, common_keywords: String(60 - index), organic_keywords: '900', organic_traffic: String(800 - index) })) }, { report: 'domain_organic_subdomains', rows: pages }, { report: 'resource_organic_unique', rows: pages }]
export const snapshot = (id: string, retrievedAt = RETRIEVED) => ({ client: 'fortinet', domain: 'fortinet.com', database: 'us', snapshotType: id === 'current' ? 'current' : 'historical', reportingPeriod: id === 'current' ? null : id, period: id === 'current' ? null : id, retrievedAt, reportType: 'x', sourceReport: 'x', coverage: 'limited', rowCount: 21, apiUnits: 0, data: [OVERVIEW, ...keywords], datasets: datasets.map(item => ({ ...item, reportingPeriod: id === 'current' ? null : id, retrievedAt, coverage: 'limited', apiUnits: 0 })) })
process.env.SEMRUSH_SNAPSHOT_JSON = JSON.stringify([snapshot('2026-11'), snapshot('current')])

/** Semrush prices, switches and the local usage history. Offline; no request is made. */
import './no-local-data';
import assert from 'node:assert/strict';
import { assertSemrushRequestAllowed, SemrushBudgetError, semrushFingerprint, semrushMaximum } from '../lib/semrush-budget';
import { setSemrushKeyForTests } from '../lib/semrush-balance';
import { semrushParams, semrushPeriods } from '../lib/semrush-live-service';
import { historyEntries } from './semrush-budget';

const environment = process.env as Record<string, string | undefined>; for (const name of Object.keys(environment)) if (/^(SEMRUSH_|KV_|UPSTASH_|SHARED_|VERCEL)/.test(name)) delete environment[name];
const refused = (pattern: RegExp) => (error: unknown) => error instanceof SemrushBudgetError && pattern.test(error.reason);
// Prices: a past month costs five times the latest data, as charged on 2026-12-12.
assert.equal(semrushMaximum('domain_rank', {}), 10); assert.equal(semrushMaximum('domain_rank', { display_date: '2026-10-15' }), 50);
assert.equal(semrushMaximum('domain_organic_organic', { display_limit: 20, display_date: '2026-11-15' }), 4000); assert.equal(semrushMaximum('domain_organic_subdomains', { display_limit: 20, display_date: '2026-11-15' }), 1000);
assert.throws(() => semrushMaximum('resource_organic', {}), refused(/no row limit/)); assert.throws(() => semrushMaximum('resource_organic', { display_limit: 1000 }), refused(/no row limit/)); assert.throws(() => semrushMaximum('backlinks_overview', { display_limit: 1 }), refused(/no verified price/));
// Every switch is needed, then a budget, then the shared store.
const switches = ['SEMRUSH_LIVE_RETRIEVAL_ENABLED', 'SEMRUSH_LIVE_RETRIEVAL_AUTHORIZED', 'SEMRUSH_METERED_REQUESTS_ENABLED', 'SEMRUSH_METERED_REQUESTS_AUTHORIZED']; const ask = () => assertSemrushRequestAllowed('domain_rank', {});
setSemrushKeyForTests('semrtk-invented-rpdr'); environment.SEMRUSH_API_KEY = 'semrtk-invented-rpdr'; for (const name of switches) { assert.throws(ask, refused(/switched off/)); environment[name] = 'true'; } assert.throws(ask, refused(/not available/), 'limits have defaults, the store does not');
environment.SEMRUSH_API_KEY = 'semrtk-invented-UDW8'; assert.throws(ask, refused(/not the approved key/)); environment.SEMRUSH_API_KEY = 'semrtk-invented-rpdr';
environment.SEMRUSH_MONTHLY_UNIT_LIMIT = '0'; assert.throws(ask, refused(/no unit limit/), 'zero blocks'); environment.SEMRUSH_MONTHLY_UNIT_LIMIT = '1000'; environment.SEMRUSH_DAILY_UNIT_LIMIT = 'many'; assert.throws(ask, refused(/no unit limit/), 'an unreadable limit blocks'); environment.SEMRUSH_DAILY_UNIT_LIMIT = '1000'; assert.throws(ask, refused(/not available/));
assert.throws(() => assertSemrushRequestAllowed('domain_organic_organic', { display_limit: 31 }), refused(/limit per request: 1240 > 1200/)); assert.throws(() => semrushMaximum('resource_rank_history', { display_limit: 1, display_date: '2026-10-15' }), refused(/no past price/));
// Parameters: no date for the latest data; the order of parameters does not make a request new.
assert.equal('display_date' in semrushParams('domain_rank', null), false); assert.equal(semrushParams('resource_organic', '2026-10').display_date, '2026-10-15'); assert.equal(semrushFingerprint('r', { a: 1, b: [2] }), semrushFingerprint('r', { b: [2], a: 1 })); assert.deepEqual(semrushPeriods(new Date('2026-12-23')).slice(0, 2), ['2026-11', '2026-10']); assert.equal(semrushPeriods(new Date('2026-12-23')).length, 12);
// History: fixed ids, uncertain costs kept, contradictions refused.
const record = (capturedAt: string, actualUnits: number | null) => ({ capturedAt, report: 'domain_rank', requestedMaxUnits: 10, actualUnits, remainingBalance: null, status: 'success' });
const entries = historyEntries({ records: [record('2026-12-12T00:00:00Z', 4000), record('2026-12-13T00:00:00Z', null)], confirmedConsumedUnits: 4000 }); assert.deepEqual(entries.map(item => [item.status, item.actual, item.reserved, item.month]), [['settled', 4000, 4000, '2026-12'], ['uncertain', null, 10, '2026-12']]);
assert.throws(() => historyEntries({ records: [record('2026-12-12T00:00:00Z', 5)], confirmedConsumedUnits: 6 }), /disagree/); assert.throws(() => historyEntries({ records: [record('2026-12-12T00:00:00Z', 5), record('2026-12-12T00:00:00Z', 5)], confirmedConsumedUnits: 10 }), /twice/);
console.log(JSON.stringify({ passed: true, semrushUnits: 0 }));

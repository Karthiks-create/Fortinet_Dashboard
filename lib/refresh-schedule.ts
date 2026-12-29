import { randomUUID } from 'node:crypto';
import schedule from '../config/refresh-schedule.json';
import { maximumUnits, REFRESHABLE_ENDPOINTS } from './ahrefs/catalog';
import { keepSnapshot, type Device } from './ahrefs/datasets';
import { liveSnapshot } from './ahrefs/rankings';
import { refreshDataset, refreshParams } from './ahrefs/refresh';
import { settledThrough } from './ga4/periods';
import { GA4_REPORT_IDS, type Ga4ReportId } from './ga4/reports';
import { ga4Report } from './ga4/service';
import { checkSearchConsole } from './live-reporting';
import { ahrefsDisplayAuthorized, ahrefsFreeRequestsEnabled, ahrefsPaidRequestsEnabled, ahrefsSynthetic, ga4ReportsEnabled } from './provider-access';
import { previousCompleteMonth } from './reporting-periods';
import { semrushPaidRequestsEnabled } from './semrush-budget';
import { retrieveSemrush, semrushCost, semrushPeriods, type SemrushDataset } from './semrush-live-service';

/** The datasets that can be requested for a past month. */
const SEMRUSH_MONTHLY: SemrushDataset[] = ['domain_rank', 'resource_organic', 'resource_organic_unique', 'domain_organic_subdomains', 'domain_organic_organic'];
import { redis, redisRead, redisScript, sharedKey, sharedStoreEnabled } from './shared-store';
import { updateSharedJson } from './shared-json';

/**
 * Scheduled updates, prepared and switched off. They run only through the protected route
 * /api/cron/refresh or `npm run refresh -- run`, and only with DATA_REFRESH_SCHEDULE_ENABLED=true.
 *
 * Every job has a planned time ("slot") in its own time zone. A call runs each job whose newest slot has
 * not been done yet, so the caller may come late, twice, or only once a day (Vercel Hobby). One lock keeps
 * two callers apart, and the record of each job makes a repeated call harmless.
 *
 * A job that costs units runs only if all of this is true: it is enabled in the configuration, its
 * `approvedUnits` cover the highest possible cost of the listed reports, DATA_REFRESH_PAID_JOBS_AUTHORIZED
 * is "true", the paid requests of the provider are switched on, and the unit ledger accepts each request.
 * A paid job that failed or was interrupted is never repeated on its own.
 */
export type RefreshJob = { id: string; every: 'day' | 'week' | 'month'; /** 0 is Sunday; weekly jobs. */ weekday?: number; /** Monthly jobs. */ day?: number; hour: number; timeZone: string; enabled: boolean; reports?: string[]; approvedUnits?: number };
type JobType = { title: string; reports: readonly string[]; allowed: () => boolean; /** Highest cost of one report; free jobs have none. */ units?: (report: string) => number; run: (reports: string[]) => Promise<{ result: string; units?: number }> };

const DEVICES: readonly Device[] = ['desktop', 'mobile'];
const estimates = REFRESHABLE_ENDPOINTS.map(endpoint => endpoint.split('/').pop()!);
const ahrefsUnits = (id: string) => maximumUnits(`/site-explorer/${id}`, refreshParams(`/site-explorer/${id}`));
const JOBS: Record<string, JobType> = {
  'gsc-check': {
    title: 'Search Console connection and newest final day (free)', reports: [], allowed: () => Boolean(process.env.GSC_SITE_URL?.trim()),
    // Reports ask Search Console when they are opened, so there is nothing to store: this shows a broken connection early.
    run: async () => { const newest = await checkSearchConsole(); return { result: newest ? `answers; newest final day ${newest}` : 'answers, but has no data for the last days' }; },
  },
  'ga4-reports': {
    title: 'GA4 reports for the last complete month (free, uses Google quota)', reports: GA4_REPORT_IDS, allowed: ga4ReportsEnabled,
    // The queries the pages open with, so that the first visitor finds them ready.
    run: async reports => { const range = previousCompleteMonth(settledThrough()); for (const report of reports) await ga4Report({ report: report as Ga4ReportId, range, grain: 'Weekly', compare: 'previous', filters: {} }, { refresh: true }); return { result: `${reports.length} reports for ${range.start} to ${range.end}` }; },
  },
  'ahrefs-positions': {
    title: 'Ahrefs positions of the tracked keywords (free)', reports: DEVICES, allowed: () => ahrefsDisplayAuthorized() && ahrefsFreeRequestsEnabled() && !ahrefsSynthetic() && sharedStoreEnabled(),
    run: async reports => { const today = new Date().toISOString().slice(0, 10); const counts: string[] = []; for (const device of reports as Device[]) { const snapshot = await liveSnapshot(device, today, true); await keepSnapshot(snapshot); counts.push(`${snapshot.rows.length} ${device}`); } return { result: `${counts.join(', ')} keywords stored for ${today}` }; },
  },
  'ahrefs-estimates': {
    title: 'Ahrefs estimates and backlinks (paid)', reports: estimates, allowed: () => ahrefsDisplayAuthorized() && !ahrefsSynthetic() && ahrefsPaidRequestsEnabled() && sharedStoreEnabled(), units: ahrefsUnits,
    run: async reports => { let units = 0; for (const id of reports) units += (await refreshDataset(id, ahrefsUnits(id))).units ?? ahrefsUnits(id); return { result: `${reports.length} datasets`, units }; },
  },
  'semrush-snapshot': {
    title: 'Semrush snapshot of the last complete month (paid)', reports: SEMRUSH_MONTHLY, allowed: () => semrushPaidRequestsEnabled() && sharedStoreEnabled(), units: report => semrushCost(report as SemrushDataset, semrushPeriods()[0]),
    run: async reports => { const period = semrushPeriods()[0]; let units = 0; for (const report of reports as SemrushDataset[]) { const maximum = semrushCost(report, period); units += (await retrieveSemrush({ report, period, confirmedUnits: maximum })).units ?? maximum; } return { result: `${reports.length} reports for ${period}`, units }; },
  },
};

export const scheduleEnabled = () => process.env.DATA_REFRESH_SCHEDULE_ENABLED?.trim() === 'true';
const paidJobsAuthorized = () => process.env.DATA_REFRESH_PAID_JOBS_AUTHORIZED?.trim() === 'true';

export function parseSchedule(value: unknown): RefreshJob[] {
  const jobs = (value as { jobs?: RefreshJob[] })?.jobs; const whole = (number: unknown, low: number, high: number) => Number.isInteger(number) && Number(number) >= low && Number(number) <= high;
  const zone = (name: unknown) => { try { new Intl.DateTimeFormat('en-US', { timeZone: String(name) }); return typeof name === 'string'; } catch { return false; } };
  if (!Array.isArray(jobs) || new Set(jobs.map(job => job.id)).size !== jobs.length || !jobs.every(job => JOBS[job.id] && ['day', 'week', 'month'].includes(job.every) && whole(job.hour, 0, 23) && zone(job.timeZone) && typeof job.enabled === 'boolean'
    && (job.every !== 'month' || whole(job.day, 1, 28)) && (job.every !== 'week' || whole(job.weekday, 0, 6)) && (job.approvedUnits === undefined || whole(job.approvedUnits, 0, 1_000_000))
    && (job.reports === undefined || (Array.isArray(job.reports) && new Set(job.reports).size === job.reports.length && job.reports.every(report => JOBS[job.id].reports.includes(report)))))) throw new Error('config/refresh-schedule.json is not valid.');
  return jobs;
}

/** The moment at which a clock in the time zone shows this day and hour. In the hour skipped in spring, the hour after it. */
function zoned(year: number, month: number, day: number, hour: number, timeZone: string): Date {
  const wanted = Date.UTC(year, month, day, hour); const format = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  const shown = (at: number) => { const part = Object.fromEntries(format.formatToParts(new Date(at)).map(item => [item.type, Number(item.value)])); return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute); };
  let at = wanted; for (let step = 0; step < 2; step += 1) at += wanted - shown(at);
  return new Date(at);
}
/** Planned times around a moment, in order. */
function slots(job: RefreshJob, around: Date): Date[] {
  const [year, month, day] = new Intl.DateTimeFormat('en-CA', { timeZone: job.timeZone }).format(around).split('-').map(Number); const found: Date[] = [];
  if (job.every === 'month') for (let step = -2; step <= 2; step += 1) found.push(zoned(year, month - 1 + step, job.day!, job.hour, job.timeZone));
  else for (let step = -8; step <= 8; step += 1) if (job.every === 'day' || new Date(Date.UTC(year, month - 1, day + step)).getUTCDay() === job.weekday) found.push(zoned(year, month - 1, day + step, job.hour, job.timeZone));
  return found;
}
export const nextRun = (job: RefreshJob, after: Date) => slots(job, after).find(at => at > after)!;
export const currentSlot = (job: RefreshJob, now: Date) => slots(job, now).filter(at => at <= now).at(-1)!;

export type JobRun = { slot: string; state: 'started' | 'done' | 'failed'; attempts: number; startedAt: string; finishedAt?: string; result?: string; units?: number };
export type JobRecord = { lastSuccess: string | null; runs: JobRun[] };
export type JobState = 'schedule off' | 'job off' | 'needs approval' | 'not allowed' | 'due' | 'waiting' | 'failed';
export type PlannedJob = { id: string; title: string; paid: boolean; reports: string[]; maximumUnits: number; state: JobState; slot: string; next: string; lastSuccess: string | null };
const MAX_ATTEMPTS = 3; const EMPTY: JobRecord = { lastSuccess: null, runs: [] };

const reportsOf = (job: RefreshJob) => job.reports ?? [...JOBS[job.id].reports];
export function planJobs(jobs: RefreshJob[], records: Record<string, JobRecord | undefined>, now = new Date()): PlannedJob[] {
  return jobs.map(job => {
    const type = JOBS[job.id]; const record = records[job.id] ?? EMPTY; const slot = currentSlot(job, now).toISOString(); const run = record.runs.find(item => item.slot === slot); const paid = Boolean(type.units); const reports = reportsOf(job);
    const maximum = type.units ? reports.reduce((sum, report) => sum + type.units!(report), 0) : 0;
    const approved = !paid || (reports.length > 0 && (job.approvedUnits ?? 0) >= maximum && paidJobsAuthorized());
    const finished = run && (run.state === 'done' ? 'waiting' : paid || run.attempts >= MAX_ATTEMPTS ? 'failed' : null);
    const state: JobState = !scheduleEnabled() ? 'schedule off' : !job.enabled ? 'job off' : !approved ? 'needs approval' : !type.allowed() ? 'not allowed' : finished ?? 'due';
    return { id: job.id, title: type.title, paid, reports, maximumUnits: maximum, state, slot, next: nextRun(job, now).toISOString(), lastSuccess: record.lastSuccess };
  });
}

const recordKey = (id: string) => sharedKey('refresh-schedule', id);
const parseRecord = (raw: string | null): JobRecord => { if (raw === null) return { lastSuccess: null, runs: [] }; const value = JSON.parse(raw) as JobRecord; if (!Array.isArray(value.runs)) throw new Error('The record of a scheduled job is damaged.'); return value; };
export async function readRecords(ids: string[]): Promise<Record<string, JobRecord>> {
  if (!sharedStoreEnabled()) return {};
  const values = await redisRead(['MGET', ...ids.map(recordKey)]) as (string | null)[];
  return Object.fromEntries(ids.map((id, index) => [id, parseRecord(values[index])]));
}
export async function readPlan(now = new Date()): Promise<PlannedJob[]> { const jobs = parseSchedule(schedule); return planJobs(jobs, await readRecords(jobs.map(job => job.id)), now); }

const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0 --[[release]]`;
const LOCK_SECONDS = 600; const STARTS_WITHIN = 120_000;
export type JobResult = { id: string; ok: boolean; result: string; units?: number };
/**
 * Runs the jobs that are due, one after another. Needs the shared store, which keeps the lock and the
 * records. New jobs start only in the first two minutes; the others follow at the next call.
 */
export async function runDueJobs(options: { now?: Date; jobs?: RefreshJob[] } = {}): Promise<{ busy: boolean; results: JobResult[] }> {
  if (!scheduleEnabled()) throw new Error('Scheduled updates are switched off (DATA_REFRESH_SCHEDULE_ENABLED).');
  if (!sharedStoreEnabled()) throw new Error('Scheduled updates need the shared storage, which keeps the lock and the history.');
  const now = options.now ?? new Date(); const jobs = parseSchedule(options.jobs ? { jobs: options.jobs } : schedule); const lock = sharedKey('refresh-schedule', 'lock'); const token = randomUUID(); const started = Date.now();
  if (await redis(['SET', lock, token, 'NX', 'EX', LOCK_SECONDS]) !== 'OK') return { busy: true, results: [] };
  const results: JobResult[] = [];
  try {
    for (const job of planJobs(jobs, await readRecords(jobs.map(item => item.id)), now).filter(item => item.state === 'due')) {
      if (Date.now() - started > STARTS_WITHIN) break;
      // Claimed before the work starts: if the record cannot be written, or another caller was faster, nothing runs.
      const claimed = await updateSharedJson(recordKey(job.id), parseRecord, record => {
        const known = record.runs.find(item => item.slot === job.slot); if (known && (known.state === 'done' || job.paid || known.attempts >= MAX_ATTEMPTS)) return null;
        const run: JobRun = { slot: job.slot, state: 'started', attempts: (known?.attempts ?? 0) + 1, startedAt: new Date().toISOString() };
        return { value: { ...record, runs: [run, ...record.runs.filter(item => item.slot !== job.slot)].slice(0, 20) }, result: true };
      });
      if (!claimed) continue;
      const outcome = await JOBS[job.id].run(job.reports).then(value => ({ ok: true, ...value }), (error: unknown) => ({ ok: false, result: (error instanceof Error ? error.message : 'failed').slice(0, 200), units: undefined }));
      const finishedAt = new Date().toISOString();
      await updateSharedJson(recordKey(job.id), parseRecord, record => ({ value: { lastSuccess: outcome.ok ? finishedAt : record.lastSuccess, runs: record.runs.map(item => item.slot === job.slot ? { ...item, state: outcome.ok ? 'done' as const : 'failed' as const, finishedAt, result: outcome.result, ...(outcome.units === undefined ? {} : { units: outcome.units }) } : item) }, result: true }), { repeatable: true });
      results.push({ id: job.id, ok: outcome.ok, result: outcome.result, ...(outcome.units === undefined ? {} : { units: outcome.units }) });
    }
  } finally { await redisScript(RELEASE, [lock], [token]).catch(() => undefined); } // otherwise it ends by itself
  return { busy: false, results };
}

import type { LedgerEntry } from '../lib/unit-ledger';

/**
 * Compares an export of the Semrush query log (My Profile, Query log, API queries) with the unit ledger.
 *
 * The log lists the requests of every key of the user, so it may hold other projects' queries. It is only read,
 * and only totals of the others are returned. It names no key, so a request is recognised by its time and cost.
 */
const WINDOW = 3 * 60_000;
const COLUMNS = { time: /^(?:date|time|datetime|date[ /_&-]*time|timestamp)\b/i, cost: /cost|price|spent|units used|api units$/i, report: /report|type|method/i };

/** Cells of a CSV text with quotes; commas, semicolons or tabs. */
function table(text: string): string[][] {
  const source = text.replace(/^\ufeff/, ''); const first = source.split(/\r?\n/, 1)[0]; const mark = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) { if (char !== '"') cell += char; else if (source[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false; }
    else if (char === '"') quoted = true; else if (char === mark) { row.push(cell); cell = ''; }
    else if (char === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; } else cell += char;
  }
  if (cell || row.length) rows.push([...row, cell.replace(/\r$/, '')]);
  return rows.filter(item => item.some(value => value.trim()));
}
/** Only forms with one meaning: 2026-12-16 12:32(:05), or a named month. 03/04/2026 could be two days. */
function instant(date: string, zone: string): number {
  const text = date.trim(); if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text) && /^\d{4}-\d{2}-\d{2}T/.test(text)) return Date.parse(text);
  const iso = /^(\d{4}-\d{2}-\d{2})[ T,]+(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(text); if (iso) return Date.parse(`${iso[1]}T${iso[2].padStart(iso[2].length === 4 || iso[2].length === 7 ? iso[2].length + 1 : iso[2].length, '0')}${zone}`);
  return /[a-z]{3}/i.test(text) && /\d{4}/.test(text) && /\d{1,2}:\d{2}/.test(text) ? Date.parse(`${text} GMT${zone.replace(':', '')}`) : NaN;
}

export function reconcileQueryLog(text: string, zone: string, entries: LedgerEntry[]) {
  if (!/^[+-](?:0\d|1[0-4]):[0-5]\d$/.test(zone)) throw new Error('Give the time zone of the log as an offset, such as +05:30 or +00:00.');
  const [head, ...body] = table(text); if (!head || !body.length) throw new Error('The file has no rows.');
  const names = head.map(item => item.trim()); const column = (pattern: RegExp) => names.findIndex(item => pattern.test(item)); const [time, cost, report] = [column(COLUMNS.time), column(COLUMNS.cost), column(COLUMNS.report)];
  const separate = /^date$/i.test(names[time] ?? '') ? names.findIndex((item, index) => index !== time && /^time\b/i.test(item)) : -1;
  if (time < 0 || cost < 0) throw new Error(`The columns for the time and the cost were not found. The file has: ${names.join(', ')}`);
  const log = body.map((row, index) => {
    const at = instant(separate < 0 ? row[time] ?? '' : `${row[time]} ${row[separate]}`, zone); const units = (row[cost] ?? '').trim().replace(/^(\d{1,3})(?:[, ]\d{3})+$/, value => value.replace(/[, ]/g, ''));
    if (!Number.isFinite(at) || !/^\d+$/.test(units)) throw new Error(`Row ${index + 2}: the time or the cost cannot be read. Nothing was compared.`);
    return { at, units: Number(units), report: (row[report] ?? '').trim().toLowerCase(), taken: false };
  }).sort((a, b) => a.at - b.at);
  const [from, to] = [log[0].at, log[log.length - 1].at]; const matched = { requests: 0, units: 0 }; const missing: { createdAt: string; endpoint: string; status: string; units: number }[] = []; const different: { createdAt: string; endpoint: string; units: number; reserved: number }[] = [];
  for (const entry of entries.filter(item => item.status !== 'released' && Date.parse(item.createdAt) >= from - WINDOW && Date.parse(item.createdAt) <= to + WINDOW).sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const at = Date.parse(entry.createdAt); const fits = log.filter(row => !row.taken && Math.abs(row.at - at) <= WINDOW && (entry.status === 'settled' ? row.units === entry.actual : row.units <= entry.reserved));
    const best = fits.sort((a, b) => Number(b.report === entry.endpoint) - Number(a.report === entry.endpoint) || Math.abs(a.at - at) - Math.abs(b.at - at))[0];
    if (!best) { missing.push({ createdAt: entry.createdAt, endpoint: entry.endpoint, status: entry.status, units: entry.actual ?? entry.reserved }); continue; }
    best.taken = true; matched.requests += 1; matched.units += best.units; if (entry.status !== 'settled') different.push({ createdAt: entry.createdAt, endpoint: entry.endpoint, units: best.units, reserved: entry.reserved });
  }
  const others = log.filter(row => !row.taken); const total = (rows: typeof log) => rows.reduce((sum, row) => sum + row.units, 0);
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString(), requests: log.length, units: total(log), matched, others: { requests: others.length, units: total(others) }, missing, different };
}

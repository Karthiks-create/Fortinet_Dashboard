'use client'
import React, { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { SemrushRefreshStatus } from '@/lib/semrush-live-service'
import { AdminAccess, useAdminAccess } from './AdminAccess'
import { SemrushBalance, useSemrushBalance } from './SemrushBalance'

const field = 'min-h-9 rounded-lg border border-[#dce4dc] bg-white px-3 text-[13px] font-medium text-ink hover:border-[#9eb9ad]'
const count = (value: number) => value.toLocaleString('en-US')
const monthName = (value: string) => new Date(`${value}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const day = (value: string | null) => value ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''

/** New Semrush data: one report, for the latest data or one past month, after confirming its highest possible cost. */
export function SemrushRefresh({ live, onDone }: { live: SemrushRefreshStatus | null; onDone: (period: string | null, retrievedAt: string) => void }) {
  const [report, setReport] = useState(''); const [period, setPeriod] = useState('')
  const [confirmed, setConfirmed] = useState(false); const [busy, setBusy] = useState(false); const [message, setMessage] = useState('')
  const { status: admin, setStatus: setAdmin } = useAdminAccess(Boolean(live?.enabled)); const administrator = Boolean(live?.enabled && admin?.active)
  const { status: balance, setStatus: setBalance, reload } = useSemrushBalance(administrator)
  if (!live) return <p className="text-[13px] text-muted">Loading refresh options…</p>
  const option = live.options.find(item => item.report === report) ?? live.options[0]
  const month = option.past.maximumUnits === null ? '' : period; const units = month ? option.past.maximumUnits! : option.latest.maximumUnits
  const stored = Boolean(month && option.past.stored.includes(month))
  const used = balance?.used ?? live.used; const usedToday = balance?.usedToday ?? live.usedToday
  const left = used === null || usedToday === null ? 0 : Math.max(Math.min(live.monthlyLimit - used, live.dailyLimit - usedToday), 0)
  const problem = stored ? `${monthName(month)} is available already and does not change any more.` : units > live.perRequest ? `Up to ${units} units are needed, more than the ${live.perRequest} allowed for one request.` : units > left ? `Up to ${units} units are needed, more than the ${count(left)} left.` : balance && !balance.verified && units > balance.verificationMaximum ? `Request the latest domain overview first. It costs up to ${balance.verificationMaximum} units and verifies the balance.` : ''
  const choose = (change: () => void) => { change(); setConfirmed(false); setMessage('') }
  async function request() {
    setBusy(true); setConfirmed(false); setMessage('')
    try {
      const response = await fetch('/api/semrush/live', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ report: option.report, period: month || null, confirmUnits: units }) })
      const body = await response.json().catch(() => ({})); if (!response.ok) throw new Error(body.error || 'The Semrush data could not be retrieved.')
      setMessage(body.reused ? 'This data is available already, so no units were used.' : `Updated. ${body.units ?? `Up to ${units}`} units used.`); onDone(month || null, body.retrievedAt)
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : 'The Semrush data could not be retrieved.') } finally { setBusy(false); void reload() }
  }
  return <section aria-label="Semrush data refresh" className="grid grid-cols-1 gap-2">
    <p className="text-[13px] text-muted">{live.enabled ? `${count(used!)} of ${count(live.monthlyLimit)} units used this month and ${count(usedToday!)} of ${count(live.dailyLimit)} today. Nothing is requested without a confirmation.` : `${live.reason} The reports show the data updated on the dates below. This request would cost up to ${count(units)} units.`} {option.latest.keepUntil && !month ? `This data was retrieved ${day(option.latest.retrievedAt)} and is shown until ${day(option.latest.keepUntil)}.` : `Semrush data is kept for ${live.retentionDays} days after it is retrieved.`}</p>
    {live.enabled && <AdminAccess status={admin} onChange={setAdmin} />}
    {administrator && <SemrushBalance status={balance} onChange={setBalance} />}
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label="Semrush data" value={option.report} onChange={event => choose(() => setReport(event.target.value))} className={`${field} max-w-full min-w-0`}>{live.options.map(item => <option key={item.report} value={item.report}>{item.title} ({item.latest.retrievedAt ? `updated ${day(item.latest.retrievedAt)}` : 'no data yet'})</option>)}</select>
      <select aria-label="Semrush period" value={month} onChange={event => choose(() => setPeriod(event.target.value))} className={field}><option value="">Latest data</option>{(option.past.maximumUnits === null ? [] : live.periods).map(item => <option key={item} value={item}>{monthName(item)}{option.past.stored.includes(item) ? ' (available)' : ''}</option>)}</select>
      {administrator && balance?.ready && (problem ? <span className="text-[13px] font-medium text-ink">{problem}</span> : <><label className="inline-flex min-h-9 items-center gap-1.5 text-[13px] text-muted"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} className="size-4 accent-[#176655]" /> Use up to {count(units)} Semrush units</label>
        <button type="button" disabled={!confirmed || busy} onClick={() => void request()} className="inline-flex min-h-9 items-center gap-2 rounded-lg bg-pine px-3 text-[13px] font-semibold text-white hover:bg-[#205648] disabled:opacity-50"><RefreshCw size={13} aria-hidden="true" className={busy ? 'animate-spin' : ''} /> Request new data</button></>)}
    </div>
    <p role="status" className="text-[13px] text-muted empty:hidden">{message}</p>
  </section>
}

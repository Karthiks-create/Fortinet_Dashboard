'use client'
import React, { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { RefreshStatus } from '@/lib/ahrefs/refresh'

const field = 'min-h-9 rounded-lg border border-[#dce4dc] bg-white px-3 text-[13px] font-medium text-ink hover:border-[#9eb9ad]'
const day = (value: string | null) => value ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''

/** Renewing paid Ahrefs data: one kind at a time, after confirming its highest possible cost. */
export function AhrefsRefresh({ onDone }: { onDone: () => void }) {
  const [status, setStatus] = useState<RefreshStatus | null>(null)
  const [id, setId] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const load = () => fetch('/api/ahrefs/refresh').then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body.error); setStatus(body); setId(value => value || body.options[0]?.id || '') }).catch(() => setMessage('The refresh options could not be loaded.'))
  useEffect(() => { void load() }, [])
  const option = status?.options.find(item => item.id === id)
  const left = status?.enabled ? Math.max(status.monthlyLimit - status.used!, 0) : 0; const tooExpensive = Boolean(option && option.maximumUnits > left)
  async function refresh() {
    if (!option) return
    setBusy(true); setConfirmed(false); setMessage('')
    try {
      const response = await fetch('/api/ahrefs/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: option.id, confirmUnits: option.maximumUnits }) })
      const body = await response.json(); if (!response.ok) throw new Error(body.error)
      setMessage(body.reused ? 'This data is less than a day old, so no units were used.' : `Updated. ${body.units ?? option.maximumUnits} units used.`); onDone()
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : 'The data could not be refreshed.') }
    finally { setBusy(false); void load() }
  }
  if (!status) return <p className="text-[13px] text-muted">{message || 'Loading refresh options…'}</p>
  return <section aria-label="Ahrefs data refresh" className="grid gap-2">
    <p className="text-[13px] text-muted">{status.enabled ? `${status.used!.toLocaleString('en-US')} of ${status.monthlyLimit.toLocaleString('en-US')} units used this month, ${left.toLocaleString('en-US')} left. Nothing is requested without a confirmation.` : `Paid Ahrefs requests are switched off. The reports show the data updated on the dates below.${option ? ` Renewing this one would cost up to ${option.maximumUnits} units.` : ''}`}</p>
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label="Ahrefs data" value={id} onChange={event => { setId(event.target.value); setConfirmed(false); setMessage('') }} className={`${field} max-w-full min-w-0`}>{status.options.map(item => <option key={item.id} value={item.id}>{item.title} ({item.retrievedAt ? `updated ${day(item.retrievedAt)}` : 'no data yet'})</option>)}</select>
      {status.enabled && option && (tooExpensive ? <span className="text-[13px] font-medium text-ink">Up to {option.maximumUnits} units are needed, more than the {left} left this month.</span> : <><label className="inline-flex min-h-9 items-center gap-1.5 text-[13px] text-muted"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} className="size-4 accent-[#176655]" /> Use up to {option.maximumUnits} Ahrefs units</label>
        <button type="button" disabled={!confirmed || busy} onClick={() => void refresh()} className="inline-flex min-h-9 items-center gap-2 rounded-lg bg-pine px-3 text-[13px] font-semibold text-white hover:bg-[#205648] disabled:opacity-50"><RefreshCw size={13} aria-hidden="true" className={busy ? 'animate-spin' : ''} /> Request new data</button></>)}
    </div>
    <p role="status" className="text-[13px] text-muted empty:hidden">{message}</p>
  </section>
}

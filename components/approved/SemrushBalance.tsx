'use client'
import React, { useCallback, useEffect, useState } from 'react'
import type { BalanceStatus } from '@/lib/semrush-balance'

const count = (value: number) => value.toLocaleString('en-US')
const clock = (value: string) => new Date(value).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

/** The balance an administrator confirmed. The server checks it again with every paid request. */
export function useSemrushBalance(needed: boolean) {
  const [status, setStatus] = /** Undefined while it is loading, null when it cannot be read. */ useState<BalanceStatus | null | undefined>(undefined)
  const reload = useCallback(async () => { const response = await fetch('/api/semrush/balance').catch(() => null); setStatus(response?.ok ? await response.json() : null) }, [])
  useEffect(() => { if (needed) void reload(); else setStatus(undefined) }, [needed, reload])
  useEffect(() => {
    if (!status?.ready || !status.confirmedUntil) return
    const timer = setTimeout(() => void reload(), Math.max(Date.parse(status.confirmedUntil) - Date.now(), 0) + 1000)
    return () => clearTimeout(timer)
  }, [status, reload])
  return { status, setStatus, reload }
}

export function SemrushBalance({ status, onChange }: { status: BalanceStatus | null | undefined; onChange: (status: BalanceStatus) => void }) {
  const [value, setValue] = useState(''); const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false)
  if (status === undefined) return <p className="text-[13px] text-muted">Loading the Semrush balance…</p>
  if (!status) return <p className="text-[13px] text-muted">The Semrush balance is not available, so nothing can be requested.</p>
  const units = /^\d{1,3}(?:,?\d{3})*$/.test(value.trim()) ? Number(value.replaceAll(',', '')) : null
  async function confirm() {
    setBusy(true); setMessage('')
    try {
      const response = await fetch('/api/semrush/balance', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ units, key: status!.key.fingerprint }) })
      const body = await response.json().catch(() => ({})); if (!response.ok) throw new Error(body.error || 'The balance could not be confirmed.')
      setValue(''); onChange(body)
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : 'The balance could not be confirmed.') } finally { setBusy(false) }
  }
  return <div className="grid grid-cols-1 gap-2">
    <p className="text-[13px] text-muted">{status.message}{status.ready ? ` ${count(status.expected!)} units left, confirmed until ${clock(status.confirmedUntil!)}.` : ''} {count(status.reserve)} units stay reserved for other projects.</p>
    {status.key.approved && !status.ready && <form aria-label="Semrush balance" className="flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); if (units !== null) void confirm() }}>
      <label className="flex flex-wrap items-center gap-2 text-[13px] text-muted">API units left, as Semrush shows them now for the key ending in {status.key.suffix}<input inputMode="numeric" autoComplete="off" value={value} onChange={event => setValue(event.target.value)} className="min-h-9 w-32 rounded-lg border border-[#dce4dc] bg-white px-3 text-[13px] text-ink" /></label>
      <button type="submit" disabled={busy || units === null} className="min-h-9 rounded-lg border border-[#c9d8cf] bg-white px-3 text-[13px] font-semibold text-[#176655] hover:border-[#176655] disabled:opacity-50">Confirm balance</button>
      <span role="status" className="text-[13px] text-muted empty:hidden">{message}</span>
    </form>}
  </div>
}

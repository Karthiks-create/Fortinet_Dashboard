'use client'
import React, { useEffect, useState } from 'react'
import type { AdminStatus } from '@/lib/admin-access'

/** Administrator access for paid data. The server checks it again with every paid request. */
export function useAdminAccess(needed: boolean) {
  const [status, setStatus] = useState<AdminStatus | null>(null)
  useEffect(() => { if (needed) fetch('/api/admin/session').then(async response => { if (response.ok) setStatus(await response.json()) }).catch(() => undefined) }, [needed])
  useEffect(() => {
    if (!status?.active || !status.expiresAt) return
    const timer = setTimeout(() => setStatus({ configured: true, active: false, expiresAt: null }), Math.max(status.expiresAt * 1000 - Date.now(), 0))
    return () => clearTimeout(timer)
  }, [status])
  return { status, setStatus }
}

export function AdminAccess({ status, onChange }: { status: AdminStatus | null; onChange: (status: AdminStatus) => void }) {
  const [password, setPassword] = useState(''); const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false)
  async function send(body: object) {
    setBusy(true); setMessage('')
    try {
      const response = await fetch('/api/admin/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const result = await response.json().catch(() => ({})); if (!response.ok) throw new Error(result.error || 'Administrator access is not available.')
      setPassword(''); onChange(result)
    } catch (cause) { setPassword(''); setMessage(cause instanceof Error ? cause.message : 'Administrator access is not available.') } finally { setBusy(false) }
  }
  if (!status) return null
  if (!status.configured) return <p className="text-[13px] text-muted">Only an administrator can request paid data, and administrator access is not set up.</p>
  if (status.active) return <p className="text-[13px] text-muted">Administrator access is open{status.expiresAt ? ` until ${new Date(status.expiresAt * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : ''}. <button type="button" disabled={busy} onClick={() => void send({ end: true })} className="font-semibold text-[#176655] underline underline-offset-2">End access</button></p>
  return <form aria-label="Administrator access" className="flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); if (password) void send({ password }) }}>
    <label className="flex flex-wrap items-center gap-2 text-[13px] text-muted">Administrator password<input type="password" autoComplete="off" value={password} onChange={event => setPassword(event.target.value)} className="min-h-9 w-56 rounded-lg border border-[#dce4dc] bg-white px-3 text-[13px] text-ink" /></label>
    <button type="submit" disabled={busy || !password} className="min-h-9 rounded-lg border border-[#c9d8cf] bg-white px-3 text-[13px] font-semibold text-[#176655] hover:border-[#176655] disabled:opacity-50">Open access</button>
    <span role="status" className="text-[13px] text-muted empty:hidden">{message}</span>
  </form>
}

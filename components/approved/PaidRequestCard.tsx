'use client';

import { useState } from 'react';
import type { PaidRequest } from '@/lib/report-types';

const count = (value: number) => value.toLocaleString('en-US');
/**
 * New provider data that costs units. The price is shown before anything is requested, and only the
 * button sends the one request; the server checks the price and the budget again.
 */
export function PaidRequestCard({ request, onShow }: { request: PaidRequest; /** Answers the question again, now with the new data. */ onShow?: () => void }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle'); const [stored, setStored] = useState(false); const [message, setMessage] = useState('');
  const provider = request.provider === 'semrush' ? 'Semrush' : 'Ahrefs';
  async function confirm() {
    setState('busy'); setMessage('');
    try {
      const response = await fetch(request.provider === 'semrush' ? '/api/semrush/live' : '/api/ahrefs/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...(request.provider === 'semrush' ? { report: request.id, period: request.period } : { id: request.id }), confirmUnits: request.maximumUnits, fromQuestion: true }) });
      const body = await response.json().catch(() => ({})); if (!response.ok) throw new Error(body.error || `The ${provider} data could not be retrieved.`);
      setState('done'); setMessage(body.reused ? 'This data was available already, so nothing was charged.' : `Retrieved. ${typeof body.units === 'number' ? count(body.units) : `Up to ${count(request.maximumUnits)}`} units used.`); setStored(true);
    } catch (cause) { setState('done'); setMessage(`${cause instanceof Error ? cause.message : `The ${provider} data could not be retrieved.`} The request is not repeated automatically.`); }
  }
  const rows: [string, string][] = [['Data', `${request.title} from ${provider}`], ['Period', request.periodLabel], ['Highest cost', `${count(request.maximumUnits)} units`], ...(request.used === null || !request.limit ? [] : [['Used this month', `${count(request.used)} of ${count(request.limit)} units`] as [string, string]])];
  return <section aria-label={`Request new ${provider} data`} data-paid-request className="mt-3 rounded-lg border border-[#d5ddd7] bg-white px-4 py-3">
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1 text-[13.5px]">{rows.map(([label, value]) => <div key={label} className="contents"><dt className="text-muted">{label}</dt><dd className="font-medium text-ink">{value}</dd></div>)}</dl>
    {request.enabled && state !== 'done' && <button type="button" disabled={state === 'busy'} onClick={() => void confirm()} className="mt-3 min-h-10 rounded-lg bg-[#176655] px-4 text-[14px] font-semibold text-white hover:bg-[#12513f] disabled:opacity-60">{state === 'busy' ? 'Requesting…' : `Use up to ${count(request.maximumUnits)} units`}</button>}
    {!request.enabled && request.reason && <p className="mt-2 text-[13.5px] text-muted">{request.reason} Nothing was requested.</p>}
    <p role="status" className="mt-2 text-[13.5px] text-ink empty:hidden">{message}</p>
    {stored && onShow && <button type="button" onClick={onShow} className="mt-2 min-h-10 rounded-lg border border-[#c9d8cf] bg-white px-4 text-[14px] font-semibold text-[#176655] hover:border-[#176655]">Show the new data</button>}
  </section>;
}

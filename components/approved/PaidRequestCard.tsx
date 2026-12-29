import type { PaidRequest } from '@/lib/report-types';

const count = (value: number) => value.toLocaleString('en-US');
/** What new provider data would cost. For information only: a question never requests data that costs units. */
export function PaidRequestCard({ request }: { request: PaidRequest }) {
  const provider = request.provider === 'semrush' ? 'Semrush' : 'Ahrefs';
  const rows: [string, string][] = [['Data', `${request.title} from ${provider}`], ['Period', request.periodLabel], ['Highest cost', `${count(request.maximumUnits)} units`], ...(request.used === null || !request.limit ? [] : [['Used this month', `${count(request.used)} of ${count(request.limit)} units`] as [string, string]])];
  return <section aria-label={`Cost of new ${provider} data`} data-paid-request className="mt-3 rounded-lg border border-[#d5ddd7] bg-white px-4 py-3">
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1 text-[13.5px]">{rows.map(([label, value]) => <div key={label} className="contents"><dt className="text-muted">{label}</dt><dd className="font-medium text-ink">{value}</dd></div>)}</dl>
    <p className="mt-2 text-[13.5px] text-muted">{request.reason ? `${request.reason} ` : ''}Nothing was requested.</p>
  </section>;
}

'use client'
import React from 'react'
import { ChevronDown, FlaskConical } from 'lucide-react'
import { PROVIDER_NAME, updatedExactly, updatedText, type DataStatus } from '@/lib/data-status'
import type { Source } from './reportNavigation'

export const SOURCE_NAME: Record<Source, string> = { GSC: 'Search Console', GA4: 'GA4', Ahrefs: 'Ahrefs', Semrush: 'Semrush' }
/** What each figure is, so that clicks, sessions and estimates are never read as the same thing. */
export const SOURCE_MEASURES: Record<Source, string> = { GSC: 'Clicks and impressions in Google', GA4: 'Measured sessions and users', Ahrefs: 'Estimated visits, rankings and links', Semrush: 'Estimated traffic and rankings' }

/**
 * One quiet line: the provider and when its figures were last updated. What a reader may want to know
 * about the period, the definitions and the coverage is one click away. How the data is kept between
 * two retrievals is an internal matter and is not shown.
 */
export function DataStatusControl({ status, notices }: { status: DataStatus; notices: string[] }) {
  const facts: [string, string][] = [['Source', `${PROVIDER_NAME[status.source]}. ${SOURCE_MEASURES[status.source]}.`], ['Updated', updatedExactly(status)], ['Reporting period', status.reportingDate]]
  return <details data-data-status={status.origin} className="group mb-4 text-[13px] leading-5 text-muted">
    <summary className="flex min-h-9 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-0.5 rounded-md [&::-webkit-details-marker]:hidden">
      <span data-status-line>{PROVIDER_NAME[status.source]} · {updatedText(status)}</span>
      <span className="inline-flex items-center gap-1 font-medium text-[#3c5048] group-hover:text-ink">Details<ChevronDown size={13} aria-hidden="true" className="transition-transform group-open:rotate-180 motion-reduce:transition-none" /></span>
    </summary>
    <div className="mt-1 grid gap-x-8 gap-y-4 rounded-lg border border-[#dfe6df] bg-white px-3.5 py-3 lg:grid-cols-2">
      <dl className="grid content-start gap-1.5">{facts.map(([name, text]) => <div key={name} className="grid gap-x-3 sm:grid-cols-[120px_minmax(0,1fr)]"><dt className="font-medium text-ink">{name}</dt><dd>{text}</dd></div>)}</dl>
      {notices.length > 0 && <section aria-label="About this data"><h2 className="font-medium text-ink">About this data</h2><ul className="mt-1 grid list-disc gap-1.5 pl-4">{notices.map(text => <li key={text}>{text}</li>)}</ul></section>}
    </div>
  </details>
}

/** Cannot be missed or taken for client data. */
export function SyntheticBanner() {
  return <p role="note" data-synthetic-banner className="mb-3 flex items-start gap-2.5 rounded-lg bg-[#4a3485] px-3.5 py-2.5 text-[13.5px] leading-5 text-white"><FlaskConical size={17} aria-hidden="true" className="mt-0.5 shrink-0" /><span><strong className="font-bold">Synthetic Preview.</strong> Every figure on this page is invented for testing. Nothing here comes from Ahrefs or describes a real website.</span></p>
}

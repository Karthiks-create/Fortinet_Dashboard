'use client'
import React, { useRef, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

export function Select<T extends string>({ label, value, options, onChange, format = option => option }: { label: string; value: T; options: readonly T[]; onChange: (value: T) => void; format?: (value: T) => string }) {
  return <div className="relative min-w-0">
    <select aria-label={label} className="min-h-9 w-full appearance-none rounded-md border border-[#d5ddd7] bg-white pr-8 pl-3 text-[13px] font-medium text-ink [color-scheme:light] hover:border-[#9eb9ad]" value={value} onChange={event => onChange(event.target.value as T)}>
      {options.map(option => <option key={option} value={option}>{format(option)}</option>)}
    </select>
    <ChevronDown size={14} aria-hidden="true" className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-muted" />
  </div>
}

/** A compact choice between a few views; arrow keys move between them. */
export function Segmented<T extends string>({ label, value, options, onChange, icon }: { label: string; value: T; options: readonly T[]; onChange: (value: T) => void; icon?: (value: T) => ReactNode }) {
  const group = useRef<HTMLDivElement>(null)
  function move(event: React.KeyboardEvent) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const next = (options.indexOf(value) + step + options.length) % options.length
    onChange(options[next]); group.current?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus()
  }
  return <div ref={group} role="radiogroup" aria-label={label} onKeyDown={move} className="inline-flex max-w-full rounded-lg bg-[#edf1ee] p-[3px]">
    {options.map(option => <button key={option} type="button" role="radio" aria-checked={option === value} onClick={() => onChange(option)} className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium text-muted hover:text-ink aria-checked:bg-white aria-checked:font-semibold aria-checked:text-[#145848] aria-checked:shadow-[0_1px_2px_#102b2226] sm:px-3"><span className="hidden min-[420px]:inline-flex">{icon?.(option)}</span>{option}</button>)}
  </div>
}

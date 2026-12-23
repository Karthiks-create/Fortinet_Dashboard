'use client';

import React, { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

/**
 * A section that expands and collapses, with the chevron on the right.
 * `variant="plain"`: a divider row instead of a card (used inside Ask AI answers, to avoid nested cards).
 */
export function CollapsibleSection({ title, children, defaultOpen = false, className = '', variant = 'card', meta, openRequest = 0 }: { title: string; children: ReactNode; defaultOpen?: boolean; className?: string; variant?: 'card' | 'plain'; meta?: ReactNode; /** Opens the section and moves to it each time the number changes. */ openRequest?: number }) {
  const [open, setOpen] = useState(defaultOpen);
  const [mounted, setMounted] = useState(defaultOpen);
  const contentId = useId(); const heading = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!openRequest) return; setMounted(true); setOpen(true); heading.current?.scrollIntoView({ block: 'center' }); heading.current?.focus({ preventScroll: true }); }, [openRequest]);
  function toggle() {
    if (!open) setMounted(true);
    setOpen(value => !value);
  }
  const plain = variant === 'plain';
  return <section className={`${plain ? 'border-t border-edge' : 'rounded-xl border border-[#e3e9e4] bg-white'} ${className}`} data-collapsible={plain ? 'plain' : 'card'}>
    <button ref={heading} type="button" aria-expanded={open} aria-controls={contentId} onClick={toggle} className={`flex min-h-11 w-full items-center justify-between gap-3 text-left text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#176655] ${plain ? 'px-1 py-2.5 text-[14.5px] font-semibold hover:text-[#176655]' : 'rounded-xl px-4 pt-3.5 pb-3 font-display text-[17px] font-bold tracking-[-.01em] sm:px-5'}`}>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5"><span>{title}</span>{meta ? <span className="truncate font-sans text-[13px] font-normal tracking-normal text-muted">{meta}</span> : null}</span>
      <ChevronDown size={17} aria-hidden="true" className={`shrink-0 text-muted transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
    </button>
    <div id={contentId} className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-70'}`}>
      <div className="min-h-0 overflow-hidden">
        {mounted ? <div className={plain ? 'px-1 pb-4 pt-1' : 'px-4 pt-1 pb-5 sm:px-5'}>{children}</div> : null}
      </div>
    </div>
  </section>;
}

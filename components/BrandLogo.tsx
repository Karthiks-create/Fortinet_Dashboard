'use client';

import { useState } from 'react';

/** The official LeadWalnut logo (public/leadwalnut.png), shared by login, dashboard and Ask AI. */
export function LeadWalnutLogo({ className = 'w-[167px]' }: { className?: string }) {
  const [failed, setFailed] = useState(false);
  return failed
    ? <span className="font-display text-2xl font-extrabold tracking-tight text-[#176655]">LeadWalnut</span>
    // eslint-disable-next-line @next/next/no-img-element
    : <img src="/leadwalnut.png" width={201} height={41} alt="LeadWalnut" onError={() => setFailed(true)} className={`h-auto shrink-0 ${className}`} />;
}

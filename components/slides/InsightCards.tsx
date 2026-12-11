import type { Insight } from '@/lib/claude';

const TONE = {
  positive: {
    wrap: 'border-emerald-200 bg-emerald-50/70',
    label: 'text-emerald-800',
    icon: '▲',
  },
  negative: {
    wrap: 'border-orange-200 bg-orange-50/70',
    label: 'text-orange-800',
    icon: '⚠',
  },
  neutral: {
    wrap: 'border-blue-200 bg-blue-50/70',
    label: 'text-blue-800',
    icon: '◆',
  },
} as const;

export function InsightCards({ insights }: { insights: Insight[] }) {
  if (insights.length === 0) {
    return <p className="text-sm text-muted">No insights available for this range.</p>;
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {insights.map((insight, i) => {
        const tone = TONE[insight.tone] ?? TONE.neutral;
        return (
          <div key={i} className={`rounded-xl border p-4 ${tone.wrap}`}>
            <div className="flex gap-2.5">
              <span className={`mt-0.5 text-sm ${tone.label}`} aria-hidden>
                {tone.icon}
              </span>
              <div className="min-w-0">
                <div className={`font-mono text-[11px] font-bold uppercase tracking-[0.08em] ${tone.label}`}>
                  {insight.label}
                </div>
                <p className="mt-1.5 text-sm leading-relaxed text-ink">{insight.body}</p>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

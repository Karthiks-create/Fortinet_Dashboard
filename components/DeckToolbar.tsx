'use client';

import { useState } from 'react';
import type { ResolvedDeck } from '@/lib/report-types';

const SOURCE_LABEL: Record<string, string> = {
  semrush: 'Semrush',
  ga4: 'GA4',
  gsc: 'Search Console',
  bing: 'Bing',
};

function ago(iso: string): string {
  const h = (Date.now() - new Date(iso).getTime()) / 3_600_000;
  if (h < 1) return 'just now';
  if (h < 48) return `${Math.round(h)}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

/** Says where the numbers came from, so sample data is never mistaken for live. */
function DataBadge({ deck }: { deck: ResolvedDeck }) {
  const { sources, sampleMetrics } = deck.dataStatus ?? { sources: [], sampleMetrics: [] };
  const live = sources.length > 0;
  const title = [
    ...sources.map((s) => `${SOURCE_LABEL[s.source] ?? s.source}: synced ${new Date(s.lastSync).toLocaleString()}`),
    ...(sampleMetrics.length ? [`Sample (not live): ${sampleMetrics.join(', ')}`] : []),
  ].join('\n');

  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[11px] ${
        sampleMetrics.length
          ? 'bg-amber-50 text-amber-800'
          : 'bg-emerald-50 text-emerald-800'
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${sampleMetrics.length ? 'bg-amber-500' : 'bg-emerald-500'}`} />
      {live
        ? `Live · ${sources.map((s) => `${SOURCE_LABEL[s.source] ?? s.source} ${ago(s.lastSync)}`).join(' · ')}`
        : 'Sample data'}
      {live && sampleMetrics.length > 0 && ` · ${sampleMetrics.length} sample metric${sampleMetrics.length > 1 ? 's' : ''}`}
    </span>
  );
}

const BTN =
  'rounded-lg border border-line bg-white px-3 py-1.5 text-xs hover:border-ink disabled:opacity-50';

export function DeckToolbar({
  deck,
  slug,
  onSave,
  onRefresh,
  savedUrl,
}: {
  deck: ResolvedDeck;
  slug?: string;
  onSave?: () => Promise<void> | void;
  onRefresh?: () => Promise<string | void> | string | void;
  savedUrl?: string | null;
}) {
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function exportPptx() {
    setBusy('pptx');
    try {
      const res = await fetch('/api/export/pptx', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ spec: deck.spec }),
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${deck.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.pptx`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setBusy(null);
    }
  }

  async function run(key: string, fn?: () => Promise<string | void> | string | void) {
    if (!fn) return;
    setBusy(key);
    try {
      const note = await fn();
      if (key === 'refresh') setRefreshNote(note || null);
    } finally {
      setBusy(null);
    }
  }

  function copyLink() {
    const url = slug
      ? window.location.href
      : savedUrl
        ? `${window.location.origin}${savedUrl}`
        : null;
    if (!url) return;
    navigator.clipboard?.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  }

  const shareable = slug || savedUrl;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <DataBadge deck={deck} />

      {onSave && !savedUrl && (
        <button onClick={() => run('save', onSave)} disabled={busy === 'save'} className={BTN}>
          {busy === 'save' ? 'Saving…' : 'Save as its own presentation'}
        </button>
      )}

      {shareable && (
        <button onClick={copyLink} className={BTN}>
          {copied ? 'Link copied' : 'Copy share link'}
        </button>
      )}

      {savedUrl && !slug && (
        <a href={savedUrl} className="font-mono text-[11px] text-accent underline">
          {savedUrl}
        </a>
      )}

      <span className="mx-1 hidden h-4 w-px bg-line sm:block" />

      <button onClick={() => window.print()} className={BTN}>
        PDF
      </button>
      <button onClick={exportPptx} disabled={busy === 'pptx'} className={BTN}>
        {busy === 'pptx' ? 'Building…' : 'PowerPoint'}
      </button>

      {onRefresh && (
        <button onClick={() => run('refresh', onRefresh)} disabled={busy === 'refresh'} className={BTN}>
          {busy === 'refresh' ? 'Pulling from sources…' : 'Refresh data'}
        </button>
      )}
      {refreshNote && <span className="font-mono text-[11px] text-muted">{refreshNote}</span>}
    </div>
  );
}

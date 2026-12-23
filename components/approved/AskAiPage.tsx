'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, LoaderCircle, Pencil, RotateCcw } from 'lucide-react';
import { LeadWalnutLogo } from '../BrandLogo';
import { MicButton, SpeakerToggle, StopSpeakingButton, deckSummaryForSpeech, speak, stopSpeaking, useVoiceInput } from '../VoiceInput';
import { AskAiAnswer } from './AskAiAnswer';
import type { ResolvedDeck } from '@/lib/report-types';
import type { DatasetDescriptor } from '@/lib/ai-dataset-store';

type Turn = { id: number; question: string; status: 'loading' | 'done' | 'error'; deck?: ResolvedDeck; datasets?: DatasetDescriptor[]; contextId?: string | null; problem?: Problem };
/** What went wrong, in words for the reader; `suggestions` are questions that work. */
type Problem = { message: string; title: string; suggestions: string[] };

const PROBLEM_TITLE: Record<string, string> = { ambiguous: 'A little more detail', data_source: 'Data source not reachable', busy: 'One moment', signed_out: 'Signed out', internal: 'Answer not ready' };
const CONNECTION: Problem = { title: 'No connection', message: 'The question could not be sent. Check your internet connection, then try again.', suggestions: [] };

const SUGGESTIONS = [
  'Show the top 10 keywords for last week',
  'How did search performance change last month?',
  'Top 10 non-branded keywords by impressions in the last three months',
  'Which pages lost the most clicks last month?',
];
/** Offered in place of some of the above when the further sources are connected. */
const SOURCE_SUGGESTIONS = { ga4: ['Compare October and November organic traffic', 'Which AI platforms drove the most sessions last month?'], ahrefs: ['Show backlink growth over the past year'], both: ['Compare SASE across search visibility, website traffic and rankings'] };

/**
 * Ask AI: a single conversational column. Client, data source and reporting period are
 * understood from the question (defaults: the signed-in client, the best-suited source and
 * the previous complete month) and shown discreetly with each answer.
 */
export function AskAiPage({ onBack, sources }: { onBack: () => void; sources?: { ga4?: boolean; ahrefs?: boolean } }) {
  const more = [...(sources?.ga4 && sources.ahrefs ? SOURCE_SUGGESTIONS.both : []), ...(sources?.ga4 ? SOURCE_SUGGESTIONS.ga4 : []), ...(sources?.ahrefs ? SOURCE_SUGGESTIONS.ahrefs : [])];
  const suggestions = [...SUGGESTIONS.slice(0, more.length ? 2 : 4), ...more].slice(0, 6);
  const [prompt, setPrompt] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [readAloud, setReadAloud] = useState(false);
  const [heardByVoice, setHeardByVoice] = useState(false);
  const nextId = useRef(1);
  const threadRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const loading = turns.some(turn => turn.status === 'loading');
  const started = turns.length > 0;

  // Voice fills the question box; the person reviews it and sends it (no automatic paid request).
  const voice = useVoiceInput(text => { setPrompt(text); setHeardByVoice(true); }, text => { setPrompt(text); setHeardByVoice(true); }, { autoSubmit: false });

  // The latest question moves to the top, when it is sent and when its answer arrives, so it is read from the start.
  useEffect(() => { if (started) threadRef.current?.querySelector('[data-turn]:last-child')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [turns.length, started, loading]);

  /** Puts an earlier question back in the box, to change and send again. */
  function edit(question: string) { setPrompt(question); composerRef.current?.focus(); }

  async function ask(value = prompt, retryOf?: number) {
    const question = value.trim();
    if (!question || loading) return;
    stopSpeaking();
    // Follow-ups reuse the previous answer's data and interpretation (period, filters).
    const previous = [...turns].reverse().find(turn => turn.status === 'done');
    const conversation = turns.filter(turn => turn.status === 'done' && turn.id !== retryOf).flatMap(turn => [{ role: 'user' as const, content: turn.question }, { role: 'assistant' as const, content: turn.deck?.answer ?? '' }]);
    const id = retryOf ?? nextId.current++;
    setTurns(items => retryOf ? items.map(turn => turn.id === id ? { id, question, status: 'loading' } : turn) : [...items, { id, question, status: 'loading' }]);
    setPrompt(''); setHeardByVoice(false);
    try {
      const response = await fetch('/api/claude/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: question, conversation, contextId: previous?.contextId ?? null }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const kind = typeof body.kind === 'string' ? body.kind : response.status === 401 ? 'signed_out' : response.status === 503 ? 'busy' : 'internal';
        setTurns(items => items.map(turn => turn.id === id ? { id, question, status: 'error', problem: { title: PROBLEM_TITLE[kind] ?? PROBLEM_TITLE.internal, message: body.error || 'The answer could not be prepared. Your question is kept, so you can try again.', suggestions: Array.isArray(body.suggestions) ? body.suggestions : [] } } : turn));
        return;
      }
      setTurns(items => items.map(turn => turn.id === id ? { id, question, status: 'done', deck: body.deck, datasets: Array.isArray(body.datasets) ? body.datasets : [], contextId: typeof body.contextId === 'string' && body.contextId ? body.contextId : previous?.contextId ?? null } : turn));
      if (readAloud && body.deck) speak(deckSummaryForSpeech(body.deck));
    } catch {
      setTurns(items => items.map(turn => turn.id === id ? { id, question, status: 'error', problem: CONNECTION } : turn));
    }
  }

  const composer = <Composer prompt={prompt} setPrompt={value => { setPrompt(value); if (!value) setHeardByVoice(false); }} onSubmit={() => void ask()} loading={loading} compact={started} inputRef={composerRef}
    voice={<MicButton supported={voice.supported} listening={voice.listening} onClick={() => voice.listening ? voice.stop() : voice.start()} size="sm" />}
    footer={<>
      <SpeakerToggle on={readAloud} onChange={setReadAloud} />
      <StopSpeakingButton />
      {voice.listening && <span role="status" className="text-xs text-[#176655]">Listening… review the transcription before sending.</span>}
      {!voice.listening && heardByVoice && prompt.trim() && <span role="status" className="text-xs text-muted">Review the transcription, then press Ask AI.</span>}
    </>} />;

  return <main className="flex min-h-screen flex-col bg-white" data-ask-ai>
    <header className="sticky top-0 z-20 border-b border-edge bg-white/95 backdrop-blur" data-print-hide>
      <div className="mx-auto flex h-[60px] max-w-[1180px] items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <LeadWalnutLogo className="w-[132px] sm:w-[150px]" />
          <span aria-hidden="true" className="hidden h-5 w-px bg-edge sm:block" />
          <span className="hidden text-sm font-semibold text-ink sm:block">Ask AI</span>
        </div>
        <button type="button" onClick={onBack} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-muted hover:bg-[#f2f5f1] hover:text-ink"><ArrowLeft size={16} aria-hidden="true" /> <span>Dashboard</span></button>
      </div>
    </header>

    <div className="print-only mx-auto hidden w-full max-w-[1120px] px-6 pt-4"><LeadWalnutLogo className="w-[140px]" /></div>
    {voice.error && <p role="alert" data-voice-error className="mx-auto mt-3 w-full max-w-[760px] px-4 text-sm text-ink sm:px-6">{voice.error}</p>}

    {!started ? <section className="mx-auto flex w-full max-w-[760px] flex-1 flex-col justify-center px-4 pb-[12vh] pt-10 sm:px-6" aria-labelledby="ask-welcome">
      <h1 id="ask-welcome" className="text-center font-display text-[27px] font-bold tracking-[-.02em] text-ink sm:text-[32px]">What would you like to know?</h1>
      <p className="mx-auto mt-2 max-w-[520px] text-center text-[15px] leading-6 text-muted">{more.length ? 'Ask about search, website traffic, rankings or backlinks in plain language. The right sources are chosen for you.' : <>Ask about Fortinet&apos;s search performance in plain language. Mention a period, a market or a device if you need one.</>}</p>
      <div className="mt-7">{composer}</div>
      <div className="mt-5 flex flex-wrap justify-center gap-2" aria-label="Suggested questions">
        {suggestions.map(question => <button key={question} type="button" onClick={() => void ask(question)} className="rounded-full border border-edge px-3.5 py-2 text-[13px] text-muted transition hover:border-[#9cc9b8] hover:bg-[#f5f9f6] hover:text-ink">{question}</button>)}
      </div>
    </section> : <>
      <div className="mx-auto w-full max-w-[1000px] flex-1 px-4 pb-14 pt-6 sm:px-6" aria-live="polite">
        <div ref={threadRef} className="grid gap-12">
          {turns.map(turn => <article key={turn.id} data-turn className="grid scroll-mt-20 gap-4">
            <div className="group flex items-center justify-end gap-1">
              <button type="button" onClick={() => edit(turn.question)} aria-label={`Edit question: ${turn.question}`} title="Edit question" data-print-hide className="grid size-8 shrink-0 place-items-center rounded-md text-muted opacity-60 hover:bg-[#f2f6f3] hover:text-ink hover:opacity-100 focus-visible:opacity-100"><Pencil size={14} aria-hidden="true" /></button>
              <p className="max-w-[560px] rounded-xl rounded-br-sm bg-[#eaf3ee] px-3.5 py-2 text-[14.5px] leading-6 break-words text-ink" data-question>{turn.question}</p>
            </div>
            {turn.status === 'loading' && <Working />}
            {turn.status === 'error' && turn.problem && <ProblemMessage problem={turn.problem} busy={loading} onRetry={() => void ask(turn.question, turn.id)} onEdit={() => edit(turn.question)} onAsk={question => void ask(question)} />}
            {turn.status === 'done' && turn.deck && <AskAiAnswer deck={turn.deck} datasets={turn.datasets ?? []} contextId={turn.contextId ?? null} onAsk={loading ? undefined : question => void ask(question)} />}
          </article>)}
        </div>
      </div>
      <div className="sticky bottom-0 z-10 border-t border-edge bg-white/95 px-4 pb-4 pt-3 backdrop-blur sm:px-6" data-print-hide>
        <div className="mx-auto max-w-[760px]">{composer}</div>
      </div>
    </>}
  </main>;
}

/** Says what is happening, and that a long wait is normal for a long period. */
function Working() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => { const timer = window.setInterval(() => setSeconds(value => value + 1), 1000); return () => window.clearInterval(timer); }, []);
  return <div role="status" className="grid max-w-[760px] gap-3">
    <p className="flex items-center gap-2 text-[14px] text-muted"><LoaderCircle size={16} aria-hidden="true" className="animate-spin text-[#176655]" /> {seconds < 3 ? 'Looking up the data' : seconds < 12 ? 'Retrieving and calculating the figures' : 'Still working. Long periods have more data to read'}…</p>
    <div aria-hidden="true" className="grid gap-2.5"><span className="h-3 w-4/5 animate-pulse rounded bg-[#edf1ee]" /><span className="h-3 w-3/5 animate-pulse rounded bg-[#edf1ee]" /></div>
  </div>;
}

function ProblemMessage({ problem, busy, onRetry, onEdit, onAsk }: { problem: Problem; busy: boolean; onRetry: () => void; onEdit: () => void; onAsk: (question: string) => void }) {
  const button = 'inline-flex min-h-9 items-center gap-1.5 rounded-md border border-[#d5ddd7] bg-white px-3 text-[13px] font-medium text-ink hover:border-[#9eb9ad] disabled:opacity-50';
  return <div role="alert" data-problem className="max-w-[760px] rounded-xl bg-[#f6f8f6] px-4 py-3.5">
    <p className="text-[15px] font-semibold text-ink">{problem.title}</p>
    <p className="mt-0.5 text-[14.5px] leading-6 text-[#3c5048]">{problem.message}</p>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" disabled={busy} onClick={onRetry} className={button}><RotateCcw size={14} aria-hidden="true" /> Try again</button>
      <button type="button" onClick={onEdit} className={button}><Pencil size={14} aria-hidden="true" /> Edit question</button>
      {problem.suggestions.map(question => <button key={question} type="button" disabled={busy} onClick={() => onAsk(question)} className={button}>{question}</button>)}
    </div>
  </div>;
}

function Composer({ prompt, setPrompt, onSubmit, loading, compact, voice, footer, inputRef: ref }: { inputRef: React.RefObject<HTMLTextAreaElement | null>; prompt: string; setPrompt: (value: string) => void; onSubmit: () => void; loading: boolean; compact: boolean; voice: React.ReactNode; footer: React.ReactNode }) {
  useEffect(() => { const el = ref.current; if (!el) return; el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 200)}px`; }, [prompt]);
  return <form onSubmit={event => { event.preventDefault(); onSubmit(); }} className="grid gap-2">
    <div className="flex items-end gap-2 rounded-xl border border-[#cfd9d2] bg-white px-3 py-1.5 shadow-[0_1px_3px_rgba(16,43,34,0.06)] transition focus-within:border-[#176655] focus-within:ring-2 focus-within:ring-[#d4eee5]">
      <textarea ref={ref} aria-label="Ask AI question" value={prompt} rows={1} onChange={event => setPrompt(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); onSubmit(); } }}
        placeholder={compact ? 'Ask a follow-up question…' : 'e.g. Top 10 non-branded keywords by impressions last month'}
        className="max-h-[200px] min-h-[40px] flex-1 resize-none border-0 bg-transparent px-1 py-2 text-[15px] leading-6 text-ink outline-none placeholder:text-[#8a96a3]" />
      <div className="flex shrink-0 items-center gap-1.5 pb-0.5">
        {voice}
        <button type="submit" aria-label="Ask AI" title="Ask AI" disabled={loading || !prompt.trim()} className="grid h-9 w-9 place-items-center rounded-full bg-[#176655] text-white transition hover:bg-[#12513f] disabled:bg-[#c9d3cd]">
          {loading ? <LoaderCircle size={17} aria-hidden="true" className="animate-spin" /> : <ArrowUp size={18} aria-hidden="true" />}
        </button>
      </div>
    </div>
    <div className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 px-1">{footer}</div>
  </form>;
}

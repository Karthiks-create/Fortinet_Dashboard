'use client';

import { useRef, useState } from 'react';
import { DeckToolbar } from '../DeckToolbar';
import { UnifiedAssistantResponse } from '../UnifiedAssistantResponse';
import { MicButton, SpeakerToggle, StopSpeakingButton, useVoiceInput, speak, stopSpeaking, deckSummaryForSpeech } from '../VoiceInput';
import type { ResolvedDeck } from '@/lib/report-types';
import { assistantSources, type AssistantSource } from '@/lib/assistant';
import type { Filters } from './reportData';

type LiveAssistantProps = { client: string; page: string; filters: Filters; selectedSources: string[] };
type AssistantTurn = { id: number; question: string; deck?: ResolvedDeck; error?: string };

export function LiveAssistant({ client, page, filters, selectedSources }: LiveAssistantProps){
  const [prompt,setPrompt]=useState('');
  const [turns,setTurns]=useState<AssistantTurn[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [readAloud,setReadAloud]=useState(true);
  const pending=useRef(false);
  const [lastQuestion,setLastQuestion]=useState('');
  async function ask(question:string,spoken=false){
    if(pending.current||!question.trim())return;
    const cleanQuestion=question.trim();
    const id=Date.now();
    const sources=assistantSources(selectedSources, cleanQuestion);
    const conversation=turns.flatMap(turn => [
      { role: 'user', content: turn.question },
      ...(turn.deck ? [{ role: 'assistant', content: `${turn.deck.title}: ${turn.deck.subtitle ?? 'Report generated.'}` }] : []),
    ]).slice(-8);
    setTurns(previous => [...previous, { id, question: cleanQuestion }]);
    setLastQuestion(cleanQuestion);
    pending.current=true;setLoading(true);setError('');
    try{
      stopSpeaking();
      const res=await fetch('/api/ask',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({prompt:cleanQuestion,client,page,sources,conversation,timeline:{start:filters.start,end:filters.end,grain:filters.grain,semrushSnapshot:filters.semrushSnapshot},granularity:filters.grain==='Daily'?'day':filters.grain==='Weekly'?'week':'month'})});
      const json=await res.json();
      if(!res.ok)throw new Error(json.error||'Report generation failed');
      if(!json.deck)throw new Error('The server returned no report.');
      setTurns(previous => previous.map(turn => turn.id === id ? { ...turn, deck: json.deck } : turn));
      setPrompt('');
      if(spoken&&readAloud)speak(deckSummaryForSpeech(json.deck));
    }catch(e){
      const message=e instanceof Error?e.message:'Report generation failed';
      setTurns(previous => previous.map(turn => turn.id === id ? { ...turn, error: message } : turn));
      setError(message);
    }
    finally{pending.current=false;setLoading(false);}
  }
  const voice=useVoiceInput(setPrompt,text=>setPrompt(text),{autoSubmit:false});
  async function refresh(id:number,deck:ResolvedDeck){
    const res=await fetch('/api/data',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({spec:deck.spec})});
    const json=await res.json();if(!res.ok)throw new Error(json.error||'Refresh failed');
    setTurns(previous => previous.map(turn => turn.id === id ? { ...turn, deck: json.deck } : turn));
    return 'Live report refreshed';
  }
  const activeSources: AssistantSource[] = assistantSources(selectedSources, prompt);
  return <div className="grid gap-3">
    <section className="rounded-xl border border-edge bg-white p-4">
      <h2 className="font-display text-xl font-extrabold">Report Assistant</h2>
      <p className="mt-1 text-muted">Ask a question about your search performance. Follow-up questions stay in this response.</p>
      <p className="mt-2 font-mono text-[11px] text-muted">Using {activeSources.join(' + ')} · explicit “GSC and Semrush” questions compare both sources.</p>
      <form className="mt-4 flex flex-wrap items-center gap-2" onSubmit={e=>{e.preventDefault();void ask(prompt)}}>
        <input aria-label="Ask for a report" value={prompt} onChange={e=>setPrompt(e.target.value)} className="min-h-11 min-w-0 grow basis-40 rounded-lg border border-edge px-3" placeholder="Ask for an organic search report…" />
        <MicButton supported={voice.supported} listening={voice.listening} onClick={()=>voice.listening?voice.stop():voice.start()} />
        <button type="submit" disabled={loading||!prompt.trim()} className="min-h-11 rounded-lg bg-pine px-4 font-semibold text-white disabled:opacity-50">{loading?'Generating…':'Send'}</button>
      </form>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <SpeakerToggle on={readAloud} onChange={setReadAloud}/>
        <StopSpeakingButton />
        {voice.listening && <span className="text-xs text-accent" role="status">Listening… click the microphone to stop.</span>}
        {!voice.listening && prompt.trim() && <span className="text-xs text-muted">Review the transcript, then press Send.</span>}
      </div>
      {loading&&<p role="status" className="mt-3 text-sm text-muted">Generating your report from the selected source data…</p>}
      {(error||voice.error)&&<div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-red-700" role="alert"><span>{error||voice.error}</span>{error&&lastQuestion&&<button type="button" onClick={()=>void ask(lastQuestion)} className="rounded border border-red-200 px-2 py-1 text-xs font-semibold hover:bg-red-50">Retry</button>}</div>}
    </section>
    {turns.map(turn => <section key={turn.id} className="grid gap-2">
      <div className="ml-auto max-w-[90%] rounded-xl bg-pine px-4 py-3 text-sm text-white">{turn.question}</div>
      {turn.error && <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">{turn.error}</p>}
      {turn.deck && <UnifiedAssistantResponse deck={turn.deck} toolbar={<DeckToolbar deck={turn.deck} onRefresh={()=>refresh(turn.id,turn.deck!)} />} />}
    </section>)}
  </div>;
}

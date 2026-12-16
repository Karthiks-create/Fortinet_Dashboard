'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ResolvedDeck } from '@/lib/report-types';
import { METRIC_BY_KEY } from '@/lib/metrics';
import { formatValue } from '@/lib/format';

/*
 * Voice in and voice out, using the browser's own speech engines
 * (Web Speech API). No API key, nothing extra on the server: audio is
 * turned into text by the browser (Chrome/Edge/Safari), and the text goes
 * to /api/ask exactly like a typed question.
 */

// Minimal typings — the Web Speech API is not in TypeScript's DOM lib.
interface SpeechResultList {
  length: number;
  [i: number]: { isFinal: boolean; 0: { transcript: string } };
}
interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: SpeechResultList }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}

function recognitionCtor(): (new () => Recognition) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null) as (new () => Recognition) | null;
}

const ERRORS: Record<string, string> = {
  'not-allowed': 'Microphone access was blocked. Allow it from the icon in the address bar and try again.',
  'service-not-allowed': 'Microphone access was blocked. Allow it from the icon in the address bar and try again.',
  'no-speech': "I didn't hear anything. Click the mic and speak again.",
  'audio-capture': 'No microphone was found.',
  network: 'Speech recognition needs an internet connection.',
};

/**
 * Listen once. `onText` gets the live transcript while the person speaks;
 * `onFinal` gets the finished sentence when they stop talking.
 */
export function useVoiceInput(
  onText: (text: string) => void,
  onFinal: (text: string) => void,
  options: { autoSubmit?: boolean } = {}
) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  const handlers = useRef({ onText, onFinal });
  handlers.current = { onText, onFinal };

  useEffect(() => {
    setSupported(recognitionCtor() !== null);
    return () => rec.current?.abort();
  }, []);

  const start = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    stopSpeaking();
    rec.current?.abort();

    const r = new Ctor();
    r.lang = navigator.language || 'en-US';
    r.interimResults = true;
    r.continuous = false; // stop on the first pause, then submit
    r.maxAlternatives = 1;

    let finalText = '';
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finalText += res[0].transcript;
        else interim += res[0].transcript;
      }
      handlers.current.onText((finalText + interim).trim());
    };
    r.onerror = (e) => {
      if (e.error !== 'aborted') setError(ERRORS[e.error] ?? `Voice input failed (${e.error}).`);
    };
    r.onend = () => {
      setListening(false);
      rec.current = null;
      const text = finalText.trim();
      if (text && options.autoSubmit !== false) handlers.current.onFinal(text);
    };

    setError(null);
    rec.current = r;
    try {
      r.start();
      setListening(true);
    } catch {
      setError('Could not start the microphone.');
    }
  }, [options.autoSubmit]);

  const stop = useCallback(() => rec.current?.stop(), []);

  return { supported, listening, error, start, stop };
}

// ---------------- Voice out ----------------

export function speak(text: string) {
  if (typeof window === 'undefined' || !window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = navigator.language || 'en-US';
  u.rate = 1.02;
  window.speechSynthesis.speak(u);
}

export function stopSpeaking() {
  if (typeof window !== 'undefined') window.speechSynthesis?.cancel();
}

/** A short spoken summary of a deck: its title, then the key insights. */
export function deckSummaryForSpeech(deck: ResolvedDeck): string {
  const parts: string[] = [deck.title + '.'];
  const insights = deck.slides.find((s) => s.type === 'insights');
  if (insights && insights.type === 'insights') {
    for (const i of insights.insights.slice(0, 4)) {
      // ALL-CAPS labels get spelled out letter by letter by some voices.
      const label = i.label === i.label.toUpperCase() ? i.label.charAt(0) + i.label.slice(1).toLowerCase() : i.label;
      parts.push(`${label.replace(/[.:]+$/, '')}. ${i.body}`);
    }
  } else {
    const kpi = deck.slides.find((s) => s.type === 'kpi_tiles');
    if (kpi && kpi.type === 'kpi_tiles') {
      for (const t of kpi.totals.slice(0, 4)) {
        const m = METRIC_BY_KEY[t.key];
        if (!m || t.current === null) continue;
        let line = `${m.label}: ${spokenNumber(t.current, m.unit)}`;
        if (t.pctChange !== null) {
          line += `, ${t.pctChange >= 0 ? 'up' : 'down'} ${Math.abs(t.pctChange).toFixed(1)} percent`;
        }
        parts.push(line + '.');
      }
    }
  }
  return parts
    .join(' ')
    .replace(/→/g, ' to ')
    .replace(/▲/g, 'up ')
    .replace(/▼/g, 'down ')
    .replace(/(\d)K\b/g, '$1 thousand')
    .replace(/(\d)M\b/g, '$1 million')
    .replace(/\s+/g, ' ');
}

function spokenNumber(n: number, unit: string): string {
  if (unit === 'percent') return `${n.toFixed(2)} percent`;
  if (unit === 'position') return `position ${n.toFixed(1)}`;
  return formatValue(n, unit as never);
}

// ---------------- UI ----------------

export function MicButton({
  listening,
  supported,
  onClick,
  size = 'md',
}: {
  listening: boolean;
  supported: boolean;
  onClick: () => void;
  size?: 'sm' | 'md';
}) {
  if (!supported) return null;
  const box = size === 'sm' ? 'h-8 w-8' : 'h-11 w-11';
  return (
    <button
      type="button"
      onClick={onClick}
      title={listening ? 'Stop listening' : 'Ask by voice'}
      aria-label={listening ? 'Stop listening' : 'Ask by voice'}
      aria-pressed={listening}
      className={`relative grid ${box} shrink-0 place-items-center rounded-full border transition ${
        listening
          ? 'border-red-500 bg-red-500 text-white'
          : 'border-line bg-white text-ink hover:border-ink'
      }`}
    >
      {listening && (
        <span className="absolute inset-0 animate-ping rounded-full bg-red-400 opacity-40" />
      )}
      <svg viewBox="0 0 24 24" className="relative h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </svg>
    </button>
  );
}

export function SpeakerToggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted">
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => {
          if (!e.target.checked) stopSpeaking();
          onChange(e.target.checked);
        }}
        className="accent-current"
      />
      Read answers aloud
    </label>
  );
}

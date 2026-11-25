import { useCallback, useEffect, useRef, useState } from 'react';

type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};

const recognitionClass = () =>
  typeof window === 'undefined'
    ? undefined
    : ((window as unknown as Record<string, unknown>).SpeechRecognition ??
        (window as unknown as Record<string, unknown>).webkitSpeechRecognition) as (new () => Recognition) | undefined;

/**
 * Dictation through the browser's speech recognition: `onText` gets the
 * whole transcript so far (finished phrases, then the one being spoken) each
 * time it changes. `available` is false where the browser has none.
 */
export function useSpeechInput(onText: (text: string) => void, lang = 'en-US') {
  const [listening, setListening] = useState(false);
  const [available] = useState(() => !!recognitionClass());
  const recognition = useRef<Recognition | null>(null);
  // Finished phrases, so each result only re-reads the phrase in progress.
  const finished = useRef('');
  const latest = useRef(onText);
  useEffect(() => {
    latest.current = onText;
  });

  const start = useCallback(() => {
    const Speech = recognitionClass();
    if (!Speech) return;
    finished.current = '';
    const next = new Speech();
    next.continuous = true;
    next.interimResults = true;
    next.lang = lang;
    next.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]!;
        if (result.isFinal) finished.current += `${result[0]?.transcript ?? ''} `;
        else interim += result[0]?.transcript ?? '';
      }
      latest.current(finished.current + interim);
    };
    next.onerror = () => setListening(false);
    next.onend = () => setListening(false);
    next.start();
    recognition.current = next;
    setListening(true);
  }, [lang]);

  const stop = useCallback(() => {
    recognition.current?.stop();
    setListening(false);
  }, []);

  useEffect(() => () => recognition.current?.stop(), []);

  return { listening, available, start, stop };
}

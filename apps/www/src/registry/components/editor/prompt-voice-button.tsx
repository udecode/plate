'use client';

import { cn } from 'cn';
import { MicIcon } from 'lucide-react';
import { correctSpeechTranscript } from 'platejs/agent/prompt';
import * as React from 'react';

import { Button } from '@/components/ui/button';

type SpeechRecognitionResultLike = ArrayLike<{ transcript: string }> & {
  isFinal: boolean;
};

type ListenerOptions = { signal: AbortSignal };

type SpeechRecognitionResultEvent = {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
};

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  abort: () => void;
  addEventListener: {
    (type: 'end', listener: () => void, options: ListenerOptions): void;
    (
      type: 'error',
      listener: (event: { error?: string }) => void,
      options: ListenerOptions
    ): void;
    (
      type: 'result',
      listener: (event: SpeechRecognitionResultEvent) => void,
      options: ListenerOptions
    ): void;
  };
  start: () => void;
  stop: () => void;
};

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

const getSpeechRecognition = (): SpeechRecognitionConstructor | null => {
  if (typeof window === 'undefined') return null;

  const scope = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };

  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
};

/** Options for browser dictation with local dictionary cleanup. */
export type PromptDictationOptions = {
  aliases?: Readonly<Record<string, string>>;
  correctionCue?: string;
  lang?: string;
  terms?: readonly string[];
  onError?: (error: string) => void;
  onTranscript: (text: string) => void;
  /** Called when the browser has no `SpeechRecognition`. */
  onUnsupported?: () => void;
};

/** Dictation controller shared by `PromptVoiceButton` and `PromptToolsPalette`. */
export type PromptDictation = Readonly<{
  listening: boolean;
  start: () => void;
  stop: () => void;
  toggle: () => void;
}>;

/**
 * Browser `SpeechRecognition` dictation. Each final phrase runs through
 * `correctSpeechTranscript` before `onTranscript`.
 */
export function usePromptDictation(
  options: PromptDictationOptions
): PromptDictation {
  const [listening, setListening] = React.useState(false);
  const recognitionRef = React.useRef<SpeechRecognitionLike | null>(null);
  const listenersRef = React.useRef<AbortController | null>(null);
  const optionsRef = React.useRef(options);

  React.useLayoutEffect(() => {
    optionsRef.current = options;
  });

  React.useEffect(
    () => () => {
      listenersRef.current?.abort();
      recognitionRef.current?.abort();
    },
    []
  );

  const stop = React.useCallback(() => recognitionRef.current?.stop(), []);

  const start = React.useCallback(() => {
    if (recognitionRef.current) return;

    const Recognition = getSpeechRecognition();

    if (!Recognition) {
      optionsRef.current.onUnsupported?.();

      return;
    }

    const recognition = new Recognition();
    const listeners = new AbortController();
    const { signal } = listeners;

    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang =
      optionsRef.current.lang ??
      (typeof navigator === 'undefined' ? 'en-US' : navigator.language);
    recognition.addEventListener(
      'result',
      (event) => {
        let transcript = '';

        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];

          if (result?.isFinal) transcript += result[0]?.transcript ?? '';
        }

        const { aliases, correctionCue, terms, onTranscript } =
          optionsRef.current;
        const text = correctSpeechTranscript(transcript.trim(), {
          aliases,
          correctionCue,
          projectTerms: terms,
        }).text.trim();

        if (text) onTranscript(text);
      },
      { signal }
    );
    recognition.addEventListener(
      'error',
      (event) => {
        if (event.error && event.error !== 'aborted') {
          optionsRef.current.onError?.(event.error);
        }
      },
      { signal }
    );
    recognition.addEventListener(
      'end',
      () => {
        listeners.abort();
        recognitionRef.current = null;
        listenersRef.current = null;
        setListening(false);
      },
      { signal }
    );

    try {
      recognition.start();
      recognitionRef.current = recognition;
      listenersRef.current = listeners;
      setListening(true);
    } catch {
      listeners.abort();
      optionsRef.current.onUnsupported?.();
    }
  }, []);

  return {
    listening,
    start,
    stop,
    toggle: listening ? stop : start,
  };
}

const IDLE_DICTATION_OPTIONS: PromptDictationOptions = {
  onTranscript: () => {},
};

/**
 * Compact mic button for browser dictation. Pass `dictation` to share one
 * controller with `PromptToolsPalette`; otherwise it owns its own.
 */
export function PromptVoiceButton({
  className,
  dictation,
  ...options
}: Partial<PromptDictationOptions> & {
  className?: string;
  dictation?: PromptDictation;
}) {
  const own = usePromptDictation(
    dictation || !options.onTranscript
      ? IDLE_DICTATION_OPTIONS
      : (options as PromptDictationOptions)
  );
  const { listening, toggle } = dictation ?? own;
  const label = listening ? 'Stop dictation' : 'Dictate';

  return (
    <Button
      aria-label={label}
      aria-pressed={listening}
      className={cn(
        'extend-touch-target relative size-7 shrink-0 rounded-full text-muted-foreground hover:text-foreground',
        listening &&
          'bg-destructive/10 text-destructive hover:bg-destructive/15 hover:text-destructive',
        className
      )}
      data-slot="prompt-voice-button"
      data-state={listening ? 'listening' : 'idle'}
      size="icon-sm"
      title={label}
      type="button"
      variant="ghost"
      onClick={toggle}
    >
      <MicIcon className="size-3.5" />
      {listening ? (
        <span
          aria-hidden
          className="absolute end-1 top-1 size-1.5 animate-pulse rounded-full bg-destructive"
        />
      ) : null}
    </Button>
  );
}

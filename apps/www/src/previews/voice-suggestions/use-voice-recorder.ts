'use client';

import type { Editor } from 'platejs/react';
import * as React from 'react';

import {
  type VoiceDemoTake,
  type VoiceNoteRecord,
  type VoiceTarget,
  applyVoiceFeedbackToEditor,
  buildWordTimings,
  generateSpeechWaveform,
  targetKeyOf,
} from './voice-suggestions-engine';

type RecorderPhase =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{
      crossDoc?: boolean;
      elapsedMs: number;
      kind: 'recording';
      live: boolean;
      target: VoiceTarget;
      transcript: string;
    }>;

type SpeechRec = {
  addEventListener: (
    t: 'end' | 'error' | 'result',
    fn: (e: { results?: ArrayLike<{ 0?: { transcript?: string } }> }) => void,
    o?: { once?: boolean; signal?: AbortSignal }
  ) => void;
  start: () => void;
  stop: () => void;
};

const startSpeech = (onText: (t: string) => void, onError: () => void) => {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as Record<
    string,
    (new () => SpeechRec) | undefined
  >;
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  if (!Ctor) return null;
  const rec = new Ctor();
  const ac = new AbortController();
  Object.assign(rec, { continuous: true, interimResults: true, lang: 'en-US' });
  rec.addEventListener(
    'result',
    (e) =>
      e.results &&
      onText(
        Array.from(e.results, (r) => r[0]?.transcript ?? '')
          .join(' ')
          .replaceAll(/\s+/g, ' ')
          .trim()
      ),
    { signal: ac.signal }
  );
  rec.addEventListener('error', onError, { signal: ac.signal });
  rec.start();
  const stop = () => {
    try {
      rec.stop();
    } catch {
      // Already stopped.
    }
  };
  return {
    cancel: () => {
      ac.abort();
      stop();
    },
    finish: () =>
      new Promise<void>((resolve) => {
        const done = () => {
          window.clearTimeout(timer);
          ac.abort();
          resolve();
        };
        const timer = window.setTimeout(done, 250);
        rec.addEventListener('end', done, { once: true, signal: ac.signal });
        stop();
      }),
  };
};

export function useVoiceRecorder(
  props: Readonly<{
    activeTarget: VoiceTarget | null;
    branchOpen: boolean;
    crossDocTake: Readonly<{ durationMs: number; transcript: string }>;
    docId: string;
    editor: Editor;
    nextNoteId: () => string;
    onAddNote: (note: VoiceNoteRecord) => void;
    onSelectTargetKey: (key: string) => void;
    onStageCrossDoc: (transcript: string) => boolean;
    targets: readonly VoiceTarget[];
  }>
) {
  const [phase, setPhase] = React.useState<RecorderPhase>({ kind: 'idle' });
  const [activeNoteId, setActiveNoteId] = React.useState<string | null>(null);
  const [manualOpen, setManualOpen] = React.useState(false);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const refs = React.useRef({
    holdingSpace: false,
    liveText: '',
    speech: null as ReturnType<typeof startSpeech>,
    start: 0,
    timer: null as number | null,
  });

  const stopTimers = () => {
    if (refs.current.timer !== null) window.clearInterval(refs.current.timer);
    refs.current.timer = null;
    refs.current.speech?.cancel();
    refs.current.speech = null;
  };
  React.useEffect(() => stopTimers, []);

  const submit = async (
    target: VoiceTarget,
    raw: string,
    durationMs: number,
    crossDocOnly = false
  ) => {
    stopTimers();
    refs.current.holdingSpace = false;
    const clean = raw.trim();
    setPhase({ kind: 'idle' });
    setManualOpen(false);
    if (!clean) {
      setStatusMessage('No speech detected. Type a command or pick a take.');
      return;
    }
    if (!props.branchOpen && props.onStageCrossDoc(clean)) {
      setStatusMessage('Staged a cross-doc voice branch');
      return;
    }
    if (crossDocOnly) {
      setStatusMessage('No cross-doc edits matched that take');
      return;
    }

    const id = props.nextNoteId();
    const words = buildWordTimings(clean, durationMs);
    const ms = words.at(-1)?.endMs ?? Math.max(1200, Math.round(durationMs));
    const waveform = generateSpeechWaveform(clean);
    const { suggestions, threadId } = await applyVoiceFeedbackToEditor(
      props.editor,
      target,
      clean,
      words,
      { noteId: id }
    );
    props.onAddNote({
      docId: props.docId,
      durationMs: ms,
      id,
      suggestions,
      target,
      waveform,
      words,
    });
    setActiveNoteId(id);
    props.onSelectTargetKey(targetKeyOf(target));
    setStatusMessage(
      suggestions.length > 0
        ? `Proposed ${suggestions.length} tracked ${suggestions.length === 1 ? 'edit' : 'edits'} on ${target.label}`
        : threadId
          ? `Added voice comment on ${target.label}`
          : `No matching edit found on ${target.label}`
    );
  };

  const begin = (
    target: VoiceTarget,
    sim?: Readonly<{
      autoFinish?: boolean;
      crossDoc?: boolean;
      durationMs: number;
      transcript: string;
    }>
  ) => {
    const live = !sim;
    setStatusMessage(null);
    setManualOpen(false);
    refs.current.liveText = '';
    refs.current.start = performance.now();

    if (live) {
      const fallback = (msg: string) => {
        setStatusMessage(msg);
        setManualOpen(true);
      };
      try {
        refs.current.speech = startSpeech(
          (text) => {
            refs.current.liveText = text;
            setPhase((c) =>
              c.kind === 'recording' ? { ...c, transcript: text } : c
            );
          },
          () => fallback('Speech error. Type your command below.')
        );
        if (!refs.current.speech) {
          fallback('Browser speech unavailable. Type or tap a take.');
        }
      } catch {
        fallback('Mic unavailable. Type a command or tap a take.');
      }
    }

    const words = sim ? buildWordTimings(sim.transcript, sim.durationMs) : [];
    const stepMs = Math.max(
      95,
      Math.min(165, Math.round(1350 / Math.max(1, words.length)))
    );
    const finishMs = (words.length + 2) * stepMs;
    setPhase({
      crossDoc: sim?.crossDoc,
      elapsedMs: 0,
      kind: 'recording',
      live,
      target,
      transcript: '',
    });
    refs.current.timer = window.setInterval(() => {
      const elapsedMs = performance.now() - refs.current.start;
      if (sim?.autoFinish && elapsedMs >= finishMs) {
        void submit(
          target,
          sim.transcript,
          sim.durationMs,
          Boolean(sim.crossDoc)
        );
        return;
      }
      const spoken = sim
        ? words
            .slice(0, Math.min(words.length, Math.floor(elapsedMs / stepMs)))
            .map((w) => w.text)
            .join(' ')
        : undefined;
      setPhase((c) =>
        c.kind === 'recording'
          ? {
              ...c,
              elapsedMs,
              ...(spoken !== undefined ? { transcript: spoken } : {}),
            }
          : c
      );
    }, 85);
  };

  const onSpace = React.useEffectEvent((e: KeyboardEvent) => {
    if (e.code !== 'Space' || !props.activeTarget) return;
    if (e.type === 'keyup') {
      if (!refs.current.holdingSpace) return;
      e.preventDefault();
      void submit(
        props.activeTarget,
        props.crossDocTake.transcript,
        props.crossDocTake.durationMs,
        true
      );
      return;
    }
    if (
      e.target instanceof HTMLElement &&
      (e.target.isContentEditable ||
        e.target.closest(
          'input, textarea, select, button, a, [role="button"], [role="tab"], [role="slider"], [contenteditable="true"]'
        ))
    ) {
      return;
    }
    if (refs.current.holdingSpace) {
      e.preventDefault();
      return;
    }
    if (e.repeat || phase.kind !== 'idle' || props.branchOpen) return;
    refs.current.holdingSpace = true;
    e.preventDefault();
    begin(props.activeTarget, { crossDoc: true, ...props.crossDocTake });
  });

  const cancelRecording = () => {
    refs.current.holdingSpace = false;
    stopTimers();
    setPhase({ kind: 'idle' });
    setStatusMessage(null);
  };

  const onBlur = React.useEffectEvent(() => {
    if (refs.current.holdingSpace) cancelRecording();
  });

  React.useEffect(() => {
    window.addEventListener('keydown', onSpace);
    window.addEventListener('keyup', onSpace);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onSpace);
      window.removeEventListener('keyup', onSpace);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const elapsed = () =>
    Math.max(1200, Math.round(performance.now() - refs.current.start));

  return {
    activeNoteId,
    cancelRecording,
    manualOpen,
    phase,
    runCrossDocTake: () => {
      if (props.activeTarget && phase.kind === 'idle' && !props.branchOpen) {
        begin(props.activeTarget, {
          autoFinish: true,
          crossDoc: true,
          ...props.crossDocTake,
        });
      }
    },
    runDemoTake: (take: VoiceDemoTake) => {
      if (phase.kind !== 'idle' || props.branchOpen) return;
      const target = props.targets.find(
        (t) => targetKeyOf(t) === take.targetKey
      );
      if (!target) return;
      props.onSelectTargetKey(take.targetKey);
      begin(target, { autoFinish: true, ...take });
    },
    setActiveNoteId,
    setManualOpen,
    setStatusMessage,
    startLiveRecording: () => {
      if (props.activeTarget && phase.kind === 'idle') {
        begin(props.activeTarget);
      }
    },
    statusMessage,
    stopLiveRecording: () => {
      if (phase.kind !== 'recording') return;
      const { target, transcript } = phase;
      const { speech } = refs.current;
      refs.current.speech = null;
      stopTimers();
      void (async () => {
        await speech?.finish();
        await submit(target, refs.current.liveText || transcript, elapsed());
      })();
    },
    submitManual: (text: string) => {
      const target =
        phase.kind === 'recording' ? phase.target : props.activeTarget;
      if (props.branchOpen || !target || !text.trim()) return;
      const ms =
        phase.kind === 'recording'
          ? elapsed()
          : (buildWordTimings(text).at(-1)?.endMs ?? 2400);
      void submit(target, text, ms);
    },
  };
}

export type VoiceRecorderState = ReturnType<typeof useVoiceRecorder>;

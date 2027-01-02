'use client';

import type { DocId } from 'platejs/labs/workspace';
import type { Editor } from 'platejs/react';
import * as React from 'react';

import {
  type VoiceNoteRecord,
  type VoiceSampleTake,
  applyVoiceFeedbackToEditor,
  buildWordTimings,
  generateSpeechWaveform,
  readVoiceTargets,
  resampleLevels,
  resolveVoiceTarget,
  targetKeyOf,
} from './voice-suggestions-engine';

export const LIVE_BAR_COUNT = 16;

const TICK_MS = 80;
const FINAL_RESULT_GRACE_MS = 250;
/** An ignored mic prompt or a silent speech service ends as a sample. */
const SILENT_TAKE_MS = 10_000;
const SILENCE: readonly number[] = Array.from(
  { length: LIVE_BAR_COUNT },
  () => 0
);

type RecorderPhase =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{
      elapsedMs: number;
      kind: 'recording';
      /** Newest microphone levels, 0 to 1. Stays at zero without a microphone. */
      levels: readonly number[];
      listening: boolean;
      sample: Readonly<{ badge: string; take: VoiceSampleTake }> | null;
      transcript: string;
    }>;

type LiveTake = {
  readonly controller: AbortController;
  readonly levels: number[];
  mic: Awaited<ReturnType<typeof openMic>> | null;
  speech: SpeechRec | null;
  readonly startedAt: number;
  text: string;
};

type SpeechRecEvent = Readonly<{
  error?: string;
  results?: ArrayLike<{ 0?: { transcript?: string } }>;
}>;

type SpeechRec = {
  abort: () => void;
  addEventListener: (
    type: 'end' | 'error' | 'result',
    listener: (event: SpeechRecEvent) => void,
    options: { signal: AbortSignal }
  ) => void;
  start: () => void;
  stop: () => void;
};

const SPEECH_ERROR_REASONS: Readonly<Record<string, string>> = {
  'audio-capture': 'no mic',
  network: 'speech offline',
  'no-speech': 'no speech heard',
  'not-allowed': 'mic blocked',
  'service-not-allowed': 'mic blocked',
};

const readSpeechRecognition = () => {
  const scope = window as unknown as Record<
    string,
    (new () => SpeechRec) | undefined
  >;
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
};

const openMic = async (signal: AbortSignal) => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const context = new AudioContext();
  const close = () => {
    for (const track of stream.getTracks()) track.stop();
    void context.close();
  };
  if (signal.aborted) close();
  else signal.addEventListener('abort', close, { once: true });

  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);

  return {
    /** Loudness right now, 0 to 1. */
    level: () => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      return Math.min(1, Math.sqrt(sum / samples.length) * 7);
    },
  };
};

const every = (take: LiveTake, tick: (elapsedMs: number) => void) => {
  const timer = window.setInterval(
    () => tick(performance.now() - take.startedAt),
    TICK_MS
  );
  take.controller.signal.addEventListener(
    'abort',
    () => window.clearInterval(timer),
    { once: true }
  );
};

export function useVoiceRecorder(
  props: Readonly<{
    docId: DocId;
    editorOf: (docId: DocId) => Editor | null;
    nextNoteId: () => string;
    onAddNote: (note: VoiceNoteRecord) => void;
    onSelectDoc: (docId: DocId) => void;
    onStage: (transcript: string, badge: string | null) => boolean;
    onStart: () => void;
    /** Sample that still has something to change, or null when all are used. */
    pickSample: () => VoiceSampleTake | null;
  }>
) {
  const [phase, setPhase] = React.useState<RecorderPhase>({ kind: 'idle' });
  const [manualOpen, setManualOpen] = React.useState(false);
  const [status, setStatus] = React.useState<Readonly<{
    failed: boolean;
    text: string;
  }> | null>(null);
  const takeRef = React.useRef<LiveTake | null>(null);

  const release = () => {
    takeRef.current?.controller.abort();
    takeRef.current = null;
  };
  React.useEffect(() => release, []);

  const begin = (
    sample: Extract<RecorderPhase, { sample: unknown }>['sample']
  ) => {
    release();
    props.onStart();
    const take: LiveTake = {
      controller: new AbortController(),
      levels: [],
      mic: null,
      speech: null,
      startedAt: performance.now(),
      text: '',
    };
    takeRef.current = take;
    setStatus(null);
    setManualOpen(false);
    setPhase({
      elapsedMs: 0,
      kind: 'recording',
      levels: SILENCE,
      listening: false,
      sample,
      transcript: '',
    });
    return take;
  };

  const patchRecording = (
    patch: Partial<Extract<RecorderPhase, { kind: 'recording' }>>
  ) =>
    setPhase((current) =>
      current.kind === 'recording' ? { ...current, ...patch } : current
    );

  const submit = async (
    take: Readonly<{
      badge: string | null;
      durationMs: number;
      levels?: readonly number[];
      target: VoiceSampleTake['target'];
      transcript: string;
    }>
  ) => {
    release();
    setPhase({ kind: 'idle' });
    setManualOpen(false);

    const { badge, target: pinned, transcript } = take;
    if (!pinned && props.onStage(transcript, badge)) {
      setStatus({
        failed: false,
        text: 'Staged a voice branch across 2 files',
      });
      return;
    }

    const docId = pinned?.docId ?? props.docId;
    const editor = props.editorOf(docId);
    const target =
      editor &&
      (pinned
        ? readVoiceTargets(editor).find((t) => targetKeyOf(t) === pinned.key)
        : resolveVoiceTarget(editor, transcript));
    if (!editor || !target) {
      setStatus({
        failed: true,
        text: 'Nothing left to edit. Reset to replay.',
      });
      return;
    }

    const id = props.nextNoteId();
    const words = buildWordTimings(transcript, take.durationMs);
    const { suggestions } = await applyVoiceFeedbackToEditor(
      editor,
      target,
      transcript,
      words,
      { noteId: id }
    );
    props.onAddNote({
      badge,
      docId,
      durationMs: words.at(-1)?.endMs ?? take.durationMs,
      id,
      suggestions,
      target,
      waveform: take.levels?.some((level) => level > 0)
        ? resampleLevels(take.levels)
        : generateSpeechWaveform(transcript),
      words,
    });
    setStatus(
      suggestions.length > 0
        ? {
            failed: false,
            text: `Proposed ${suggestions.length} tracked ${suggestions.length === 1 ? 'edit' : 'edits'} on ${target.label}`,
          }
        : { failed: true, text: 'Nothing new to change. Saved as a comment.' }
    );
  };

  const submitSample = ({
    badge,
    take,
  }: Readonly<{ badge: string; take: VoiceSampleTake }>) =>
    submit({ ...take, badge });

  const playSample = (sample: VoiceSampleTake | null, badge: string) => {
    if (!sample) {
      release();
      setPhase({ kind: 'idle' });
      setStatus({
        failed: true,
        text: 'Nothing left to edit. Reset to replay.',
      });
      return;
    }
    if (sample.target) props.onSelectDoc(sample.target.docId);

    const words = sample.transcript.split(' ');
    const stepMs = Math.max(95, Math.min(165, 1350 / words.length));
    every(begin({ badge, take: sample }), (elapsedMs) => {
      if (elapsedMs >= (words.length + 2) * stepMs) {
        void submitSample({ badge, take: sample });
        return;
      }
      patchRecording({
        elapsedMs,
        transcript: words.slice(0, Math.floor(elapsedMs / stepMs)).join(' '),
      });
    });
  };

  /** End a live take. A take without words becomes a labeled sample. */
  const land = (take: LiveTake, reason: string) => {
    if (takeRef.current !== take) return;
    if (!take.text) {
      playSample(props.pickSample(), `Sample take (${reason})`);
      return;
    }
    void submit({
      badge: null,
      durationMs: Math.max(1200, performance.now() - take.startedAt),
      levels: take.levels,
      target: null,
      transcript: take.text,
    });
  };

  const listen = async (take: LiveTake, Recognition: new () => SpeechRec) => {
    const { signal } = take.controller;
    try {
      take.mic = await openMic(signal);
      if (signal.aborted) return;
      patchRecording({ listening: true });

      const speech = new Recognition();
      take.speech = speech;
      Object.assign(speech, {
        continuous: true,
        interimResults: true,
        lang: 'en-US',
      });
      speech.addEventListener(
        'result',
        ({ results }) => {
          if (!results) return;
          take.text = Array.from(results, (r) => r[0]?.transcript ?? '')
            .join(' ')
            .replaceAll(/\s+/g, ' ')
            .trim();
          patchRecording({ transcript: take.text });
        },
        { signal }
      );
      speech.addEventListener(
        'error',
        ({ error = '' }) =>
          land(take, SPEECH_ERROR_REASONS[error] ?? 'speech unavailable'),
        { signal }
      );
      speech.addEventListener('end', () => land(take, 'no speech heard'), {
        signal,
      });
      signal.addEventListener('abort', () => speech.abort(), { once: true });
      speech.start();
    } catch (error) {
      land(
        take,
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'mic blocked'
          : 'no mic'
      );
    }
  };

  return {
    cancel: () => {
      release();
      setPhase({ kind: 'idle' });
    },
    manualOpen,
    phase,
    playSample: (sample: VoiceSampleTake) => playSample(sample, 'Sample'),
    record: () => {
      const Recognition = readSpeechRecognition();
      if (!Recognition) {
        playSample(props.pickSample(), 'Sample take (no speech support)');
        return;
      }
      const take = begin(null);
      every(take, (elapsedMs) => {
        if (!take.text && elapsedMs > SILENT_TAKE_MS) {
          land(take, take.speech ? 'no speech heard' : 'no mic');
          return;
        }
        const level = take.mic?.level() ?? 0;
        take.levels.push(level);
        setPhase((current) =>
          current.kind === 'recording'
            ? {
                ...current,
                elapsedMs,
                levels: [...current.levels.slice(1), level],
              }
            : current
        );
      });
      void listen(take, Recognition);
    },
    setManualOpen,
    status,
    stop: () => {
      if (phase.kind !== 'recording') return;
      if (phase.sample) {
        void submitSample(phase.sample);
        return;
      }
      const take = takeRef.current;
      if (!take) return;
      if (!take.speech) {
        land(take, 'no mic');
        return;
      }
      // Recognition delivers its last words after stop, then ends the take.
      take.speech.stop();
      window.setTimeout(
        () => land(take, 'no speech heard'),
        FINAL_RESULT_GRACE_MS
      );
    },
    submitManual: (text: string) => {
      const transcript = text.trim();
      if (!transcript) return;
      props.onStart();
      void submit({
        badge: 'Typed',
        durationMs: buildWordTimings(transcript).at(-1)?.endMs ?? 2400,
        target: null,
        transcript,
      });
    },
  };
}

export type VoiceRecorderState = ReturnType<typeof useVoiceRecorder>;

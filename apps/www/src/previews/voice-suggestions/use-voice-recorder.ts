'use client';

import type { Editor } from 'platejs/react';
import * as React from 'react';

import {
  applyVoiceFeedbackToEditor,
  buildWordTimings,
  createSynthesizedVoiceBlob,
  generateSpeechWaveform,
  resampleWaveform,
  type VoiceDemoTake,
  type VoiceNoteRecord,
  type VoiceTarget,
} from './voice-suggestions-engine';
import {
  type RecorderPhase,
  type VoiceCrossDocOptions,
  targetKeyOf,
} from './voice-suggestions-shared';

type SpeechRecognitionEventLike = Readonly<{
  results: ReadonlyArray<
    Readonly<{
      0?: Readonly<{ transcript?: string }>;
      isFinal?: boolean;
    }>
  >;
}>;

type SpeechRecognitionLike = {
  addEventListener: (
    type: 'end' | 'error' | 'result',
    listener: (event: SpeechRecognitionEventLike) => void,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => void;
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  removeEventListener: (
    type: 'end' | 'error' | 'result',
    listener: (event: SpeechRecognitionEventLike) => void
  ) => void;
  start: () => void;
  stop: () => void;
};

type SpeechRecognitionConstructorLike = new () => SpeechRecognitionLike;

const LIVE_BAR_COUNT = 22;

const isTypingTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest('input, textarea, select, [contenteditable="true"]') !==
      null);

const getSpeechRecognitionConstructor = ():
  | SpeechRecognitionConstructorLike
  | undefined => {
  if (typeof window === 'undefined') return undefined;

  const speechWindow = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructorLike;
    webkitSpeechRecognition?: SpeechRecognitionConstructorLike;
  };

  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
};

const createSpeechRecognitionSession = (
  SpeechRecognitionCtor: SpeechRecognitionConstructorLike,
  onTranscript: (transcript: string) => void,
  onError: () => void
): Readonly<{ stop: () => void }> => {
  const recognition = new SpeechRecognitionCtor();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = 'en-US';

  const handleResult = (event: SpeechRecognitionEventLike) => {
    const assembled = Array.from(event.results)
      .map((result) => result[0]?.transcript ?? '')
      .join(' ')
      .replaceAll(/\s+/g, ' ')
      .trim();

    onTranscript(assembled);
  };

  recognition.addEventListener('result', handleResult);
  recognition.addEventListener('error', onError);
  recognition.start();

  return {
    stop() {
      recognition.removeEventListener('result', handleResult);
      recognition.removeEventListener('error', onError);
      try {
        recognition.stop();
      } catch {
        // Recognition may already be stopped.
      }
    },
  };
};

export function useVoiceRecorder({
  active,
  activeTarget,
  branchOpen,
  crossDoc,
  editor,
  onNoteCommitted,
  onSelectTargetKey,
  targets,
}: Readonly<{
  active: boolean;
  activeTarget: VoiceTarget | null;
  branchOpen: boolean;
  crossDoc?: VoiceCrossDocOptions;
  editor: Editor;
  onNoteCommitted: () => void;
  onSelectTargetKey: (key: string) => void;
  targets: readonly VoiceTarget[];
}>) {
  const [phase, setPhase] = React.useState<RecorderPhase>({ kind: 'idle' });
  const [notes, setNotes] = React.useState<readonly VoiceNoteRecord[]>([]);
  const [activeNoteId, setActiveNoteId] = React.useState<string | null>(null);
  const [manualComposerOpen, setManualComposerOpen] = React.useState(false);
  const [manualTranscript, setManualTranscript] = React.useState('');
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);

  const mediaRecorderRef = React.useRef<MediaRecorder | null>(null);
  const mediaStreamRef = React.useRef<MediaStream | null>(null);
  const audioContextRef = React.useRef<AudioContext | null>(null);
  const speechSessionRef = React.useRef<Readonly<{ stop: () => void }> | null>(
    null
  );
  const chunksRef = React.useRef<Blob[]>([]);
  const rmsSamplesRef = React.useRef<number[]>([]);
  const liveTranscriptRef = React.useRef('');
  const recordingStartRef = React.useRef(0);
  const timerRef = React.useRef<number | null>(null);
  const simTimersRef = React.useRef<number[]>([]);
  const noteSeqRef = React.useRef(1);
  const createdUrlsRef = React.useRef<string[]>([]);
  const holdingSpaceRef = React.useRef(false);

  const cleanupTimers = React.useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }

    for (const id of simTimersRef.current) {
      window.clearTimeout(id);
    }

    simTimersRef.current = [];
  }, []);

  const stopLiveHardware = React.useCallback(() => {
    speechSessionRef.current?.stop();
    speechSessionRef.current = null;

    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== 'inactive'
    ) {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // Recorder already halted.
      }
    }

    for (const track of mediaStreamRef.current?.getTracks() ?? []) {
      track.stop();
    }
    mediaStreamRef.current = null;

    if (audioContextRef.current) {
      void audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
  }, []);

  React.useEffect(
    () => () => {
      cleanupTimers();
      stopLiveHardware();

      for (const url of createdUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      createdUrlsRef.current = [];
    },
    [cleanupTimers, stopLiveHardware]
  );

  const commitVoiceNote = React.useCallback(
    async ({
      audioBlob,
      durationMs,
      target,
      transcript,
      waveform,
    }: Readonly<{
      audioBlob: Blob | null;
      durationMs: number;
      target: VoiceTarget;
      transcript: string;
      waveform: readonly number[];
    }>) => {
      const cleanTranscript = transcript.trim();

      if (!cleanTranscript) {
        setPhase({ kind: 'idle' });
        setStatusMessage(
          'No speech detected — try speaking or pick a sample take.'
        );
        return;
      }

      setPhase({ kind: 'processing', target, transcript: cleanTranscript });

      const noteId = `voice-${noteSeqRef.current}`;
      noteSeqRef.current += 1;

      const words = buildWordTimings(cleanTranscript, durationMs);
      const effectiveDuration =
        words.at(-1)?.endMs ?? Math.max(1200, Math.round(durationMs));
      const blob =
        audioBlob ?? createSynthesizedVoiceBlob(effectiveDuration, waveform);
      const audioUrl = URL.createObjectURL(blob);
      createdUrlsRef.current.push(audioUrl);

      const { suggestions, threadId } = await applyVoiceFeedbackToEditor(
        editor,
        target,
        cleanTranscript,
        words,
        { durationMs: effectiveDuration, noteId, waveform }
      );

      const record: VoiceNoteRecord = {
        audioUrl,
        authorId: editor.userId ?? 'alice',
        createdAt: new Date().toISOString(),
        durationMs: effectiveDuration,
        id: noteId,
        suggestions,
        target,
        threadId,
        transcript: cleanTranscript,
        waveform,
        words,
      };

      setNotes((current) => [record, ...current]);
      setActiveNoteId(noteId);
      onSelectTargetKey(targetKeyOf(target));
      setPhase({ kind: 'idle' });
      onNoteCommitted();

      if (suggestions.length > 0) {
        setStatusMessage(
          suggestions.length === 1
            ? `Proposed 1 tracked edit on ${target.label}`
            : `Proposed ${suggestions.length} tracked edits on ${target.label}`
        );
      } else {
        setStatusMessage(`Pinned voice comment to ${target.label}`);
      }
    },
    [editor, onNoteCommitted, onSelectTargetKey]
  );

  const startLiveRecording = React.useCallback(
    async (explicitTarget?: VoiceTarget) => {
      const target = explicitTarget ?? activeTarget;

      if (!target || phase.kind !== 'idle') return;

      onSelectTargetKey(targetKeyOf(target));
      setStatusMessage(null);
      setManualComposerOpen(false);
      liveTranscriptRef.current = '';
      chunksRef.current = [];
      rmsSamplesRef.current = [];
      recordingStartRef.current = performance.now();

      const SpeechRecognitionCtor = getSpeechRecognitionConstructor();
      let micNotice: string | null = null;
      let analyser: AnalyserNode | null = null;

      if (
        typeof navigator !== 'undefined' &&
        navigator.mediaDevices?.getUserMedia
      ) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: true,
          });
          mediaStreamRef.current = stream;

          const recorder = new MediaRecorder(stream);
          mediaRecorderRef.current = recorder;
          recorder.ondataavailable = (event) => {
            if (event.data.size > 0) chunksRef.current.push(event.data);
          };
          recorder.start(120);

          const AudioCtx = window.AudioContext;

          if (AudioCtx) {
            const audioContext = new AudioCtx();
            audioContextRef.current = audioContext;
            const source = audioContext.createMediaStreamSource(stream);
            analyser = audioContext.createAnalyser();
            analyser.fftSize = 128;
            source.connect(analyser);
          }
        } catch {
          micNotice =
            'Mic unavailable — type or edit your spoken note below, or tap a sample take.';
          setManualComposerOpen(true);
        }
      } else {
        micNotice =
          'Live mic requires HTTPS or localhost — type a note or tap a sample take.';
        setManualComposerOpen(true);
      }

      if (SpeechRecognitionCtor && !micNotice) {
        try {
          speechSessionRef.current = createSpeechRecognitionSession(
            SpeechRecognitionCtor,
            (assembled) => {
              liveTranscriptRef.current = assembled;
              setPhase((current) =>
                current.kind === 'recording'
                  ? { ...current, transcript: assembled }
                  : current
              );
            },
            () => {
              setPhase((current) =>
                current.kind === 'recording'
                  ? {
                      ...current,
                      notice: 'Audio recording — edit transcript if needed.',
                    }
                  : current
              );
            }
          );
        } catch {
          micNotice = 'Audio recording — type your command below when ready.';
        }
      } else if (!micNotice) {
        micNotice =
          'Audio recording (browser STT unavailable) — type your command below.';
        setManualComposerOpen(true);
      }

      setPhase({
        elapsedMs: 0,
        kind: 'recording',
        levels: Array.from({ length: LIVE_BAR_COUNT }, () => 0.16),
        mode: 'live',
        notice: micNotice,
        target,
        transcript: '',
      });

      const freqData = analyser
        ? new Uint8Array(analyser.frequencyBinCount)
        : null;

      timerRef.current = window.setInterval(() => {
        const elapsedMs = performance.now() - recordingStartRef.current;
        let level = 0.22;

        if (analyser && freqData) {
          analyser.getByteFrequencyData(freqData);
          let sum = 0;

          for (const value of freqData) {
            sum += value;
          }

          level = Math.min(1, Math.max(0.14, sum / (freqData.length * 110)));
        } else {
          level = Number(
            (0.24 + 0.28 * Math.abs(Math.sin(elapsedMs / 240))).toFixed(2)
          );
        }

        rmsSamplesRef.current.push(level);
        setPhase((current) =>
          current.kind === 'recording'
            ? {
                ...current,
                elapsedMs,
                levels: [...current.levels.slice(1), level],
              }
            : current
        );
      }, 90);
    },
    [activeTarget, onSelectTargetKey, phase.kind]
  );

  const stopLiveRecording = React.useCallback(async () => {
    if (phase.kind !== 'recording') return;

    const { target, transcript } = phase;
    const elapsedMs = Math.max(
      1200,
      Math.round(performance.now() - recordingStartRef.current)
    );
    const finalTranscript = (
      liveTranscriptRef.current ||
      transcript ||
      manualTranscript
    ).trim();

    cleanupTimers();

    const recorder = mediaRecorderRef.current;
    let recordedBlob: Blob | null = null;

    if (recorder && recorder.state !== 'inactive') {
      recordedBlob = await new Promise<Blob | null>((resolve) => {
        recorder.onstop = () => {
          resolve(
            chunksRef.current.length > 0
              ? new Blob(chunksRef.current, {
                  type: recorder.mimeType || 'audio/webm',
                })
              : null
          );
        };
        try {
          recorder.stop();
        } catch {
          resolve(null);
        }
      });
    }

    stopLiveHardware();

    const waveform =
      rmsSamplesRef.current.length >= 6
        ? resampleWaveform(rmsSamplesRef.current)
        : generateSpeechWaveform(finalTranscript);

    setManualTranscript('');
    setManualComposerOpen(false);

    if (crossDoc?.onStage(finalTranscript)) {
      setPhase({ kind: 'idle' });
      setStatusMessage('Staged a cross-doc voice branch');
      return;
    }

    await commitVoiceNote({
      audioBlob: recordedBlob,
      durationMs: elapsedMs,
      target,
      transcript: finalTranscript,
      waveform,
    });
  }, [
    cleanupTimers,
    commitVoiceNote,
    crossDoc,
    manualTranscript,
    phase,
    stopLiveHardware,
  ]);

  const cancelRecording = React.useCallback(() => {
    holdingSpaceRef.current = false;
    cleanupTimers();
    stopLiveHardware();
    setPhase({ kind: 'idle' });
    setStatusMessage(null);
  }, [cleanupTimers, stopLiveHardware]);

  /**
   * Stream a pre-authored take through the same live waveform and word-by-word
   * transcript as a real recording. `onDone` runs when the take finishes on
   * its own; without it the take keeps listening until the caller stops it.
   */
  const streamTake = React.useCallback(
    ({
      crossDocMode,
      durationMs,
      onDone,
      target,
      transcript,
    }: Readonly<{
      crossDocMode?: 'hold' | 'tap';
      durationMs: number;
      onDone?: (waveform: readonly number[]) => void;
      target: VoiceTarget;
      transcript: string;
    }>) => {
      const waveform = generateSpeechWaveform(transcript);
      const words = buildWordTimings(transcript, durationMs);
      const streamStepMs = Math.max(
        95,
        Math.min(165, Math.round(1350 / Math.max(1, words.length)))
      );

      setStatusMessage(null);
      setManualComposerOpen(false);
      recordingStartRef.current = performance.now();
      setPhase({
        crossDoc: crossDocMode,
        elapsedMs: 0,
        kind: 'recording',
        levels: Array.from({ length: LIVE_BAR_COUNT }, () => 0.16),
        mode: 'simulated',
        notice: null,
        target,
        transcript: '',
      });

      let barCursor = 0;

      timerRef.current = window.setInterval(() => {
        const nextBar = waveform[barCursor % waveform.length] ?? 0.35;
        barCursor += 1;

        setPhase((current) =>
          current.kind === 'recording'
            ? {
                ...current,
                elapsedMs: performance.now() - recordingStartRef.current,
                levels: [...current.levels.slice(1), nextBar],
              }
            : current
        );
      }, 85);

      words.forEach((word, index) => {
        const timeoutId = window.setTimeout(
          () => {
            const spokenSoFar = words
              .slice(0, index + 1)
              .map((entry) => entry.text)
              .join(' ');

            setPhase((current) =>
              current.kind === 'recording'
                ? { ...current, transcript: spokenSoFar }
                : current
            );
          },
          (index + 1) * streamStepMs
        );

        simTimersRef.current.push(timeoutId);
      });

      if (!onDone) return;

      const finishId = window.setTimeout(
        () => {
          cleanupTimers();
          onDone(waveform);
        },
        (words.length + 2) * streamStepMs
      );

      simTimersRef.current.push(finishId);
    },
    [cleanupTimers]
  );

  const runDemoTake = React.useCallback(
    (take: VoiceDemoTake) => {
      if (phase.kind !== 'idle' || branchOpen) return;

      const resolvedTarget =
        targets.find(
          (item) => targetKeyOf(item) === targetKeyOf(take.target)
        ) ?? take.target;

      onSelectTargetKey(targetKeyOf(resolvedTarget));
      streamTake({
        durationMs: take.durationMs,
        onDone: (waveform) =>
          void commitVoiceNote({
            audioBlob: null,
            durationMs: take.durationMs,
            target: resolvedTarget,
            transcript: take.transcript,
            waveform,
          }),
        target: resolvedTarget,
        transcript: take.transcript,
      });
    },
    [
      branchOpen,
      commitVoiceNote,
      onSelectTargetKey,
      phase.kind,
      streamTake,
      targets,
    ]
  );

  const finishCrossDocTake = React.useCallback(
    (transcript: string) => {
      cleanupTimers();
      holdingSpaceRef.current = false;
      setPhase({ kind: 'idle' });

      if (!crossDoc) return;

      setStatusMessage(
        crossDoc.onStage(transcript)
          ? 'Staged a cross-doc voice branch'
          : 'No cross-doc edits matched that take'
      );
    },
    [cleanupTimers, crossDoc]
  );

  const runCrossDocTake = React.useCallback(
    (mode: 'hold' | 'tap'): boolean => {
      if (!crossDoc || !activeTarget || phase.kind !== 'idle' || branchOpen) {
        return false;
      }

      const { take } = crossDoc;

      streamTake({
        crossDocMode: mode,
        durationMs: take.durationMs,
        onDone:
          mode === 'tap'
            ? () => finishCrossDocTake(take.transcript)
            : undefined,
        target: activeTarget,
        transcript: take.transcript,
      });

      return true;
    },
    [
      activeTarget,
      branchOpen,
      crossDoc,
      finishCrossDocTake,
      phase.kind,
      streamTake,
    ]
  );

  const onSpaceDown = React.useEffectEvent((event: KeyboardEvent) => {
    if (event.code !== 'Space' || isTypingTarget(event.target)) return;
    if (holdingSpaceRef.current) {
      event.preventDefault();
      return;
    }
    if (event.repeat || !runCrossDocTake('hold')) return;

    holdingSpaceRef.current = true;
    event.preventDefault();
  });

  const onSpaceUp = React.useEffectEvent((event: KeyboardEvent) => {
    if (event.code !== 'Space' || !holdingSpaceRef.current || !crossDoc) {
      return;
    }

    event.preventDefault();
    finishCrossDocTake(crossDoc.take.transcript);
  });

  const holdSpaceEnabled = active && crossDoc !== undefined;

  // Hold Space anywhere outside a text surface to speak the cross-doc take;
  // releasing Space stages it in a workspace branch.
  React.useEffect(() => {
    if (!holdSpaceEnabled) return undefined;

    window.addEventListener('keydown', onSpaceDown);
    window.addEventListener('keyup', onSpaceUp);

    return () => {
      window.removeEventListener('keydown', onSpaceDown);
      window.removeEventListener('keyup', onSpaceUp);
    };
  }, [holdSpaceEnabled]);

  const handleManualSubmit = React.useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();

      const target = phase.kind === 'recording' ? phase.target : activeTarget;
      const text = manualTranscript.trim();

      if (!target || !text) return;

      if (phase.kind === 'recording') {
        liveTranscriptRef.current = text;
        await stopLiveRecording();
        return;
      }

      if (crossDoc && !branchOpen && crossDoc.onStage(text)) {
        setManualTranscript('');
        setManualComposerOpen(false);
        setStatusMessage('Staged a cross-doc voice branch');
        return;
      }

      const words = buildWordTimings(text);
      const durationMs = words.at(-1)?.endMs ?? 2400;
      const waveform = generateSpeechWaveform(text);

      setManualTranscript('');
      setManualComposerOpen(false);
      await commitVoiceNote({
        audioBlob: null,
        durationMs,
        target,
        transcript: text,
        waveform,
      });
    },
    [
      activeTarget,
      branchOpen,
      commitVoiceNote,
      crossDoc,
      manualTranscript,
      phase,
      stopLiveRecording,
    ]
  );

  return {
    activeNoteId,
    cancelRecording,
    handleManualSubmit,
    manualComposerOpen,
    manualTranscript,
    notes,
    phase,
    runCrossDocTake,
    runDemoTake,
    setActiveNoteId,
    setManualComposerOpen,
    setManualTranscript,
    setStatusMessage,
    startLiveRecording,
    statusMessage,
    stopLiveRecording,
  };
}

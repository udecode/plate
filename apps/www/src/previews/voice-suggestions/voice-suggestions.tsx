'use client';

import { cn } from 'cn';
import {
  AudioLinesIcon,
  CheckIcon,
  FileTextIcon,
  FrameIcon,
  GitBranchIcon,
  KeyboardIcon,
  PauseIcon,
  PlayIcon,
  SquareIcon,
  TypeIcon,
  XIcon,
} from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import { useActiveAuthored, useAuthoredGroups } from 'platejs/authored/react';
import { BaseBoardPlugin } from 'platejs/board';
import {
  type Editor,
  EditorRoot,
  useEditor,
  useEditorScrollElement,
  useEditorSelector,
} from 'platejs/react';
import type { DocId, Workspace } from 'platejs/workspace';
import {
  createWorkspaceBranch,
  type WorkspaceBranch,
} from 'platejs/workspace/history';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  activeWordIndexAt,
  applyVoiceFeedbackToEditor,
  buildWordTimings,
  createSynthesizedVoiceBlob,
  decideVoiceSuggestion,
  formatVoiceDuration,
  generateSpeechWaveform,
  hasPendingVoiceChanges,
  mergeVoiceBranch,
  planCrossDocVoiceEdits,
  readVoiceTargets,
  resampleWaveform,
  stageVoiceBranch,
  type VoiceBranchDoc,
  type VoiceCrossDocTake,
  type VoiceDemoTake,
  type VoiceLinkedSuggestion,
  type VoiceNoteRecord,
  type VoiceSuggestionStatus,
  type VoiceTarget,
  type VoiceVaultFile,
} from '@/previews/voice-suggestions/voice-suggestions-engine';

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

type RecorderPhase =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{
      /** Set while a take addresses several vault docs; `hold` waits for Space release. */
      crossDoc?: 'hold' | 'tap';
      elapsedMs: number;
      kind: 'recording';
      levels: readonly number[];
      mode: 'live' | 'simulated';
      notice: string | null;
      target: VoiceTarget;
      transcript: string;
    }>
  | Readonly<{
      kind: 'processing';
      target: VoiceTarget;
      transcript: string;
    }>;

type MeasuredPin = Readonly<{
  left: number;
  target: VoiceTarget;
  top: number;
}>;

/** Cross-doc voice take wiring supplied by a multi-document host. */
type VoiceCrossDocOptions = Readonly<{
  onStage: (transcript: string) => boolean;
  scope: string;
  take: VoiceCrossDocTake;
}>;

const LIVE_BAR_COUNT = 22;
const EMPTY_DEMO_TAKES: readonly VoiceDemoTake[] = [];

const isTypingTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest('input, textarea, select, [contenteditable="true"]') !==
      null);

function VoiceMicIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={2}
      viewBox="0 0 24 24"
    >
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1={12} x2={12} y1={19} y2={22} />
    </svg>
  );
}

const targetKeyOf = (target: VoiceTarget) =>
  target.kind === 'block'
    ? `block:${target.blockId}`
    : `frame:${target.boardId}:${target.frameId}`;

const sameTarget = (left: VoiceTarget | null, right: VoiceTarget | null) =>
  left !== null && right !== null && targetKeyOf(left) === targetKeyOf(right);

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

/**
 * Interactive Voice-to-Suggestions workspace: pins voice recordings to any
 * document block or embedded board frame, streams live transcripts, lowers
 * spoken instructions into native Plate tracked suggestions, and syncs audio
 * playback word-by-word with inline Accept/Reject controls.
 */
export function VoiceSuggestionsWorkspace({
  active = true,
  branchOpen = false,
  children,
  crossDoc,
  demoTakes = EMPTY_DEMO_TAKES,
  railHeader,
}: {
  /** Whether this workspace is the visible one and owns the Hold Space shortcut. */
  active?: boolean;
  /** Locks single-doc takes while a cross-doc voice branch waits for review. */
  branchOpen?: boolean;
  children: React.ReactNode;
  crossDoc?: VoiceCrossDocOptions;
  demoTakes?: readonly VoiceDemoTake[];
  railHeader?: React.ReactNode;
}) {
  const editor = useEditor();
  const scrollElement = useEditorScrollElement(editor);
  const { setActiveId: setActiveAuthoredId } = useActiveAuthored();
  const authoredGroups = useAuthoredGroups();

  const targets = useEditorSelector((current) => readVoiceTargets(current), {
    dependsOn: 'document',
  });

  const [selectedTargetKey, setSelectedTargetKey] = React.useState<
    string | null
  >(null);
  const [phase, setPhase] = React.useState<RecorderPhase>({ kind: 'idle' });
  const [notes, setNotes] = React.useState<readonly VoiceNoteRecord[]>([]);
  const [activeNoteId, setActiveNoteId] = React.useState<string | null>(null);
  const [manualComposerOpen, setManualComposerOpen] = React.useState(false);
  const [manualTranscript, setManualTranscript] = React.useState('');
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [pins, setPins] = React.useState<readonly MeasuredPin[]>([]);
  const [resolvedStatusOverrides, setResolvedStatusOverrides] = React.useState<
    Readonly<Record<string, VoiceSuggestionStatus>>
  >({});

  const activeTarget = React.useMemo(() => {
    if (targets.length === 0) return null;

    if (selectedTargetKey) {
      const matched = targets.find(
        (target) => targetKeyOf(target) === selectedTargetKey
      );

      if (matched) return matched;
    }

    return (
      targets.find((target) => target.label === 'Paragraph 1') ?? targets[0]
    );
  }, [selectedTargetKey, targets]);

  const overlayRef = React.useRef<HTMLDivElement | null>(null);
  const notesListRef = React.useRef<HTMLDivElement | null>(null);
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

  // Measure block & board frame anchors relative to the overlay viewport so
  // voice pin pills track their owning block or frame header accurately on scroll.
  React.useLayoutEffect(() => {
    const container = scrollElement;
    const overlay = overlayRef.current;

    if (!container || !overlay) return undefined;

    const measure = () => {
      const overlayRect = overlay.getBoundingClientRect();
      const nextPins: MeasuredPin[] = [];

      for (const target of targets) {
        if (target.kind === 'block') {
          const entry = editor.read.nodes.byId(target.blockId);

          if (!entry) continue;

          const domNode = editor.api.dom.resolveDOMNode(entry.key);

          if (!(domNode instanceof HTMLElement)) continue;

          const rect = domNode.getBoundingClientRect();
          const rightGutterSpace = overlayRect.right - rect.right;
          const top =
            rightGutterSpace >= 120
              ? rect.top - overlayRect.top + 2
              : rect.top - overlayRect.top - 24;

          if (top < 0 || top > overlayRect.height - 20) continue;

          nextPins.push({
            left:
              rightGutterSpace >= 120
                ? rect.right - overlayRect.left + 32
                : Math.max(8, rect.right - overlayRect.left - 110),
            target,
            top: Math.max(4, top),
          });
          continue;
        }

        const boardEntry = editor.read.nodes.byId(target.boardId);

        if (!boardEntry) continue;

        const boardEl = editor.api.dom.resolveDOMNode(boardEntry.key);

        if (!(boardEl instanceof HTMLElement)) continue;

        const boardPlugin = editor.plugin(BaseBoardPlugin);
        const frameShape = boardPlugin.installed
          ? boardPlugin.read.shape(target.frameId)
          : null;
        const frameDom = frameShape
          ? editor.api.dom.resolveDOMNode(frameShape.key)
          : null;
        const anchorEl =
          (frameDom instanceof HTMLElement
            ? (frameDom.querySelector<HTMLElement>('[data-board-frame-name]') ??
              frameDom)
            : null) ??
          boardEl.querySelector<HTMLElement>('[data-board-frame-name]') ??
          boardEl;
        const rect = anchorEl.getBoundingClientRect();
        const top = rect.top - overlayRect.top - 2;

        if (top < -12 || top > overlayRect.height - 16) continue;

        nextPins.push({
          left: Math.min(
            Math.max(12, rect.right - overlayRect.left + 8),
            Math.max(12, overlayRect.width - 116)
          ),
          target,
          top: Math.max(6, top),
        });
      }

      setPins(nextPins);
    };

    const rafId = window.requestAnimationFrame(measure);
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(container);
    resizeObserver.observe(overlay);
    container.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);

    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      container.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, [authoredGroups, editor, notes.length, scrollElement, targets]);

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
      setSelectedTargetKey(targetKeyOf(target));
      setPhase({ kind: 'idle' });
      notesListRef.current?.scrollTo({ top: 0 });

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
    [editor]
  );

  const startLiveRecording = React.useCallback(
    async (explicitTarget?: VoiceTarget) => {
      const target = explicitTarget ?? activeTarget;

      if (!target || phase.kind !== 'idle') return;

      setSelectedTargetKey(targetKeyOf(target));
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
    [activeTarget, phase.kind]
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

      setSelectedTargetKey(targetKeyOf(resolvedTarget));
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
    [branchOpen, commitVoiceNote, phase.kind, streamTake, targets]
  );

  const holdingSpaceRef = React.useRef(false);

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

  const handleDecide = React.useCallback(
    (suggestion: VoiceLinkedSuggestion, action: 'accept' | 'reject') => {
      const applied = decideVoiceSuggestion(
        editor,
        suggestion.changeIds,
        action
      );

      if (applied) {
        setResolvedStatusOverrides((current) => ({
          ...current,
          [suggestion.id]: action === 'accept' ? 'accepted' : 'rejected',
        }));
        setStatusMessage(
          action === 'accept'
            ? `Accepted: ${suggestion.label}`
            : `Rejected: ${suggestion.label}`
        );
      }
    },
    [editor]
  );

  const resolveStatus = React.useCallback(
    (suggestion: VoiceLinkedSuggestion): VoiceSuggestionStatus => {
      const override = resolvedStatusOverrides[suggestion.id];

      if (override) return override;
      if (
        authoredGroups.length > 0 &&
        hasPendingVoiceChanges(editor, suggestion.changeIds)
      ) {
        return 'pending';
      }

      return 'accepted';
    },
    [authoredGroups.length, editor, resolvedStatusOverrides]
  );

  const selectableTargets = targets.filter(
    (target) => target.label !== 'Title'
  );
  const takes = demoTakes.filter((take) =>
    targets.some((target) => sameTarget(target, take.target))
  );

  const notesByTarget = React.useMemo(() => {
    const grouped = new Map<string, VoiceNoteRecord[]>();

    for (const note of notes) {
      const key = targetKeyOf(note.target);
      const bucket = grouped.get(key);

      if (bucket) bucket.push(note);
      else grouped.set(key, [note]);
    }

    return grouped;
  }, [notes]);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-slot="voice-suggestions-workspace"
    >
      <div
        className="flex flex-col gap-1.5 border-b bg-muted/30 px-2 py-1.5 text-xs sm:px-3"
        data-slot="voice-recorder-dock"
      >
        {phase.kind === 'recording' ? (
          <div
            className="flex min-w-0 flex-wrap items-center gap-2 rounded-full border border-red-500/35 bg-red-500/5 px-2.5 py-1"
            data-slot="voice-live-bar"
          >
            <span className="inline-flex items-center gap-1.5 font-medium text-red-600 tabular-nums dark:text-red-400">
              <span className="size-2 animate-pulse rounded-full bg-red-500" />
              <span>{formatVoiceDuration(phase.elapsedMs)}</span>
            </span>

            <span className="inline-flex items-center gap-1 rounded-full bg-background/90 px-2 py-0.5 text-xs font-medium text-foreground shadow-xs">
              {phase.crossDoc ? (
                <GitBranchIcon className="size-3 text-amber-600 dark:text-amber-400" />
              ) : phase.target.kind === 'board-frame' ? (
                <FrameIcon className="size-3 text-amber-600" />
              ) : (
                <TypeIcon className="size-3 text-muted-foreground" />
              )}
              {phase.crossDoc && crossDoc ? crossDoc.scope : phase.target.label}
            </span>

            <div
              aria-hidden
              className="flex h-5 items-center gap-0.5"
              data-slot="voice-live-waveform"
            >
              {phase.levels.map((level, index) => (
                <span
                  className="w-0.5 rounded-full bg-red-500/80 transition-[height] duration-75"
                  key={index}
                  style={{ height: `${Math.round(4 + level * 14)}px` }}
                />
              ))}
            </div>

            <span
              aria-live="polite"
              className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
              data-slot="voice-live-transcript"
            >
              {phase.transcript ? (
                `"${phase.transcript}"`
              ) : (
                <span className="text-muted-foreground">
                  Listening... try "cut completely manual"
                </span>
              )}
            </span>

            <div className="ms-auto flex items-center gap-1">
              {phase.crossDoc === 'hold' && (
                <span className="hidden text-xs text-muted-foreground sm:inline">
                  Release Space to stage
                </span>
              )}
              {phase.mode === 'live' && (
                <Button
                  className="h-6 gap-1 rounded-full px-2.5 text-xs"
                  data-slot="voice-stop-button"
                  onClick={() => void stopLiveRecording()}
                  size="xs"
                  type="button"
                  variant="destructive"
                >
                  <SquareIcon className="size-2.5 fill-current" />
                  Stop & Suggest
                </Button>
              )}
              <Button
                aria-label="Cancel voice recording"
                className="size-6 rounded-full"
                onClick={() => {
                  holdingSpaceRef.current = false;
                  cancelRecording();
                }}
                size="icon"
                type="button"
                variant="ghost"
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
          </div>
        ) : (
          <div
            className="flex flex-wrap items-center gap-1.5"
            data-slot="voice-action-strip"
          >
            <Button
              className="h-8 gap-1.5 rounded-full bg-red-600 ps-2.5 pe-2 text-xs font-medium text-white shadow-xs hover:bg-red-700 sm:h-7 dark:bg-red-500 dark:hover:bg-red-600"
              data-slot="voice-record-button"
              disabled={
                !activeTarget || phase.kind === 'processing' || branchOpen
              }
              onClick={() => void startLiveRecording()}
              size="xs"
              type="button"
            >
              <VoiceMicIcon className="size-3.5" />
              <span>
                {phase.kind === 'processing' ? 'Applying...' : 'Record'}
              </span>
              {crossDoc && (
                <kbd className="hidden rounded-full bg-white/20 px-1.5 font-sans text-xs font-medium sm:inline">
                  Hold Space
                </kbd>
              )}
            </Button>

            {selectableTargets.length > 0 && (
              <span className="hidden items-center sm:inline-flex">
                <Select
                  disabled={branchOpen || phase.kind !== 'idle'}
                  onValueChange={(next) => {
                    if (next != null) setSelectedTargetKey(next);
                  }}
                  value={activeTarget ? targetKeyOf(activeTarget) : ''}
                >
                  <SelectTrigger
                    aria-label="Voice note target"
                    className="h-8 max-w-36 gap-1 rounded-full bg-background ps-2.5 pe-2 text-xs font-medium text-foreground data-[size=sm]:h-8 sm:h-7 sm:data-[size=sm]:h-7 [&_svg]:size-3"
                    data-slot="voice-target-select"
                    size="sm"
                  >
                    <SelectValue>{activeTarget?.label}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {selectableTargets.map((target) => (
                      <SelectItem
                        key={targetKeyOf(target)}
                        className="text-xs"
                        value={targetKeyOf(target)}
                      >
                        {target.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </span>
            )}

            <span
              aria-hidden
              className="mx-0.5 hidden h-4 w-px bg-border sm:block"
            />

            {branchOpen ? (
              <span
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
                data-slot="voice-branch-hint"
              >
                <GitBranchIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
                Review both files, then merge or discard the branch.
              </span>
            ) : (
              <>
                {crossDoc && (
                  <button
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border border-amber-500/45 bg-amber-500/10 px-3 text-xs font-semibold text-amber-900 shadow-2xs transition-colors hover:bg-amber-500/20 disabled:opacity-50 sm:h-7 dark:text-amber-200"
                    data-voice-take={crossDoc.take.id}
                    disabled={phase.kind !== 'idle'}
                    onClick={() => runCrossDocTake('tap')}
                    title={crossDoc.take.transcript}
                    type="button"
                  >
                    <GitBranchIcon className="size-3.5" />
                    {crossDoc.take.label}
                  </button>
                )}
                {takes.map((take) => (
                  <button
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:border-red-500/40 hover:bg-red-500/5 disabled:opacity-50 sm:h-7"
                    data-voice-take={take.id}
                    disabled={phase.kind !== 'idle'}
                    key={take.id}
                    onClick={() => runDemoTake(take)}
                    title={take.transcript}
                    type="button"
                  >
                    <AudioLinesIcon className="size-3.5 text-red-500" />
                    {take.label}
                  </button>
                ))}
              </>
            )}

            <div className="ms-auto flex items-center gap-1">
              {statusMessage && (
                <span
                  aria-live="polite"
                  className="hidden max-w-64 truncate rounded-full bg-foreground/5 px-2.5 py-0.5 text-xs font-medium text-foreground lg:inline"
                  data-slot="voice-status"
                >
                  {statusMessage}
                </span>
              )}
              <Button
                aria-label="Type spoken command"
                className="h-8 gap-1 px-2 text-xs text-muted-foreground sm:h-7"
                data-slot="voice-type-toggle"
                onClick={() => setManualComposerOpen((current) => !current)}
                size="xs"
                type="button"
                variant="ghost"
              >
                <KeyboardIcon className="size-3.5" />
                <span className="hidden xl:inline">Type</span>
              </Button>
            </div>
          </div>
        )}

        {phase.kind === 'recording' && phase.notice && (
          <p className="text-xs text-muted-foreground">{phase.notice}</p>
        )}

        {manualComposerOpen && (
          <form
            className="flex items-center gap-1.5"
            data-slot="voice-manual-form"
            onSubmit={(event) => void handleManualSubmit(event)}
          >
            <Input
              aria-label="Spoken voice command"
              className="h-8 flex-1 bg-background text-base sm:h-7 sm:text-xs"
              onChange={(event) => setManualTranscript(event.target.value)}
              placeholder={
                crossDoc
                  ? `e.g. ${crossDoc.take.transcript}`
                  : activeTarget?.kind === 'board-frame'
                    ? 'e.g. Add a note saying Record 30s iPhone clip'
                    : 'e.g. Cut completely manual and change next month to this Friday'
              }
              value={manualTranscript}
            />
            <Button
              className="h-8 px-2.5 text-xs sm:h-7"
              disabled={!manualTranscript.trim()}
              size="xs"
              type="submit"
            >
              Suggest
            </Button>
          </form>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {children}

          <div
            className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
            data-slot="voice-pin-layer"
            ref={overlayRef}
          >
            {scrollElement &&
              pins.map((pin) => {
                const key = targetKeyOf(pin.target);
                const pinnedNotes = notesByTarget.get(key) ?? [];
                const isArmed = sameTarget(pin.target, activeTarget);

                if (pinnedNotes.length === 0 && !isArmed) return null;

                const latest = pinnedNotes[0];

                return (
                  <button
                    className={cn(
                      'pointer-events-auto absolute inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium shadow-xs backdrop-blur-xs transition-all',
                      latest
                        ? 'border-red-500/35 bg-background/95 text-foreground hover:border-red-500'
                        : 'border-border/80 bg-background/90 text-muted-foreground hover:border-red-500/50 hover:text-foreground'
                    )}
                    data-voice-pin={key}
                    key={key}
                    onClick={() => {
                      setSelectedTargetKey(key);
                      if (latest) {
                        setActiveNoteId(latest.id);
                      } else {
                        void startLiveRecording(pin.target);
                      }
                    }}
                    style={{
                      left: `${Math.round(pin.left)}px`,
                      top: `${Math.round(pin.top)}px`,
                    }}
                    title={
                      latest
                        ? `Play voice note on ${pin.target.label}`
                        : `Record voice note on ${pin.target.label}`
                    }
                    type="button"
                  >
                    <VoiceMicIcon
                      className={cn(
                        'size-3',
                        latest ? 'text-red-500' : 'text-muted-foreground'
                      )}
                    />
                    {latest ? (
                      <>
                        <span>{formatVoiceDuration(latest.durationMs)}</span>
                        {latest.suggestions.length > 0 && (
                          <span className="text-xs text-muted-foreground">
                            · {latest.suggestions.length}{' '}
                            {latest.suggestions.length === 1 ? 'edit' : 'edits'}
                          </span>
                        )}
                      </>
                    ) : (
                      <span>Speak</span>
                    )}
                  </button>
                );
              })}
          </div>
        </div>

        <aside
          aria-label="Voice notes and synced transcripts"
          className="flex max-h-[38%] shrink-0 flex-col border-t bg-muted/20 lg:max-h-none lg:w-80 lg:border-s lg:border-t-0"
          data-slot="voice-notes-rail"
        >
          <div className="flex items-center justify-between border-b px-3 py-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <VoiceMicIcon className="size-3.5 text-red-500" />
              <span>Voice Notes</span>
              <span className="rounded-full bg-muted px-1.5 py-0.25 text-xs font-medium text-muted-foreground">
                {notes.length}
              </span>
            </div>
            <span className="text-xs text-muted-foreground">
              Synced transcripts
            </span>
          </div>

          <div
            className="flex-1 space-y-2.5 overflow-y-auto p-2.5 sm:p-3"
            ref={notesListRef}
          >
            {railHeader}
            {notes.length === 0 && railHeader ? null : notes.length === 0 ? (
              <div
                className="rounded-xl border border-dashed border-border/80 bg-background/60 p-3 text-xs text-muted-foreground"
                data-slot="voice-notes-empty"
              >
                <p className="font-medium text-foreground">
                  Speak feedback onto any block or board frame.
                </p>
                <p className="mt-1 leading-relaxed">
                  Tap{' '}
                  <span className="font-medium text-foreground">Record</span>
                  {crossDoc ? ', hold Space,' : ''} or try a take above to turn
                  spoken instructions into tracked suggestions with karaoke
                  playback.
                </p>
              </div>
            ) : (
              notes.map((note) => (
                <VoiceNoteCard
                  active={activeNoteId === note.id}
                  key={note.id}
                  note={note}
                  onDecide={handleDecide}
                  onFocus={() => {
                    setActiveNoteId(note.id);
                    setSelectedTargetKey(targetKeyOf(note.target));
                  }}
                  onHoverSuggestion={(changeId) => {
                    if (changeId) {
                      setActiveAuthoredId(changeId);
                    }
                  }}
                  resolveStatus={resolveStatus}
                />
              ))
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

/** Vault editor with `AuthoredPlugin` installed, so views can open in propose mode. */
type VoiceVaultEditor = Editor & Readonly<{ read: { authored: unknown } }>;

type VoiceBranchSession = Readonly<{
  branch: WorkspaceBranch<VoiceVaultEditor>;
  docs: ReadonlyArray<VoiceBranchDoc & Readonly<{ review: VoiceVaultEditor }>>;
  id: number;
  transcript: string;
}>;

type VoiceMergeOutcome = Readonly<{
  docIds: readonly DocId[];
  message: string;
  ok: boolean;
}>;

/**
 * Multi-document voice vault: one live Plate editor per workspace file, plus a
 * cross-doc take that stages tracked edits in every named file inside one
 * `createWorkspaceBranch(workspace)` and lands them with a single atomic `branch.merge()`.
 */
export function VoiceVaultWorkspace({
  children,
  createEditor,
  crossDocTake,
  demoTakes,
  files,
  toolbar,
  workspace,
}: {
  children: React.ReactNode;
  /** Builds the read-only review editor that shows one staged branch doc. */
  createEditor: (initialValue: EditorDocumentValue) => VoiceVaultEditor;
  crossDocTake: VoiceCrossDocTake;
  demoTakes: readonly VoiceDemoTake[];
  files: readonly VoiceVaultFile[];
  toolbar?: React.ReactNode;
  workspace: Workspace<VoiceVaultEditor>;
}) {
  const [activeId, setActiveId] = React.useState(files[0]?.id ?? null);
  const [session, setSession] = React.useState<VoiceBranchSession | null>(null);
  const [outcome, setOutcome] = React.useState<VoiceMergeOutcome | null>(null);
  const sessionSeqRef = React.useRef(0);

  const stage = (transcript: string) => {
    const plans = planCrossDocVoiceEdits(transcript, files);

    if (plans.length < 2) return false;

    session?.branch.destroy();

    const branch = createWorkspaceBranch(workspace);
    const docs = stageVoiceBranch(branch, plans).map((doc) => ({
      ...doc,
      review: createEditor(branch.doc(doc.docId).read.value()),
    }));

    if (docs.length < 2) {
      branch.destroy();
      setSession(null);
      return false;
    }

    sessionSeqRef.current += 1;
    setSession({ branch, docs, id: sessionSeqRef.current, transcript });
    setOutcome(null);
    return true;
  };

  const merge = () => {
    if (!session) return;

    const result = mergeVoiceBranch(
      session.branch,
      session.docs.map((doc) => doc.docId)
    );

    if (result.status !== 'merged') {
      setOutcome({
        docIds: [],
        message:
          result.status === 'blocked'
            ? result.message
            : 'Branch conflicts with live edits',
        ok: false,
      });
      return;
    }

    session.branch.destroy();
    setSession(null);
    setOutcome({
      docIds: result.modified,
      message: `Merged ${result.modified.length} docs atomically`,
      ok: true,
    });
  };

  const discard = () => {
    session?.branch.destroy();
    setSession(null);
    setOutcome(null);
  };

  const crossDoc: VoiceCrossDocOptions = {
    onStage: stage,
    scope: files.map((file) => file.name).join(' + '),
    take: crossDocTake,
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background"
      data-slot="voice-vault"
    >
      {files.map((file) => {
        const live = workspace.doc(file.id).editor();

        if (!live) return null;

        const active = file.id === activeId;
        const review = session?.docs.find(
          (doc) => doc.docId === file.id
        )?.review;

        return (
          <div
            className={cn(
              'min-h-0 flex-1 flex-col',
              active ? 'flex' : 'hidden'
            )}
            data-slot="voice-vault-panel"
            key={file.id}
          >
            <EditorRoot authored={{ intent: 'propose' }} editor={live}>
              <div
                className="flex min-w-0 flex-wrap items-center gap-x-1 border-b bg-background px-1.5 sm:flex-nowrap sm:px-2"
                data-slot="voice-vault-bar"
              >
                <div
                  aria-label="Vault files"
                  className="flex min-w-0 items-center gap-0.5 py-1 max-sm:w-full"
                  role="tablist"
                >
                  {files.map((tab) => {
                    const staged = session?.docs.find(
                      (doc) => doc.docId === tab.id
                    );
                    const merged =
                      outcome?.ok === true && outcome.docIds.includes(tab.id);

                    return (
                      <button
                        aria-selected={tab.id === activeId}
                        className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-selected:bg-muted aria-selected:text-foreground max-sm:min-w-0 max-sm:flex-1 sm:px-2.5"
                        data-state={
                          staged ? 'staged' : merged ? 'merged' : undefined
                        }
                        data-voice-file={tab.id}
                        key={tab.id}
                        onClick={() => setActiveId(tab.id)}
                        role="tab"
                        type="button"
                      >
                        <FileTextIcon className="size-3.5 shrink-0" />
                        <span className="truncate">{tab.name}</span>
                        {staged && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-1.5 text-xs font-semibold text-amber-700 tabular-nums dark:text-amber-300">
                            <span className="size-1.5 rounded-full bg-amber-500" />
                            {staged.labels.length}
                          </span>
                        )}
                        {merged && (
                          <span
                            aria-label="Merged"
                            className="size-1.5 rounded-full bg-emerald-500"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>

                {outcome && (
                  <span
                    aria-live="polite"
                    className={cn(
                      'inline-flex min-w-0 items-center gap-1 truncate rounded-full px-2 py-0.5 text-xs font-medium max-sm:mb-1',
                      outcome.ok
                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'bg-destructive/10 text-destructive'
                    )}
                    data-slot="voice-merge-outcome"
                  >
                    {outcome.ok ? (
                      <GitBranchIcon className="size-3.5" />
                    ) : (
                      <XIcon className="size-3.5" />
                    )}
                    {outcome.message}
                  </span>
                )}

                <div className="ms-auto flex shrink-0 items-center">
                  {toolbar}
                </div>
              </div>

              <VoiceSuggestionsWorkspace
                active={active}
                branchOpen={session !== null}
                crossDoc={crossDoc}
                demoTakes={demoTakes}
                railHeader={
                  session ? (
                    <VoiceBranchCard
                      activeId={activeId}
                      files={files}
                      onDiscard={discard}
                      onMerge={merge}
                      onOpen={setActiveId}
                      session={session}
                    />
                  ) : outcome ? (
                    <p
                      className={cn(
                        'flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium',
                        outcome.ok
                          ? 'border-emerald-500/30 bg-emerald-500/8 text-emerald-700 dark:text-emerald-300'
                          : 'border-destructive/30 bg-destructive/5 text-destructive'
                      )}
                      data-slot="voice-merge-receipt"
                    >
                      {outcome.ok ? (
                        <CheckIcon className="size-3.5" />
                      ) : (
                        <XIcon className="size-3.5" />
                      )}
                      {outcome.message}
                    </p>
                  ) : null
                }
              >
                {review && session ? (
                  <EditorRoot
                    authored={{ intent: 'propose' }}
                    editor={review}
                    key={`${session.id}:${file.id}`}
                    readOnly
                  >
                    {children}
                  </EditorRoot>
                ) : (
                  children
                )}
              </VoiceSuggestionsWorkspace>
            </EditorRoot>
          </div>
        );
      })}
    </div>
  );
}

function VoiceBranchCard({
  activeId,
  files,
  onDiscard,
  onMerge,
  onOpen,
  session,
}: {
  activeId: DocId | null;
  files: readonly VoiceVaultFile[];
  onDiscard: () => void;
  onMerge: () => void;
  onOpen: (docId: DocId) => void;
  session: VoiceBranchSession;
}) {
  const editCount = session.docs.reduce(
    (total, doc) => total + doc.labels.length,
    0
  );

  return (
    <section
      aria-label="Voice branch review"
      className="rounded-xl border border-amber-500/35 bg-card p-3 text-xs shadow-xs"
      data-slot="voice-branch-card"
    >
      <header className="flex items-center gap-1.5">
        <GitBranchIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
        <span className="font-semibold text-foreground">Voice branch</span>
        <span className="ms-auto text-muted-foreground tabular-nums">
          {session.docs.length} docs · {editCount}{' '}
          {editCount === 1 ? 'edit' : 'edits'}
        </span>
      </header>

      <p className="mt-1.5 leading-relaxed text-muted-foreground">
        {`"${session.transcript}"`}
      </p>

      <ul className="mt-2.5 space-y-1.5">
        {session.docs.map((doc) => {
          const name =
            files.find((file) => file.id === doc.docId)?.name ?? doc.docId;

          return (
            <li key={doc.docId}>
              <button
                aria-current={doc.docId === activeId ? 'page' : undefined}
                className="flex w-full flex-col gap-1 rounded-lg border border-border bg-background px-2.5 py-2 text-start transition-colors hover:border-amber-500/50 aria-[current=page]:border-amber-500/60 aria-[current=page]:bg-amber-500/5"
                data-voice-branch-doc={doc.docId}
                onClick={() => onOpen(doc.docId)}
                type="button"
              >
                <span className="flex items-center gap-1.5 font-medium text-foreground">
                  <span className="size-1.5 rounded-full bg-amber-500" />
                  {name}
                  <span className="ms-auto text-muted-foreground tabular-nums">
                    {doc.labels.length}{' '}
                    {doc.labels.length === 1 ? 'edit' : 'edits'}
                  </span>
                </span>
                {doc.labels.map((label) => (
                  <span
                    className="truncate ps-3 text-muted-foreground"
                    key={label}
                  >
                    {label}
                  </span>
                ))}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="mt-3 flex items-center gap-1.5">
        <Button
          className="h-8 text-xs text-muted-foreground"
          data-slot="voice-branch-discard"
          onClick={onDiscard}
          size="sm"
          type="button"
          variant="ghost"
        >
          Discard
        </Button>
        <Button
          className="ms-auto h-8 gap-1.5 text-xs"
          data-slot="voice-branch-merge"
          onClick={onMerge}
          size="sm"
          type="button"
        >
          <GitBranchIcon className="size-3.5" />
          Merge branch
        </Button>
      </div>
    </section>
  );
}

function VoiceNoteCard({
  active,
  note,
  onDecide,
  onFocus,
  onHoverSuggestion,
  resolveStatus,
}: {
  active: boolean;
  note: VoiceNoteRecord;
  onDecide: (
    suggestion: VoiceLinkedSuggestion,
    action: 'accept' | 'reject'
  ) => void;
  onFocus: () => void;
  onHoverSuggestion: (changeId: string | null) => void;
  resolveStatus: (suggestion: VoiceLinkedSuggestion) => VoiceSuggestionStatus;
}) {
  const [playing, setPlaying] = React.useState(false);
  const [playheadMs, setPlayheadMs] = React.useState(0);
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const rafRef = React.useRef<number | null>(null);
  const clockOriginRef = React.useRef(0);

  const stopPlaybackLoop = React.useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    const audio = note.audioUrl ? new Audio(note.audioUrl) : null;
    audioRef.current = audio;

    return () => {
      stopPlaybackLoop();
      audio?.pause();
      audioRef.current = null;
    };
  }, [note.audioUrl, stopPlaybackLoop]);

  const startPlaybackFrom = React.useCallback(
    (startMs: number) => {
      onFocus();
      stopPlaybackLoop();

      const clamped = Math.max(0, Math.min(note.durationMs - 50, startMs));
      setPlayheadMs(clamped);
      setPlaying(true);
      clockOriginRef.current = performance.now() - clamped;

      const audio = audioRef.current;

      if (audio) {
        audio.currentTime = clamped / 1000;
        void audio.play().catch(() => {
          // Headless or muted browsers may block audio autoplay; the rAF clock
          // below keeps the waveform and karaoke words synced smoothly.
        });
      }

      const tick = () => {
        const currentAudio = audioRef.current;
        const nextMs =
          currentAudio && !currentAudio.paused && currentAudio.currentTime > 0
            ? currentAudio.currentTime * 1000
            : performance.now() - clockOriginRef.current;

        if (nextMs >= note.durationMs) {
          setPlayheadMs(note.durationMs);
          setPlaying(false);
          currentAudio?.pause();
          rafRef.current = null;
          return;
        }

        setPlayheadMs(nextMs);
        rafRef.current = window.requestAnimationFrame(tick);
      };

      rafRef.current = window.requestAnimationFrame(tick);
    },
    [note.durationMs, onFocus, stopPlaybackLoop]
  );

  const togglePlayback = () => {
    if (playing) {
      stopPlaybackLoop();
      audioRef.current?.pause();
      setPlaying(false);
      return;
    }

    const startAt = playheadMs >= note.durationMs - 80 ? 0 : playheadMs;
    startPlaybackFrom(startAt);
  };

  const activeWord =
    playing || playheadMs > 0 ? activeWordIndexAt(note.words, playheadMs) : -1;
  const progressRatio =
    note.durationMs > 0 ? Math.min(1, playheadMs / note.durationMs) : 0;

  return (
    <article
      className={cn(
        'rounded-xl border bg-background p-3 shadow-2xs transition-colors',
        active
          ? 'border-red-500/45 ring-1 ring-red-500/15'
          : 'border-border/80 hover:border-border'
      )}
      data-active={active ? 'true' : undefined}
      data-slot="voice-note-card"
      data-voice-note={note.id}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <button
          className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 font-medium text-foreground hover:bg-muted/80"
          onClick={onFocus}
          type="button"
        >
          {note.target.kind === 'board-frame' ? (
            <FrameIcon className="size-3 text-amber-600" />
          ) : (
            <TypeIcon className="size-3 text-muted-foreground" />
          )}
          {note.target.label}
        </button>

        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {formatVoiceDuration(playheadMs)} /{' '}
          {formatVoiceDuration(note.durationMs)}
        </span>
      </div>

      <div className="mt-2.5 flex items-center gap-2">
        <Button
          aria-label={playing ? 'Pause voice note' : 'Play voice note'}
          className="size-7 shrink-0 rounded-full bg-foreground text-background hover:bg-foreground/90"
          data-slot="voice-play-button"
          onClick={(event) => {
            event.stopPropagation();
            togglePlayback();
          }}
          size="icon"
          type="button"
        >
          {playing ? (
            <PauseIcon className="size-3.5 fill-current" />
          ) : (
            <PlayIcon className="ms-0.5 size-3.5 fill-current" />
          )}
        </Button>

        <div
          aria-label="Voice waveform scrubber"
          className="flex h-7 flex-1 cursor-pointer items-center gap-[2px]"
          data-slot="voice-waveform"
          onClick={(event) => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            const ratio = Math.max(
              0,
              Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width))
            );
            startPlaybackFrom(ratio * note.durationMs);
          }}
          role="slider"
          aria-valuemax={Math.round(note.durationMs)}
          aria-valuemin={0}
          aria-valuenow={Math.round(playheadMs)}
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight') {
              event.preventDefault();
              startPlaybackFrom(playheadMs + 500);
            } else if (event.key === 'ArrowLeft') {
              event.preventDefault();
              startPlaybackFrom(playheadMs - 500);
            }
          }}
        >
          {note.waveform.map((amplitude, index) => {
            const barRatio = (index + 0.5) / note.waveform.length;
            const passed = barRatio <= progressRatio;

            return (
              <span
                className={cn(
                  'flex-1 rounded-full transition-colors duration-75',
                  passed ? 'bg-red-500' : 'bg-muted-foreground/30'
                )}
                key={index}
                style={{ height: `${Math.round(5 + amplitude * 20)}px` }}
              />
            );
          })}
        </div>
      </div>

      <p
        className="mt-2.5 flex flex-wrap gap-x-1 gap-y-0.5 text-base leading-snug text-muted-foreground"
        data-slot="voice-transcript"
      >
        {note.words.map((word) => {
          const isCurrent = word.index === activeWord;
          const isPassed = activeWord >= 0 && word.index < activeWord;
          const linkedSuggestion = note.suggestions.find(
            (suggestion) =>
              word.index >= suggestion.phraseStartWord &&
              word.index <= suggestion.phraseEndWord
          );

          return (
            <button
              className={cn(
                'rounded-xs px-0.5 text-left transition-colors',
                isCurrent
                  ? 'bg-red-500/15 font-semibold text-foreground'
                  : isPassed
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                linkedSuggestion &&
                  !isCurrent &&
                  'underline decoration-red-500/40 decoration-dotted underline-offset-2'
              )}
              data-active-word={isCurrent ? 'true' : undefined}
              data-word-index={word.index}
              key={word.index}
              onClick={(event) => {
                event.stopPropagation();
                startPlaybackFrom(word.startMs);
                if (linkedSuggestion?.changeIds[0]) {
                  onHoverSuggestion(linkedSuggestion.changeIds[0]);
                }
              }}
              type="button"
            >
              {word.text}
            </button>
          );
        })}
      </p>

      {note.suggestions.length > 0 && (
        <div
          className="mt-2.5 space-y-1.5 border-t pt-2"
          data-slot="voice-suggestion-list"
        >
          {note.suggestions.map((suggestion) => {
            const status = resolveStatus(suggestion);
            const isSpeakingThis =
              activeWord >= suggestion.phraseStartWord &&
              activeWord <= suggestion.phraseEndWord;

            return (
              <div
                className={cn(
                  'flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-base transition-colors',
                  isSpeakingThis
                    ? 'bg-red-500/12 ring-1 ring-red-500/30'
                    : 'bg-muted/45'
                )}
                data-speaking={isSpeakingThis ? 'true' : undefined}
                data-suggestion-status={status}
                data-voice-suggestion={suggestion.id}
                key={suggestion.id}
              >
                <button
                  className="min-w-0 truncate text-left font-medium text-foreground hover:underline"
                  onClick={() =>
                    onHoverSuggestion(suggestion.changeIds[0] ?? null)
                  }
                  type="button"
                >
                  {suggestion.label}
                </button>

                {status === 'pending' ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      aria-label={`Accept ${suggestion.label}`}
                      className="size-5 rounded-full text-emerald-600 hover:bg-emerald-500/15 hover:text-emerald-700"
                      data-voice-action="accept"
                      onClick={(event) => {
                        event.stopPropagation();
                        onDecide(suggestion, 'accept');
                      }}
                      size="icon"
                      type="button"
                      variant="ghost"
                    >
                      <CheckIcon className="size-3" />
                    </Button>
                    <Button
                      aria-label={`Reject ${suggestion.label}`}
                      className="size-5 rounded-full text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                      data-voice-action="reject"
                      onClick={(event) => {
                        event.stopPropagation();
                        onDecide(suggestion, 'reject');
                      }}
                      size="icon"
                      type="button"
                      variant="ghost"
                    >
                      <XIcon className="size-3" />
                    </Button>
                  </div>
                ) : (
                  <span
                    className={cn(
                      'shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium capitalize',
                      status === 'accepted'
                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'bg-muted text-muted-foreground line-through'
                    )}
                  >
                    {status}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}

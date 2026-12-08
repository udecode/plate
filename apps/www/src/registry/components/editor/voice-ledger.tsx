'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CornerDownLeftIcon,
  KeyboardIcon,
  MicIcon,
  XIcon,
} from 'lucide-react';
import {
  type EditorElementProps,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  usePath,
} from 'platejs/react';
import {
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
} from 'platejs/table/react';
import * as React from 'react';

import {
  LedgerTableActiveOverlay,
  LedgerTableCellElement,
  LedgerTableElement,
} from '@/registry/components/editor/records';
import { TableRowElement } from '@/registry/components/editor/table';
import {
  decideVoiceRow,
  describeVoiceLedgerOp,
  parseVoiceLedger,
  planVoiceLedgerSteps,
  readVoiceRowStatus,
  VOICE_LEDGER_TAKES,
  type VoiceLedgerCell,
  type VoiceLedgerOp,
  type VoiceLedgerStep,
  type VoiceLedgerTake,
  type VoiceRowStatus,
} from '@/registry/components/editor/voice-ledger-engine';

const CELL_MS = 110;
const DEMO_WORD_MS = 115;
const TYPED_WORD_MS = 55;
const FINAL_RESULT_MS = 450;
const DONE_LINGER_MS = 1800;
const BAR_COUNT = 20;

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechResultEventLike) => void) | null;
  start: () => void;
  stop: () => void;
};

type SpeechResultEventLike = Readonly<{
  results?: ArrayLike<Readonly<{ 0?: Readonly<{ transcript?: string }> }>>;
}>;

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

const getSpeechRecognition = () => {
  if (typeof window === 'undefined') return null;

  const speechWindow = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };

  return (
    speechWindow.SpeechRecognition ??
    speechWindow.webkitSpeechRecognition ??
    null
  );
};

const stopRecognition = (recognition: SpeechRecognitionLike | null) => {
  try {
    recognition?.stop();
  } catch {
    // Recognition may already have ended on its own.
  }
};

type Phase = 'done' | 'idle' | 'listening' | 'streaming';

type Chip = Readonly<{
  id: string;
  kind: VoiceLedgerOp['kind'];
  label: string;
}>;

type Hold = {
  audioContext: AudioContext | null;
  recognition: SpeechRecognitionLike | null;
  stream: MediaStream | null;
  transcript: string;
};

const ActiveCellContext = React.createContext<VoiceLedgerCell | null>(null);
const RowIdContext = React.createContext<string | null>(null);

function useVoiceLedgerController() {
  const editor = useEditor();
  const [phase, setPhase] = React.useState<Phase>('idle');
  const [transcript, setTranscript] = React.useState('');
  const [revealed, setRevealed] = React.useState(0);
  const [chips, setChips] = React.useState<readonly Chip[]>([]);
  const [activeCell, setActiveCell] = React.useState<VoiceLedgerCell | null>(
    null
  );
  const [played, setPlayed] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [notice, setNotice] = React.useState<string | null>(null);
  const [composerOpen, setComposerOpen] = React.useState(false);
  const analyserRef = React.useRef<AnalyserNode | null>(null);
  const speakingRef = React.useRef(false);
  const holdRef = React.useRef<Hold | null>(null);
  const timersRef = React.useRef<number[]>([]);
  const queueRef = React.useRef<VoiceLedgerStep[]>([]);
  const busyRef = React.useRef(false);

  const clearTimers = React.useCallback(() => {
    for (const id of timersRef.current) {
      window.clearInterval(id);
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  const releaseMic = React.useCallback((hold: Hold) => {
    if (hold.recognition) hold.recognition.onresult = null;
    stopRecognition(hold.recognition);
    for (const track of hold.stream?.getTracks() ?? []) track.stop();
    void hold.audioContext?.close().catch(() => {});
    analyserRef.current = null;
  }, []);

  React.useEffect(
    () => () => {
      clearTimers();
      if (holdRef.current) releaseMic(holdRef.current);
    },
    [clearTimers, releaseMic]
  );

  const runTranscript = React.useCallback(
    (text: string, options: Readonly<{ takeId?: string; wordMs: number }>) => {
      clearTimers();
      queueRef.current = [];
      busyRef.current = true;

      const clauses = parseVoiceLedger(text);
      const ends = [...text.matchAll(/\S+/gu)].map(
        (match) => match.index + match[0].length
      );
      let first = true;
      let clauseIndex = 0;
      let wordCount = 0;

      setTranscript(text);
      setRevealed(0);
      setChips([]);
      setNotice(
        clauses.length === 0
          ? 'No ledger line heard. Try “add 4 coffees at $5”.'
          : null
      );
      setPhase('streaming');
      speakingRef.current = true;
      if (options.takeId) {
        const { takeId } = options;

        setPlayed((current) => new Set(current).add(takeId));
      }

      const queueThrough = (charEnd: number) => {
        while (clauses[clauseIndex] && clauses[clauseIndex].end <= charEnd) {
          const { op } = clauses[clauseIndex];

          setChips((current) => [
            ...current,
            {
              id: `${clauseIndex}-${current.length}`,
              kind: op.kind,
              label: describeVoiceLedgerOp(op),
            },
          ]);
          queueRef.current.push(...planVoiceLedgerSteps(op));
          clauseIndex += 1;
        }
      };

      const reveal = () => {
        wordCount = options.wordMs === 0 ? ends.length : wordCount + 1;
        setRevealed(wordCount);
        if (wordCount < ends.length) {
          queueThrough(ends[wordCount - 1] ?? 0);

          return;
        }
        queueThrough(text.length);
        speakingRef.current = false;
      };

      const finish = () => {
        clearTimers();
        busyRef.current = false;
        setActiveCell(null);
        setPhase('done');
        timersRef.current.push(
          window.setTimeout(() => setPhase('idle'), DONE_LINGER_MS)
        );
      };

      reveal();
      if (speakingRef.current) {
        timersRef.current.push(window.setInterval(reveal, options.wordMs));
      }
      timersRef.current.push(
        window.setInterval(() => {
          const step = queueRef.current.shift();

          if (!step) {
            if (!speakingRef.current) finish();

            return;
          }

          const cell = step(editor, first);

          if (cell) first = false;
          setActiveCell(cell);
        }, CELL_MS)
      );
    },
    [clearTimers, editor]
  );

  const runTake = React.useCallback(
    (take: VoiceLedgerTake) => {
      runTranscript(take.transcript, { takeId: take.id, wordMs: DEMO_WORD_MS });
    },
    [runTranscript]
  );

  const runNextTake = React.useCallback(() => {
    const next =
      VOICE_LEDGER_TAKES.find((take) => !played.has(take.id)) ??
      VOICE_LEDGER_TAKES[played.size % VOICE_LEDGER_TAKES.length];

    if (next) runTake(next);
  }, [played, runTake]);

  const startHold = React.useCallback(async () => {
    if (holdRef.current || busyRef.current) return;

    const Recognition = getSpeechRecognition();

    if (!Recognition || !navigator.mediaDevices?.getUserMedia) {
      runNextTake();

      return;
    }

    const hold: Hold = {
      audioContext: null,
      recognition: null,
      stream: null,
      transcript: '',
    };

    holdRef.current = hold;
    clearTimers();
    setTranscript('');
    setRevealed(0);
    setChips([]);
    setNotice(null);
    setPhase('listening');

    try {
      hold.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return;
    }
    if (holdRef.current !== hold) {
      releaseMic(hold);

      return;
    }

    hold.audioContext = new AudioContext();
    const analyser = hold.audioContext.createAnalyser();

    analyser.fftSize = 64;
    hold.audioContext.createMediaStreamSource(hold.stream).connect(analyser);
    analyserRef.current = analyser;

    const recognition = new Recognition();

    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';
    recognition.onresult = (event) => {
      hold.transcript = Array.from(
        event.results ?? [],
        (result) => result[0]?.transcript ?? ''
      )
        .join(' ')
        .replaceAll(/\s+/gu, ' ')
        .trim();
      setTranscript(hold.transcript);
      setRevealed(hold.transcript.split(' ').length);
    };
    hold.recognition = recognition;
    try {
      recognition.start();
    } catch {
      hold.recognition = null;
    }
  }, [clearTimers, releaseMic, runNextTake]);

  const endHold = React.useCallback(() => {
    const hold = holdRef.current;

    if (!hold) return;
    holdRef.current = null;

    const settle = () => {
      releaseMic(hold);

      const spoken = hold.transcript.trim();

      if (spoken) runTranscript(spoken, { wordMs: 0 });
      else runNextTake();
    };

    if (!hold.recognition) {
      settle();

      return;
    }
    // Stop first so the recognizer flushes its final result before settling.
    stopRecognition(hold.recognition);
    timersRef.current.push(window.setTimeout(settle, FINAL_RESULT_MS));
  }, [releaseMic, runNextTake, runTranscript]);

  React.useEffect(() => {
    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.closest('input, textarea, select, [contenteditable="true"]') !==
          null);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.metaKey || event.ctrlKey) return;
      if (isTyping(event.target) && !event.altKey) return;
      event.preventDefault();
      if (!event.repeat) void startHold();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !holdRef.current) return;
      event.preventDefault();
      endHold();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', endHold);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', endHold);
    };
  }, [endHold, startHold]);

  return {
    activeCell,
    analyserRef,
    chips,
    composerOpen,
    endHold,
    notice,
    phase,
    played,
    revealed,
    runNextTake,
    runTake,
    runTranscript,
    setComposerOpen,
    speakingRef,
    startHold,
    transcript,
  };
}

const VoiceLedgerContext = React.createContext<ReturnType<
  typeof useVoiceLedgerController
> | null>(null);

const useVoiceLedger = () => {
  const context = React.useContext(VoiceLedgerContext);

  if (!context) {
    throw new Error('Wrap voice ledger UI in <VoiceLedgerProvider>.');
  }

  return context;
};

/** Owns push-to-talk, spoken takes and the cell-by-cell ledger stream. */
export function VoiceLedgerProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const value = useVoiceLedgerController();

  return (
    <VoiceLedgerContext value={value}>
      <ActiveCellContext value={value.activeCell}>{children}</ActiveCellContext>
    </VoiceLedgerContext>
  );
}

/** Positions the editor frame and the floating voice dock. */
export function VoiceLedgerSurface({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'relative min-h-0 min-w-0 flex-1',
        DELETE_ROSE_CLASS,
        className
      )}
      data-slot="voice-ledger-surface"
    >
      {children}
    </div>
  );
}

const STATUS_STYLE: Readonly<Record<VoiceRowStatus, string>> = {
  added:
    'border-emerald-500/35 text-emerald-700 dark:border-emerald-400/35 dark:text-emerald-300',
  edited:
    'border-amber-500/35 text-amber-700 dark:border-amber-400/35 dark:text-amber-300',
  removed:
    'border-rose-500/35 text-rose-700 dark:border-rose-400/35 dark:text-rose-300',
};

// Suggestion colors come from the author, so a voice deletion would tint the
// same emerald as a voice insertion. Deletions get rose instead.
const DELETE_ROSE_CLASS =
  '[&_[data-editor-authored-kind~=delete]]:[--suggestion-bg:color-mix(in_oklab,var(--color-rose-500)_11%,var(--background))]! [&_[data-editor-authored-kind~=delete]]:[--suggestion-hover:color-mix(in_oklab,var(--color-rose-500)_18%,var(--background))]! [&_[data-editor-authored-kind~=delete]]:[--suggestion-fg:var(--color-rose-700)]! dark:[&_[data-editor-authored-kind~=delete]]:[--suggestion-bg:color-mix(in_oklab,var(--color-rose-400)_13%,var(--background))]! dark:[&_[data-editor-authored-kind~=delete]]:[--suggestion-hover:color-mix(in_oklab,var(--color-rose-400)_20%,var(--background))]! dark:[&_[data-editor-authored-kind~=delete]]:[--suggestion-fg:var(--color-rose-300)]!';

const STATUS_LABEL: Readonly<Record<VoiceRowStatus, string>> = {
  added: 'Voice · Added',
  edited: 'Voice · Edited',
  removed: 'Voice · Removed',
};

const stopEditorFocus = (event: React.MouseEvent) => {
  event.preventDefault();
  event.stopPropagation();
};

function VoiceRowReviewBadge({ rowId }: { rowId: string }) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  // 'authored' only fires on view flips, not on a row's authored marks
  // changing, so the badge follows the document like the review bar does.
  const status = useEditorSelector((ed) => readVoiceRowStatus(ed, rowId), {
    dependsOn: 'document',
  });

  if (!status) return null;

  return (
    <span
      className="mt-0.5 flex w-fit items-center gap-0.5 select-none"
      contentEditable={false}
      data-editor-root-chrome-ignore="true"
      data-slot="voice-review-badge"
      data-state={status}
    >
      <span
        className={cn(
          'rounded-full border bg-background/95 px-1.5 py-px text-[10px] leading-4 font-medium whitespace-nowrap shadow-2xs',
          STATUS_STYLE[status]
        )}
      >
        {STATUS_LABEL[status]}
      </span>
      {!readOnly && (
        <>
          <button
            aria-label="Accept row"
            className="inline-flex size-5 items-center justify-center rounded-full text-emerald-700 transition-colors hover:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-400/20"
            onClick={() => decideVoiceRow(editor, rowId, 'accept')}
            onMouseDown={stopEditorFocus}
            title="Accept row"
            type="button"
          >
            <CheckIcon className="size-3" />
          </button>
          <button
            aria-label="Reject row"
            className="inline-flex size-5 items-center justify-center rounded-full text-rose-700 transition-colors hover:bg-rose-500/15 dark:text-rose-300 dark:hover:bg-rose-400/20"
            onClick={() => decideVoiceRow(editor, rowId, 'reject')}
            onMouseDown={stopEditorFocus}
            title="Reject row"
            type="button"
          >
            <XIcon className="size-3" />
          </button>
        </>
      )}
    </span>
  );
}

function VoiceLedgerRowElement(
  props: EditorElementProps<typeof TableRowPlugin>
) {
  const { id } = props.element;

  return (
    <RowIdContext value={typeof id === 'string' ? id : null}>
      <TableRowElement {...props} />
    </RowIdContext>
  );
}

function VoiceLedgerCellElement(
  props: EditorElementProps<typeof TableCellPlugin>
) {
  const rowId = React.useContext(RowIdContext);
  const activeCell = React.useContext(ActiveCellContext);
  const col = usePath().at(-1);
  const active =
    rowId !== null && activeCell?.rowId === rowId && activeCell.col === col;

  return (
    <LedgerTableCellElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-voice-cell-active': active ? 'true' : undefined,
      }}
    >
      {props.children}
      {active && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 scroll-mb-44 rounded-[3px] bg-emerald-500/8 ring-2 ring-emerald-500/70 ring-inset motion-safe:animate-pulse dark:bg-emerald-400/10 dark:ring-emerald-400/70"
          contentEditable={false}
          data-editor-root-chrome-ignore="true"
          ref={(node) => {
            // Scroll only when the cell sinks under the dock; an unconditional
            // scroll drags the title off the top.
            if (
              node &&
              node.getBoundingClientRect().bottom > window.innerHeight - 140
            ) {
              node.scrollIntoView({ block: 'nearest' });
            }
          }}
        />
      )}
      {col === 0 && rowId !== null && <VoiceRowReviewBadge rowId={rowId} />}
    </LedgerTableCellElement>
  );
}

/** Calculated ledger table that glows on the streaming cell and reviews voice rows inline. */
export const VoiceLedgerTableKit = [
  TablePlugin.configure({
    component: LedgerTableElement,
    initialState: { defaultTableWidth: null },
    slots: { afterEditable: LedgerTableActiveOverlay },
  }),
  TableRowPlugin.configure({ component: VoiceLedgerRowElement }),
  TableCellPlugin.configure({ component: VoiceLedgerCellElement }),
];

function VoiceWaveform() {
  const { analyserRef, speakingRef } = useVoiceLedger();
  const barsRef = React.useRef<Array<HTMLSpanElement | null>>([]);

  React.useEffect(() => {
    let frame = 0;
    let data: Uint8Array<ArrayBuffer> | null = null;

    const tick = (time: number) => {
      const analyser = analyserRef.current;

      if (analyser) {
        if (data?.length !== analyser.frequencyBinCount) {
          data = new Uint8Array(analyser.frequencyBinCount);
        }
        analyser.getByteFrequencyData(data);
      }
      barsRef.current.forEach((bar, index) => {
        if (!bar) return;

        const center = 1 - Math.abs(index - (BAR_COUNT - 1) / 2) / BAR_COUNT;
        let level = 0.12 + 0.05 * Math.sin(time / 320 + index);

        if (analyser && data) {
          const bin =
            data[1 + Math.floor((index * data.length * 0.55) / BAR_COUNT)];

          level = 0.12 + ((bin ?? 0) / 255) * 0.88;
        } else if (speakingRef.current) {
          const syllable = Math.abs(
            Math.sin(time / 95 + index * 0.7) * Math.sin(time / 410)
          );

          level = 0.18 + syllable * center * 0.75 + Math.random() * 0.12;
        }
        bar.style.transform = `scaleY(${Math.min(1, level)})`;
      });
      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(frame);
  }, [analyserRef, speakingRef]);

  return (
    <div aria-hidden="true" className="flex h-6 items-center gap-[3px]">
      {Array.from({ length: BAR_COUNT }, (_, index) => (
        <span
          className="h-full w-[3px] origin-center scale-y-[0.12] rounded-full bg-emerald-500 transition-transform duration-75 dark:bg-emerald-400"
          key={index}
          ref={(node) => {
            barsRef.current[index] = node;
          }}
        />
      ))}
    </div>
  );
}

const CHIP_STYLE: Readonly<Record<VoiceLedgerOp['kind'], string>> = {
  add: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-400/12 dark:text-emerald-300',
  remove:
    'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:border-rose-400/30 dark:bg-rose-400/12 dark:text-rose-300',
  update:
    'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/12 dark:text-amber-300',
};

function VoiceCapsule() {
  const voice = useVoiceLedger();
  const words = voice.transcript.split(/\s+/u).filter(Boolean);
  const shown = words.slice(0, voice.revealed);
  const label =
    voice.phase === 'listening'
      ? 'Listening…'
      : voice.phase === 'streaming'
        ? 'Filling ledger…'
        : (voice.notice ?? 'Proposed for review');

  return (
    <div
      aria-live="polite"
      className="pointer-events-auto mb-2 flex w-full max-w-[min(32rem,calc(100%-1rem))] flex-col gap-1.5 rounded-2xl border border-border/80 bg-background/95 p-2.5 shadow-xl backdrop-blur-md motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2 sm:gap-2 sm:p-3"
      data-slot="voice-capsule"
      data-state={voice.phase}
      role="status"
    >
      <div className="flex items-center gap-2.5">
        <span className="relative flex size-6 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white dark:bg-emerald-400 dark:text-emerald-950">
          {voice.phase !== 'done' && (
            <span className="absolute inset-0 rounded-full bg-emerald-500/60 motion-safe:animate-ping dark:bg-emerald-400/50" />
          )}
          <MicIcon className="relative size-3.5" />
        </span>
        <span className="text-xs font-medium text-foreground">{label}</span>
        <span className="ms-auto">
          <VoiceWaveform />
        </span>
      </div>
      <p className="min-h-5 text-sm leading-snug text-foreground/90">
        {shown.length === 0 ? (
          <span className="text-muted-foreground">
            Say “add three ramen bowls at eighteen fifty”
          </span>
        ) : (
          <>
            {shown.slice(0, -1).join(' ')}{' '}
            <span
              className={cn(
                voice.phase !== 'done' &&
                  'text-emerald-700 dark:text-emerald-300'
              )}
            >
              {shown.at(-1)}
            </span>
          </>
        )}
      </p>
      {voice.chips.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {voice.chips.map((chip) => (
            <span
              className={cn(
                'rounded-full border px-2 py-0.5 text-[11px] font-medium motion-safe:animate-in motion-safe:zoom-in-95',
                CHIP_STYLE[chip.kind]
              )}
              data-slot="voice-chip"
              key={chip.id}
            >
              {chip.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function VoiceComposer() {
  const voice = useVoiceLedger();
  const [value, setValue] = React.useState('');

  return (
    <form
      className="pointer-events-auto mb-2 flex w-full max-w-[min(32rem,calc(100%-1rem))] items-center gap-1.5 rounded-xl border border-border/80 bg-background/95 p-1 ps-3 shadow-lg backdrop-blur-md"
      data-slot="voice-composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (!value.trim()) return;
        voice.runTranscript(value.trim(), { wordMs: TYPED_WORD_MS });
        setValue('');
      }}
    >
      <input
        aria-label="Spoken command"
        autoFocus
        className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        onChange={(event) => setValue(event.target.value)}
        placeholder='Type a spoken command, e.g. "add 4 coffees at $5"…'
        value={value}
      />
      <button
        aria-label="Send command"
        className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
        type="submit"
      >
        <CornerDownLeftIcon className="size-4" />
      </button>
    </form>
  );
}

/** Floating push-to-talk dock with live capsule, spoken takes and typed dictation. */
export function VoiceLedgerDock({ className }: { className?: string }) {
  const voice = useVoiceLedger();
  const holding = voice.phase === 'listening';

  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 bottom-0 z-30 flex flex-col items-center px-2 pb-2 sm:px-6 sm:pb-5',
        className
      )}
      data-slot="voice-ledger-dock"
      data-state={voice.phase}
    >
      {voice.phase !== 'idle' && <VoiceCapsule />}
      {voice.composerOpen && <VoiceComposer />}
      <div className="pointer-events-auto flex max-w-[calc(100%-1rem)] flex-wrap items-center justify-center gap-0.5 rounded-2xl border border-border/80 bg-background/95 p-1 shadow-lg backdrop-blur-md sm:gap-1 sm:rounded-full sm:p-1.5">
        <button
          aria-label="Hold to talk"
          aria-pressed={holding}
          className={cn(
            'inline-flex h-9 touch-none items-center gap-2 rounded-full bg-foreground ps-3 pe-2 text-xs font-semibold text-background shadow-sm transition-transform select-none active:scale-95 motion-reduce:transition-none',
            holding && 'scale-95 bg-emerald-600 dark:bg-emerald-500'
          )}
          data-slot="voice-talk"
          onKeyDown={(event) => {
            if (event.key === 'Enter') voice.runNextTake();
          }}
          onPointerCancel={voice.endHold}
          onPointerDown={(event) => {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            void voice.startHold();
          }}
          onPointerUp={voice.endHold}
          type="button"
        >
          <MicIcon className="size-4" />
          <span>Hold</span>
          <kbd className="rounded-md bg-background/20 px-1.5 py-0.5 font-sans text-[10px] font-medium">
            Space
          </kbd>
        </button>
        {VOICE_LEDGER_TAKES.map((take) => (
          <button
            className="inline-flex h-8 items-center gap-1 rounded-full px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50 sm:px-2.5"
            data-slot="voice-take"
            data-state={voice.played.has(take.id) ? 'played' : 'idle'}
            disabled={voice.phase === 'streaming' || holding}
            key={take.id}
            onClick={() => voice.runTake(take)}
            onMouseDown={(event) => event.preventDefault()}
            type="button"
          >
            {voice.played.has(take.id) && (
              <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
            )}
            {take.label}
          </button>
        ))}
        <button
          aria-label="Type a command"
          aria-pressed={voice.composerOpen}
          className={cn(
            'inline-flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
            voice.composerOpen && 'bg-accent text-foreground'
          )}
          onClick={() => voice.setComposerOpen((open) => !open)}
          onMouseDown={(event) => event.preventDefault()}
          title="Type a command"
          type="button"
        >
          <KeyboardIcon className="size-4" />
        </button>
      </div>
    </div>
  );
}

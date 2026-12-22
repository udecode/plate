'use client';

import { cn } from 'cn';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  EyeIcon,
  EyeOffIcon,
  KeyboardIcon,
  LockIcon,
  Pause,
  PenLine,
  Play,
  RotateCcw,
  TriangleAlert,
  X,
} from 'lucide-react';
import {
  cloneValue,
  type Decoration,
  definePlugin,
  type Editor as PlateEditor,
  TextApi,
} from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import * as engine from './writing-replay-engine';
import type {
  AuthorshipOrigin,
  DocumentProvenance,
  ReplayEvent,
  WritingReplaySession,
} from './writing-replay-engine';

export type WritingReplayFilter = 'all' | AuthorshipOrigin;
export type WritingReplayMode = 'compose' | 'replay';

type Speed = 1 | 2 | 4;

const SPEEDS: readonly Speed[] = [1, 2, 4];
const ORIGINS: readonly AuthorshipOrigin[] = ['typed', 'pasted', 'ai'];
const APPLY_ORIGIN = 'writing-replay:apply';
const PASTE_ORIGIN = 'writing-replay:live-paste';
const AI_ORIGIN = 'writing-replay:live-ai';
const PILL =
  'inline-flex items-center rounded-full border text-xs font-medium transition-colors';

const META = {
  ai: {
    active: 'bg-violet-500/34 ring-1 ring-violet-500/65 dark:bg-violet-400/34',
    badge:
      'border-violet-500/35 bg-violet-500/12 text-violet-700 dark:text-violet-300',
    bar: 'bg-violet-500 dark:bg-violet-400',
    Icon: PlateAiIcon,
    jump: 'border-violet-500/35 bg-violet-500/8 text-violet-700 hover:bg-violet-500/16 dark:text-violet-300',
    label: 'AI Generated',
    short: 'AI',
    span: 'bg-violet-500/20 dark:bg-violet-400/24',
    text: 'text-violet-700 dark:text-violet-300',
  },
  pasted: {
    active: 'bg-amber-500/34 ring-1 ring-amber-500/65 dark:bg-amber-400/34',
    badge:
      'border-amber-500/40 bg-amber-500/14 text-amber-800 dark:text-amber-300',
    bar: 'bg-amber-500 dark:bg-amber-400',
    Icon: Copy,
    jump: 'border-amber-500/35 bg-amber-500/8 text-amber-800 hover:bg-amber-500/16 dark:text-amber-300',
    label: 'Pasted Burst',
    short: 'Pasted',
    span: 'bg-amber-500/22 dark:bg-amber-400/24',
    text: 'text-amber-800 dark:text-amber-300',
  },
  typed: {
    active:
      'bg-emerald-500/28 ring-1 ring-emerald-500/55 dark:bg-emerald-400/30',
    badge:
      'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    bar: 'bg-emerald-500 dark:bg-emerald-400',
    Icon: KeyboardIcon,
    label: 'Human Typed',
    short: 'Typed',
    span: 'bg-emerald-500/14 dark:bg-emerald-400/18',
    text: 'text-emerald-700 dark:text-emerald-300',
  },
} as const;

const BASE_SPAN =
  'rounded-[3px] text-foreground transition-colors duration-150';

/** Paints character-level authorship provenance decorations without mutating the document. */
export const WritingReplayPlugin = definePlugin('writingReplay', {
  decorate: {
    observe: ({ refresh, store }) =>
      store.subscribe(() => refresh({ nodeKeys: 'all' })),
    read: ({ entry: [node, path], store }) => {
      if (!TextApi.isText(node) || !store.get('highlightEnabled')) return [];

      const pathKey = path.join(',');
      const provenance: DocumentProvenance = store.get('provenance');
      const spans = provenance[pathKey];

      if (!spans?.length) return [];

      const filter = store.get('filter');
      const activeId = store.get('activeEventId');
      const out: Decoration[] = [];

      for (const sp of spans) {
        const start = Math.max(0, Math.min(sp.start, node.text.length));
        const end = Math.max(start, Math.min(sp.end, node.text.length));

        if (end <= start) continue;

        const muted = filter !== 'all' && sp.origin !== filter;
        const active = activeId === sp.eventId;
        const m = META[sp.origin];

        out.push({
          attributes: {
            className: muted
              ? 'opacity-30 transition-opacity duration-150'
              : cn(BASE_SPAN, m.span, active && m.active),
            'data-replay-active': active ? '' : undefined,
            'data-replay-author': sp.authorId,
            'data-replay-muted': muted ? '' : undefined,
            'data-replay-origin': sp.origin,
          },
          key: `${pathKey}:${start}-${end}:${sp.origin}`,
          range: {
            anchor: { offset: start, path },
            focus: { offset: end, path },
          },
        });
      }

      return out;
    },
    static: false,
  },
  initialState: () => ({
    activeEventId: null as string | null,
    filter: 'all' as WritingReplayFilter,
    highlightEnabled: true,
    provenance: {} as DocumentProvenance,
  }),
});

/** Kit installing basic blocks, marks, and live writing replay provenance paint. */
export const WritingReplayKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  WritingReplayPlugin,
] as const;

const syncFrame = (editor: PlateEditor, frame: ReplayEvent) => {
  if (engine.hashDocumentValue(editor.read.children()) !== frame.documentHash) {
    editor
      .update({ history: 'skip', origin: APPLY_ORIGIN })
      .value.replace({ children: cloneValue(frame.value) });
  }
};

const frameDelay = (e: ReplayEvent, speed: Speed) =>
  Math.max(
    95,
    Math.round(
      (e.flag === 'paste-burst'
        ? 920
        : e.origin === 'ai'
          ? 460
          : e.charDelta < 0
            ? 420
            : 340) / speed
    )
  );

const barHeight = (e: ReplayEvent) => {
  if (e.flag === 'paste-burst') return 94;

  const mag = Math.log2(Math.abs(e.charDelta) + 2);

  return e.origin === 'ai'
    ? Math.min(86, Math.max(52, Math.round(34 + mag * 8)))
    : e.charDelta < 0
      ? 26
      : Math.min(54, Math.max(20, Math.round(14 + mag * 7)));
};

function IconBtn(props: {
  readonly disabled?: boolean;
  readonly icon: React.ComponentType<{ className?: string }>;
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <Button
      aria-label={props.label}
      className="size-7"
      disabled={props.disabled}
      onClick={props.onClick}
      size="icon"
      variant="ghost"
    >
      <props.icon className="size-3.5" />
    </Button>
  );
}

const initState = (events: readonly ReplayEvent[]) => ({
  currentIndex: Math.max(0, events.length - 1),
  events,
  filter: 'all' as WritingReplayFilter,
  highlightEnabled: true,
  isPlaying: false,
  isStreamingAi: false,
  mode: 'replay' as WritingReplayMode,
  receiptOpen: false,
  speed: 2 as Speed,
  tamperedBackup: null as readonly ReplayEvent[] | null,
});

const tabClass = (on: boolean) =>
  cn(
    'inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium transition-colors md:px-2.5',
    on
      ? 'bg-background text-foreground shadow-xs'
      : 'text-muted-foreground hover:text-foreground'
  );

const EMPTY_DOC = [{ children: [{ text: '' }], type: 'paragraph' }];

const clampIdx = (i: number, len: number) =>
  Math.min(Math.max(0, i), Math.max(0, len - 1));

/** Interactive writing replay studio with live signed capture and HMAC-SHA256 verification. */
export function WritingReplayPlayer({
  className,
  initialSession,
}: {
  readonly className?: string;
  readonly initialSession?: WritingReplaySession;
}) {
  const baseline = React.useMemo(
    () => initialSession ?? engine.createSeededWritingReplaySession(),
    [initialSession]
  );
  const [state, setState] = React.useState(() => initState(baseline.events));

  const stateRef = React.useRef(state);
  const pastePendingRef = React.useRef(false);
  const timersRef = React.useRef<number[]>([]);
  const scrubberRef = React.useRef<HTMLDivElement | null>(null);
  const seqRef = React.useRef(0);

  React.useEffect(() => {
    stateRef.current = state;
  }, [state]);

  React.useEffect(
    () => () => {
      for (const t of timersRef.current) window.clearTimeout(t);
      timersRef.current = [];
    },
    []
  );

  const { events, filter, highlightEnabled, isPlaying, mode, speed } = state;
  const idx = clampIdx(state.currentIndex, events.length);
  const active = events[idx] ?? events[0];

  const editor = useCreateEditor(
    {
      initialValue: cloneValue(baseline.events.at(-1)?.value ?? EMPTY_DOC),
      plugins: WritingReplayKit,
    },
    [baseline]
  );

  const verification = React.useMemo(
    () => engine.verifyReplayChain(events, baseline.signingKey),
    [baseline.signingKey, events]
  );
  const breakdown = React.useMemo(
    () => engine.computeAuthorshipBreakdown(active?.provenance ?? {}),
    [active]
  );
  const firstPaste = events.findIndex((e) => e.flag === 'paste-burst');
  const firstAi = events.findIndex((e) => e.origin === 'ai');

  const patch = (next: Partial<typeof state>) => {
    stateRef.current = { ...stateRef.current, ...next };
    setState((s) => ({ ...s, ...next }));
  };

  const stopStream = () => {
    for (const t of timersRef.current) window.clearTimeout(t);
    timersRef.current = [];
    if (stateRef.current.isStreamingAi) patch({ isStreamingAi: false });
  };

  React.useEffect(() => {
    if (!active) return;

    editor.plugin(WritingReplayPlugin).store.set({
      activeEventId: active.id,
      filter,
      highlightEnabled,
      provenance: active.provenance,
    });
    if (mode === 'replay') syncFrame(editor, active);
  }, [active, editor, filter, highlightEnabled, mode]);

  React.useEffect(
    () =>
      editor.subscribeCommit((commit) => {
        if (
          !commit.docChanged ||
          commit.meta.origin === APPLY_ORIGIN ||
          stateRef.current.mode !== 'compose'
        ) {
          return;
        }

        const isDomPaste = pastePendingRef.current;

        pastePendingRef.current = false;

        const { origin: metaOrigin, summary } = commit.meta;
        const explicitOrigin =
          metaOrigin === PASTE_ORIGIN
            ? 'pasted'
            : metaOrigin === AI_ORIGIN
              ? 'ai'
              : null;
        const updated = engine.recordLiveCommit(
          stateRef.current.events,
          commit.after.children,
          commit.before.children,
          baseline.signingKey,
          explicitOrigin,
          isDomPaste,
          typeof summary === 'string' ? summary : undefined
        );

        if (updated) {
          patch({
            currentIndex: updated.length - 1,
            events: updated,
            tamperedBackup: null,
          });
        }
      }),
    [baseline.signingKey, editor]
  );

  React.useEffect(() => {
    if (
      !isPlaying ||
      mode !== 'replay' ||
      !active ||
      idx >= events.length - 1
    ) {
      return undefined;
    }

    const timer = window.setTimeout(
      () => {
        const next = Math.min(events.length - 1, idx + 1);

        patch({ currentIndex: next, isPlaying: next < events.length - 1 });
      },
      frameDelay(active, speed)
    );

    return () => window.clearTimeout(timer);
  }, [active, events.length, idx, isPlaying, mode, speed]);

  const seekTo = (target: number) =>
    patch({
      currentIndex: clampIdx(target, stateRef.current.events.length),
      isPlaying: false,
      mode: 'replay',
    });

  const switchMode = (nextMode: WritingReplayMode) => {
    stopStream();

    const tipIndex = Math.max(0, stateRef.current.events.length - 1);
    const tip = stateRef.current.events[tipIndex];

    patch({
      currentIndex:
        nextMode === 'compose' ? tipIndex : stateRef.current.currentIndex,
      isPlaying: false,
      mode: nextMode,
    });
    if (nextMode === 'compose' && tip) syncFrame(editor, tip);
  };

  const togglePlay = () => {
    stopStream();
    patch({
      currentIndex: !isPlaying && idx >= events.length - 1 ? 0 : idx,
      isPlaying: !isPlaying,
      mode: 'replay',
    });
  };

  const toggleTamper = () => {
    if (state.tamperedBackup) {
      patch({ events: state.tamperedBackup, tamperedBackup: null });
      return;
    }

    const target =
      firstPaste !== -1
        ? firstPaste
        : firstAi !== -1
          ? firstAi
          : events.length - 1;

    patch({
      currentIndex: Math.max(0, target),
      events: engine.forgeEventOriginForTamperTest(events, Math.max(0, target)),
      isPlaying: false,
      mode: 'replay',
      tamperedBackup: events,
    });
  };

  const insertLiveBlock = (
    origin: string,
    summary: string,
    id: string,
    text: string,
    atOffset?: number
  ) =>
    editor.update({ origin, summary }, (tx) => {
      const hit = atOffset === undefined ? null : editor.read.nodes.byId(id);

      if (hit && atOffset !== undefined) {
        tx.text.insert(text, {
          at: { offset: atOffset, path: [...hit.path, 0] },
        });
      } else {
        tx.nodes.insert(
          { children: [{ text }], id, type: 'paragraph' },
          { at: [editor.read.blockCount()] }
        );
      }
    });

  const insertPaste = () => {
    switchMode('compose');
    seqRef.current += 1;
    insertLiveBlock(
      PASTE_ORIGIN,
      `Pasted quote (+${engine.LIVE_PASTE_SAMPLE_TEXT.length} chars)`,
      `replay-live-paste-${seqRef.current}`,
      engine.LIVE_PASTE_SAMPLE_TEXT
    );
  };

  const streamAi = () => {
    switchMode('compose');
    stopStream();
    patch({ isStreamingAi: true });
    seqRef.current += 1;

    const id = `replay-live-ai-${seqRef.current}`;
    let chars = 0;

    engine.LIVE_AI_SAMPLE_CHUNKS.forEach((text, i, chunks) => {
      const at = chars;

      chars += text.length;

      const done = i === chunks.length - 1;
      const sum = done
        ? `AI Assistant finished block (+${chars} chars)`
        : 'AI Assistant streaming draft';

      timersRef.current.push(
        window.setTimeout(() => {
          insertLiveBlock(AI_ORIGIN, sum, id, text, i ? at : undefined);
          if (done) patch({ isStreamingAi: false });
        }, i * 240)
      );
    });
  };

  const seekFromX = (clientX: number) => {
    const track = scrubberRef.current;
    const count = stateRef.current.events.length;
    const rect = track?.getBoundingClientRect();
    const ratio =
      rect && count > 1
        ? Math.min(
            1,
            Math.max(0, (clientX - rect.left) / Math.max(1, rect.width))
          )
        : 0;

    seekTo(Math.round(ratio * Math.max(0, count - 1)));
  };

  const handleScrubberKey = (e: React.KeyboardEvent) => {
    const { key } = e;
    const target =
      key === 'ArrowLeft'
        ? idx - 1
        : key === 'ArrowRight'
          ? idx + 1
          : key === 'Home'
            ? 0
            : key === 'End'
              ? events.length - 1
              : null;

    if (key === ' ') {
      e.preventDefault();
      togglePlay();
    } else if (target !== null) {
      e.preventDefault();
      seekTo(target);
    }
  };

  const isVerified = verification.status === 'verified';
  const StatusIcon = isVerified ? LockIcon : TriangleAlert;
  const PlayIcon = isPlaying ? Pause : Play;
  const HighlightIcon = highlightEnabled ? EyeIcon : EyeOffIcon;
  const activeMeta = active ? META[active.origin] : null;
  const isModified =
    state.tamperedBackup !== null || events.length !== baseline.events.length;
  const playheadPct =
    events.length > 1 ? (idx / (events.length - 1)) * 100 : 100;
  const percents: Record<AuthorshipOrigin, number> = {
    ai: breakdown.aiPercent,
    pasted: breakdown.pastedPercent,
    typed: breakdown.typedPercent,
  };
  const statusLabel = isVerified
    ? `Signed · ${verification.checkedCount}/${events.length}`
    : `Tampered · #${verification.brokenAtIndex + 1}`;
  const receiptHash = engine.formatShortHash(
    isVerified ? verification.rootHash : verification.foundHash
  );

  return (
    <div
      className={cn(
        'flex h-full min-h-0 w-full flex-col bg-background text-foreground',
        className
      )}
      data-slot="writing-replay"
    >
      <header className="relative flex h-11 shrink-0 items-center gap-1 border-b bg-background/95 px-2 backdrop-blur-xs md:gap-2 md:px-3">
        <div
          aria-label="Replay workspace mode"
          className="inline-flex shrink-0 items-center rounded-lg border bg-muted/50 p-0.5"
          role="tablist"
        >
          <button
            aria-selected={mode === 'replay'}
            className={tabClass(mode === 'replay')}
            data-slot="writing-replay-mode-replay"
            onClick={() => switchMode('replay')}
            role="tab"
            type="button"
          >
            <Play className="size-3 max-md:hidden" /> Replay
          </button>
          <button
            aria-selected={mode === 'compose'}
            className={tabClass(mode === 'compose')}
            data-slot="writing-replay-mode-compose"
            onClick={() => switchMode('compose')}
            role="tab"
            type="button"
          >
            <PenLine className="size-3 max-md:hidden" />
            <span>
              Write<span className="max-md:sr-only"> live</span>
            </span>
          </button>
        </div>

        <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
          <div
            aria-label="Authorship breakdown"
            className="flex shrink-0 items-center md:mx-auto md:gap-1.5"
            data-slot="writing-replay-breakdown"
            role="group"
          >
            {ORIGINS.map((o) => (
              <button
                aria-pressed={filter === o}
                className={cn(
                  PILL,
                  'h-7 gap-1 px-1 whitespace-nowrap tabular-nums md:px-2.5',
                  filter === o
                    ? META[o].badge
                    : 'border-transparent hover:bg-muted md:border-border/70'
                )}
                data-origin={o}
                data-slot="writing-replay-filter-chip"
                key={o}
                onClick={() =>
                  patch({
                    filter: filter === o ? 'all' : o,
                    highlightEnabled: true,
                  })
                }
                type="button"
              >
                <span className={META[o].text}>{META[o].short}</span>
                <strong className="font-semibold text-foreground">
                  {percents[o]}%
                </strong>
              </button>
            ))}
          </div>

          <button
            aria-label={`${highlightEnabled ? 'Hide' : 'Show'} authorship highlights`}
            aria-pressed={highlightEnabled}
            className={cn(
              'inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs font-medium transition-colors hover:text-foreground md:px-2',
              highlightEnabled ? 'text-foreground' : 'text-muted-foreground'
            )}
            data-slot="writing-replay-highlight-toggle"
            onClick={() => patch({ highlightEnabled: !highlightEnabled })}
            type="button"
          >
            <HighlightIcon className="size-3.5" />
            <span className="max-md:hidden">Highlights</span>
          </button>
        </div>

        <button
          aria-expanded={state.receiptOpen}
          className={cn(
            PILL,
            'h-7 shrink-0 gap-1.5 px-1.5 whitespace-nowrap md:px-2.5',
            isVerified
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/16 dark:text-emerald-300'
              : 'border-destructive/50 bg-destructive/12 text-destructive hover:bg-destructive/18'
          )}
          data-slot="writing-replay-receipt-trigger"
          data-state={verification.status}
          onClick={() => patch({ receiptOpen: !state.receiptOpen })}
          type="button"
        >
          <StatusIcon className="size-3.5 shrink-0" />
          <span className="max-md:sr-only">{statusLabel}</span>
        </button>

        <div
          aria-hidden="true"
          className="absolute inset-x-0 -bottom-px flex h-0.5 bg-muted"
        >
          {ORIGINS.map((o) => (
            <div
              className={META[o].bar}
              key={o}
              style={{ width: `${percents[o]}%` }}
            />
          ))}
        </div>
      </header>

      {state.receiptOpen && (
        <section
          aria-label="Signed authorship receipt"
          className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b bg-muted/35 px-3 py-2.5 text-xs"
          data-slot="writing-replay-receipt-panel"
        >
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-1.5 font-semibold">
              <StatusIcon
                className={cn(
                  'size-3.5',
                  isVerified
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-destructive'
                )}
              />
              {isVerified
                ? 'Authorship chain verified (HMAC-SHA256)'
                : `Tamper detected at frame #${verification.brokenAtIndex + 1} (${verification.reason})`}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-muted-foreground">
              <span>key: {baseline.signingKeyId}</span>
              <span>root: {receiptHash}</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              data-slot="writing-replay-tamper-toggle"
              onClick={toggleTamper}
              size="sm"
              variant={state.tamperedBackup ? 'default' : 'outline'}
            >
              {state.tamperedBackup
                ? 'Restore signed chain'
                : 'Simulate tamper'}
            </Button>
            <IconBtn
              icon={X}
              label="Close receipt"
              onClick={() => patch({ receiptOpen: false })}
            />
          </div>
        </section>
      )}

      <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/20 px-3 py-2.5">
        <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col overflow-hidden rounded-xl border bg-background shadow-xs">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs">
            {mode === 'replay' && active && activeMeta ? (
              <>
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={cn(
                      PILL,
                      'shrink-0 gap-1 px-2 py-0.5 font-semibold',
                      activeMeta.badge
                    )}
                    data-slot="writing-replay-active-origin"
                  >
                    <activeMeta.Icon className="size-3" />
                    {activeMeta.label}
                  </span>
                  <span className="truncate font-medium">{active.summary}</span>
                </div>
                <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                  {baseline.authors[active.authorId] ?? active.authorId} ·{' '}
                  {engine.formatReplayClock(active.timestampMs)}
                </span>
              </>
            ) : (
              <>
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <PenLine className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                  Type or paste below. Every commit signs into the timeline.
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    className="h-6 px-2 text-xs"
                    data-slot="writing-replay-insert-paste"
                    onClick={insertPaste}
                    size="sm"
                    variant="outline"
                  >
                    <Copy className="size-3 text-amber-600 dark:text-amber-400" />
                    Paste quote
                  </Button>
                  <Button
                    className="h-6 px-2 text-xs"
                    data-slot="writing-replay-stream-ai"
                    disabled={state.isStreamingAi}
                    onClick={streamAi}
                    size="sm"
                    variant="outline"
                  >
                    <PlateAiIcon className="size-3 text-violet-600 dark:text-violet-400" />
                    {state.isStreamingAi ? 'Streaming…' : 'Stream AI'}
                  </Button>
                </div>
              </>
            )}
          </div>

          <EditorRoot editor={editor} readOnly={mode === 'replay'}>
            <EditorFrame className="min-h-0 flex-1 overflow-y-auto">
              <EditorContainer className="h-auto min-h-full">
                <Editor
                  aria-label="Writing replay document"
                  className="px-4 py-3.5 text-base leading-relaxed sm:px-7 sm:py-5"
                  onPaste={() => {
                    pastePendingRef.current =
                      stateRef.current.mode === 'compose';
                  }}
                  variant="none"
                />
              </EditorContainer>
            </EditorFrame>
          </EditorRoot>
        </div>
      </main>

      <footer
        className="shrink-0 space-y-1.5 border-t bg-background px-3 py-2"
        data-slot="writing-replay-timeline"
      >
        <div
          aria-label="Writing timeline scrubber"
          aria-valuemax={events.length}
          aria-valuemin={1}
          aria-valuenow={idx + 1}
          aria-valuetext={
            active
              ? `Frame ${idx + 1} of ${events.length}: ${active.summary}`
              : undefined
          }
          className="relative flex h-9 w-full cursor-ew-resize touch-none items-end gap-[3px] rounded-lg border bg-muted/35 px-2.5 pt-1.5 pb-1 select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          data-slot="writing-replay-scrubber"
          onKeyDown={handleScrubberKey}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            seekFromX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              seekFromX(e.clientX);
            }
          }}
          ref={scrubberRef}
          role="slider"
          tabIndex={0}
        >
          {events.map((event, i) => {
            const broken = !isVerified && verification.brokenAtIndex === i;

            return (
              <div
                className="relative flex h-full flex-1 items-end justify-center"
                key={event.id}
              >
                {(event.flag === 'paste-burst' || broken) && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      'absolute -top-0.5 size-1.5 rounded-full',
                      broken ? 'bg-destructive' : 'bg-amber-500'
                    )}
                  />
                )}
                <span
                  aria-hidden="true"
                  className={cn(
                    'w-full max-w-2.5 rounded-t-[2px] transition-all duration-100',
                    broken ? 'bg-destructive' : META[event.origin].bar,
                    i === idx
                      ? 'opacity-100 ring-1 ring-foreground/60'
                      : i <= idx
                        ? 'opacity-85'
                        : 'opacity-28'
                  )}
                  style={{ height: `${barHeight(event)}%` }}
                />
              </div>
            );
          })}

          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-1 bottom-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground transition-[left] duration-75"
            style={{
              left: `calc(10px + (100% - 20px) * ${playheadPct / 100})`,
            }}
          >
            <span className="absolute -top-1 left-1/2 size-2.5 -translate-x-1/2 rounded-full border-2 border-background bg-foreground shadow-xs" />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1 sm:gap-2">
          <div className="flex items-center gap-1">
            <Button
              aria-label={isPlaying ? 'Pause replay' : 'Play replay'}
              className="h-7 gap-1.5 rounded-full px-3 text-xs"
              data-slot="writing-replay-play-toggle"
              onClick={togglePlay}
              size="sm"
            >
              <PlayIcon className="size-3" />
              {isPlaying
                ? 'Pause'
                : idx >= events.length - 1
                  ? 'Replay'
                  : 'Play'}
            </Button>

            <IconBtn
              disabled={idx <= 0}
              icon={ChevronLeft}
              label="Previous edit"
              onClick={() => seekTo(idx - 1)}
            />
            <IconBtn
              disabled={idx >= events.length - 1}
              icon={ChevronRight}
              label="Next edit"
              onClick={() => seekTo(idx + 1)}
            />

            <button
              aria-label={`Playback speed ${speed}x`}
              className="inline-flex h-7 items-center rounded-md border px-2 font-mono text-xs font-medium text-muted-foreground tabular-nums hover:text-foreground"
              data-slot="writing-replay-speed"
              onClick={() =>
                patch({
                  speed: SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length],
                })
              }
              type="button"
            >
              {speed}x
            </button>

            <span className="ml-1 font-mono text-xs text-muted-foreground tabular-nums">
              {idx + 1}/{events.length}
            </span>

            {isModified && (
              <IconBtn
                icon={RotateCcw}
                label="Reset demo timeline"
                onClick={() => {
                  stopStream();
                  patch(initState(baseline.events));
                }}
              />
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {firstPaste !== -1 && (
              <button
                className={cn(
                  PILL,
                  'h-7 gap-1 px-2.5',
                  idx === firstPaste ? META.pasted.badge : META.pasted.jump
                )}
                data-slot="writing-replay-jump-paste"
                onClick={() => seekTo(firstPaste)}
                type="button"
              >
                <TriangleAlert className="size-3 max-sm:hidden" />
                <span>
                  Paste<span className="max-sm:sr-only"> burst</span>
                </span>
              </button>
            )}
            {firstAi !== -1 && (
              <button
                className={cn(
                  PILL,
                  'h-7 gap-1 px-2.5',
                  idx >= firstAi && active?.origin === 'ai'
                    ? META.ai.badge
                    : META.ai.jump
                )}
                data-slot="writing-replay-jump-ai"
                onClick={() => seekTo(firstAi)}
                type="button"
              >
                <PlateAiIcon className="size-3 max-sm:hidden" />
                <span>
                  AI<span className="max-sm:sr-only"> block</span>
                </span>
              </button>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}

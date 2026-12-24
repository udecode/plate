'use client';

import { cn } from 'cn';
import {
  ChevronDown,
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
} from 'lucide-react';
import {
  cloneValue,
  type Decoration,
  type Descendant,
  definePlugin,
  type Editor as PlateEditor,
  type Path,
  type StateStore,
  isTextNode,
  blockCount,
  childrenGet,
  nodesById,
  nodesInsert,
  textInsert,
  valueReplace,
  decorationFacet,
  getPluginStore,
  pluginStoreFacet,
  provide,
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
      'border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-700 dark:bg-violet-500/15 dark:text-violet-300',
    bar: 'bg-violet-600 dark:bg-violet-400',
    Icon: PlateAiIcon,
    label: 'AI block',
    short: 'AI',
    span: 'bg-violet-500/20 dark:bg-violet-400/24',
    text: 'text-violet-700 dark:text-violet-300',
  },
  pasted: {
    active: 'bg-amber-500/34 ring-1 ring-amber-500/65 dark:bg-amber-400/34',
    badge:
      'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
    bar: 'bg-amber-700 dark:bg-amber-400',
    Icon: Copy,
    label: 'Paste burst',
    short: 'Pasted',
    span: 'bg-amber-500/22 dark:bg-amber-400/24',
    text: 'text-amber-800 dark:text-amber-300',
  },
  typed: {
    active:
      'bg-emerald-500/28 ring-1 ring-emerald-500/55 dark:bg-emerald-400/30',
    badge:
      'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
    bar: 'bg-emerald-700 dark:bg-emerald-400',
    Icon: KeyboardIcon,
    label: 'Human typed',
    short: 'Typed',
    span: 'bg-emerald-500/14 dark:bg-emerald-400/18',
    text: 'text-emerald-700 dark:text-emerald-300',
  },
} as const;

const BASE_SPAN =
  'rounded-[3px] text-foreground transition-colors duration-150';

/** Paints character-level authorship provenance decorations without mutating the document. */
export const WritingReplayPlugin = definePlugin({
  key: 'writingReplay',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'writingReplay',
        initialState: () => ({
          activeEventId: null as string | null,
          filter: 'all' as WritingReplayFilter,
          highlightEnabled: true,
          provenance: {} as DocumentProvenance,
          tamperedEventId: null as string | null,
        }),
      }),
      provide(decorationFacet, {
        decorate: {
          observe: ({
            refresh,
            store,
          }: {
            refresh: (opts: { nodeKeys: 'all' }) => void;
            store: StateStore<{
              activeEventId: string | null;
              filter: WritingReplayFilter;
              highlightEnabled: boolean;
              provenance: DocumentProvenance;
              tamperedEventId: string | null;
            }>;
          }) => store.subscribe(() => refresh({ nodeKeys: 'all' })),
          read: ({
            entry: [node, path],
            store,
          }: {
            entry: readonly [Descendant, Path];
            store: StateStore<{
              activeEventId: string | null;
              filter: WritingReplayFilter;
              highlightEnabled: boolean;
              provenance: DocumentProvenance;
              tamperedEventId: string | null;
            }>;
          }) => {
            if (!isTextNode(node) || !store.get('highlightEnabled')) return [];

            const pathKey = path.join(',');
            const provenance: DocumentProvenance = store.get('provenance');
            const spans = provenance[pathKey];

            if (!spans?.length) return [];

            const filter = store.get('filter');
            const activeId = store.get('activeEventId');
            const tamperedId = store.get('tamperedEventId');
            const out: Decoration[] = [];

            for (const sp of spans) {
              const start = Math.max(0, Math.min(sp.start, node.text.length));
              const end = Math.max(start, Math.min(sp.end, node.text.length));

              if (end <= start) continue;

              const tampered = tamperedId !== null && sp.eventId === tamperedId;
              const muted =
                !tampered && filter !== 'all' && sp.origin !== filter;
              const active = activeId === sp.eventId;
              const m = META[sp.origin];

              out.push({
                attributes: {
                  className: muted
                    ? 'text-neutral-500 transition-colors duration-150 dark:text-neutral-400'
                    : tampered
                      ? cn(
                          BASE_SPAN,
                          'bg-red-500/20 ring-1 ring-red-600/75 dark:bg-red-500/28 dark:ring-red-400/75'
                        )
                      : cn(BASE_SPAN, m.span, active && m.active),
                  'data-replay-active': active ? '' : undefined,
                  'data-replay-author': sp.authorId,
                  'data-replay-muted': muted ? '' : undefined,
                  'data-replay-origin': sp.origin,
                  'data-replay-tampered': tampered ? '' : undefined,
                },
                key: `${pathKey}:${start}-${end}:${sp.origin}:${tampered ? 't' : 'v'}`,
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
        pluginKey: 'writingReplay',
      }),
    ];
  },
});

/** Kit installing basic blocks, marks, and live writing replay provenance paint. */
export const WritingReplayKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  WritingReplayPlugin,
] as const;

const syncFrame = (editor: PlateEditor, frame: ReplayEvent) => {
  if (engine.hashDocumentValue(childrenGet(editor)) !== frame.documentHash) {
    editor.update({ history: 'skip', origin: APPLY_ORIGIN }, (tx) => {
      valueReplace(tx, { children: cloneValue(frame.value) });
    });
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

const barHeight = (e: ReplayEvent, broken = false) => {
  if (broken || e.flag === 'paste-burst') return 94;

  const mag = Math.log2(Math.abs(e.charDelta) + 2);

  return e.origin === 'ai'
    ? Math.min(86, Math.max(52, Math.round(34 + mag * 8)))
    : e.charDelta < 0
      ? 26
      : Math.min(54, Math.max(20, Math.round(14 + mag * 7)));
};

function IconBtn(props: {
  readonly className?: string;
  readonly disabled?: boolean;
  readonly icon: React.ComponentType<{ className?: string }>;
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <Button
      aria-label={props.label}
      className={cn('size-8 md:size-7', props.className)}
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
  chainRestoredNotice: false,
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

const tabClass =
  'inline-flex h-full items-center py-[3px] first:pr-0.5 first:pl-[3px] last:pr-[3px] last:pl-0.5';

const tabInnerClass = (on: boolean) =>
  cn(
    'inline-flex h-full items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium transition-colors',
    on
      ? 'bg-background text-foreground shadow-xs'
      : 'text-muted-foreground hover:text-foreground'
  );

const EMPTY_DOC = [{ children: [{ text: '' }], type: 'paragraph' }];

const clampIdx = (i: number, len: number) =>
  Math.min(Math.max(0, i), Math.max(0, len - 1));

const compactSummary = (summary: string) => {
  const pasteMatch = /^Clipboard paste burst \((.+)\)$/u.exec(summary);

  if (pasteMatch) return pasteMatch[1];

  const aiMatch = /^AI Assistant (?:started )?(.+)$/u.exec(summary);

  if (aiMatch) {
    const rest = aiMatch[1];

    return rest[0].toUpperCase() + rest.slice(1);
  }

  return summary;
};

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
  const editorFrameRef = React.useRef<HTMLDivElement | null>(null);
  const prevEventsLenRef = React.useRef(baseline.events.length);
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
    if (mode === 'compose' && events.length > prevEventsLenRef.current) {
      window.requestAnimationFrame(() => {
        const scroller = editorFrameRef.current?.querySelector<HTMLElement>(
          '[data-slot="editor-container"]'
        );

        if (scroller) scroller.scrollTop = scroller.scrollHeight;
      });
    }
    prevEventsLenRef.current = events.length;
  }, [events.length, mode]);

  const tamperedEventId =
    verification.status === 'tampered'
      ? (events[verification.brokenAtIndex]?.id ?? null)
      : null;

  React.useEffect(() => {
    if (!active) return;

    getPluginStore(editor, WritingReplayPlugin).set({
      activeEventId: active.id,
      filter,
      highlightEnabled,
      provenance: active.provenance,
      tamperedEventId,
    });
    if (mode === 'replay') syncFrame(editor, active);
  }, [active, editor, filter, highlightEnabled, mode, tamperedEventId]);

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
            chainRestoredNotice: false,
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

  const seekTo = (target: number) => {
    const clamped = clampIdx(target, stateRef.current.events.length);
    const nextEvent = stateRef.current.events[clamped];
    const clearFilter =
      stateRef.current.filter !== 'all' &&
      nextEvent &&
      nextEvent.origin !== stateRef.current.filter;

    patch({
      currentIndex: clamped,
      filter: clearFilter ? 'all' : stateRef.current.filter,
      isPlaying: false,
      mode: 'replay',
    });
  };

  const switchMode = (nextMode: WritingReplayMode) => {
    stopStream();

    const wasTampered =
      nextMode === 'compose' && stateRef.current.tamperedBackup !== null;
    const cleanEvents = wasTampered
      ? (stateRef.current.tamperedBackup ?? stateRef.current.events)
      : stateRef.current.events;
    const tipIndex = Math.max(0, cleanEvents.length - 1);
    const tip = cleanEvents[tipIndex];

    patch({
      chainRestoredNotice: wasTampered,
      currentIndex:
        nextMode === 'compose' ? tipIndex : stateRef.current.currentIndex,
      events: cleanEvents,
      filter: nextMode === 'compose' ? 'all' : stateRef.current.filter,
      isPlaying: false,
      mode: nextMode,
      receiptOpen:
        nextMode === 'compose' ? false : stateRef.current.receiptOpen,
      tamperedBackup:
        nextMode === 'compose' ? null : stateRef.current.tamperedBackup,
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
    if (state.tamperedBackup || !isVerified) {
      patch({
        events: state.tamperedBackup ?? baseline.events,
        tamperedBackup: null,
      });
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
      filter: 'all',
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
      const hit = atOffset === undefined ? null : nodesById(editor, id);

      if (hit && atOffset !== undefined) {
        textInsert(tx, text, {
          at: { offset: atOffset, path: [...hit.path, 0] },
        });
      } else {
        nodesInsert(
          tx,
          { children: [{ text }], id, type: 'paragraph' },
          { at: [blockCount(editor)] }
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

    if (!rect || count <= 1) {
      seekTo(0);
      return;
    }

    const innerWidth = Math.max(1, rect.width - 20);
    const ratio = Math.min(
      0.9999,
      Math.max(0, (clientX - rect.left - 10) / innerWidth)
    );

    seekTo(Math.floor(ratio * count));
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
  const tamperedIndex = isVerified ? -1 : verification.brokenAtIndex;
  const pasteJumpIndex = firstPaste !== -1 ? firstPaste : tamperedIndex;
  const isForgedFrame = !isVerified && verification.brokenAtIndex === idx;
  const isFinalOverview =
    isVerified &&
    !isPlaying &&
    idx === events.length - 1 &&
    events.length === baseline.events.length;
  const StatusIcon = isVerified ? LockIcon : TriangleAlert;
  const PlayIcon = isPlaying ? Pause : Play;
  const HighlightIcon = highlightEnabled ? EyeIcon : EyeOffIcon;
  const activeMeta = active ? META[active.origin] : null;
  const showReset =
    events.length !== baseline.events.length ||
    (!isVerified && !state.receiptOpen);
  const playheadLeft =
    events.length > 0
      ? `calc(10px + (100% - ${20 + Math.max(0, events.length - 1) * 3}px) * ${(idx + 0.5) / events.length} + ${idx * 3}px)`
      : '50%';
  const percents: Record<AuthorshipOrigin, number> = {
    ai: breakdown.aiPercent,
    pasted: breakdown.pastedPercent,
    typed: breakdown.typedPercent,
  };
  const statusLabel = isVerified ? 'Verified' : 'Tampered';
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
      <header className="relative flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b bg-background/95 px-3 py-1.5 backdrop-blur-xs md:grid md:h-11 md:grid-cols-[1fr_auto_1fr] md:py-0">
        <div
          aria-label="Replay workspace mode"
          className="order-1 inline-flex h-9 shrink-0 items-center justify-self-start rounded-lg bg-muted/50 ring-1 ring-border ring-inset md:h-7"
          role="tablist"
        >
          <button
            aria-selected={mode === 'replay'}
            className={tabClass}
            data-slot="writing-replay-mode-replay"
            onClick={() => switchMode('replay')}
            role="tab"
            type="button"
          >
            <span className={tabInnerClass(mode === 'replay')}>Timeline</span>
          </button>
          <button
            aria-selected={mode === 'compose'}
            className={tabClass}
            data-slot="writing-replay-mode-compose"
            onClick={() => switchMode('compose')}
            role="tab"
            type="button"
          >
            <span className={tabInnerClass(mode === 'compose')}>
              Write live
            </span>
          </button>
        </div>

        <div
          aria-label="Authorship breakdown"
          className="order-3 flex w-full shrink-0 items-center justify-center gap-1.5 justify-self-center md:order-2 md:w-auto"
          data-slot="writing-replay-breakdown"
          role="group"
        >
          {ORIGINS.map((o) => (
            <button
              aria-pressed={filter === o}
              className={cn(
                PILL,
                'h-9 gap-1 px-2.5 whitespace-nowrap tabular-nums md:h-7',
                filter === o
                  ? 'border-foreground/50 bg-muted/80 ring-1 ring-foreground/15'
                  : 'border-border bg-background hover:bg-muted'
              )}
              data-origin={o}
              data-slot="writing-replay-filter-chip"
              key={o}
              onClick={() => {
                const nextFilter = filter === o ? 'all' : o;
                const needsOverview =
                  nextFilter !== 'all' &&
                  mode === 'replay' &&
                  active &&
                  active.origin !== nextFilter;

                patch({
                  currentIndex: needsOverview
                    ? Math.max(0, events.length - 1)
                    : stateRef.current.currentIndex,
                  filter: nextFilter,
                  highlightEnabled: true,
                  isPlaying: false,
                });
              }}
              type="button"
            >
              <span className={META[o].text}>{META[o].short}</span>
              <strong className="inline-block w-[38px] text-right font-semibold text-foreground tabular-nums">
                {percents[o]}%
              </strong>
            </button>
          ))}
        </div>

        <div className="order-2 ml-auto flex shrink-0 items-center gap-1.5 justify-self-end md:order-3 md:ml-0">
          <button
            aria-label={`${highlightEnabled ? 'Hide' : 'Show'} authorship highlights`}
            aria-pressed={highlightEnabled}
            className={cn(
              PILL,
              'size-9 shrink-0 justify-center gap-1.5 md:h-7 md:w-auto md:px-2.5',
              highlightEnabled
                ? 'border-foreground/45 bg-muted/80 text-foreground ring-1 ring-foreground/15 hover:bg-muted'
                : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
            )}
            data-slot="writing-replay-highlight-toggle"
            onClick={() => patch({ highlightEnabled: !highlightEnabled })}
            type="button"
          >
            <HighlightIcon className="size-3.5" />
            <span className="max-md:hidden">Highlights</span>
          </button>

          <button
            aria-expanded={state.receiptOpen}
            className={cn(
              PILL,
              'h-9 w-[116px] shrink-0 justify-center gap-1.5 px-2.5 whitespace-nowrap md:h-7',
              isVerified
                ? cn(
                    'text-emerald-700 hover:bg-emerald-100/80 dark:bg-emerald-500/12 dark:text-emerald-300',
                    state.receiptOpen
                      ? 'border-emerald-600 bg-emerald-100/80 ring-1 ring-emerald-700/40 dark:border-emerald-400'
                      : 'border-emerald-300 bg-emerald-50 dark:border-emerald-700'
                  )
                : cn(
                    'text-red-700 hover:bg-red-100/80 dark:bg-red-950/60 dark:text-red-300',
                    state.receiptOpen
                      ? 'border-red-600 bg-red-100/80 ring-1 ring-red-700/40 dark:border-red-400'
                      : 'border-red-300 bg-red-50 dark:border-red-800'
                  )
            )}
            data-slot="writing-replay-receipt-trigger"
            data-state={verification.status}
            onClick={() => patch({ receiptOpen: !state.receiptOpen })}
            type="button"
          >
            <StatusIcon className="size-3.5 shrink-0" />
            <span>{statusLabel}</span>
            <ChevronDown
              className={cn(
                'size-3 shrink-0 transition-transform',
                state.receiptOpen && 'rotate-180'
              )}
            />
          </button>
        </div>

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
          className="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/35 px-3 py-1 text-xs md:gap-2.5 md:py-2"
          data-slot="writing-replay-receipt-panel"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-1.5 font-semibold">
              <StatusIcon
                className={cn(
                  'size-3.5 shrink-0',
                  isVerified
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-red-700 dark:text-red-300'
                )}
              />
              <span className="truncate max-md:hidden">
                {isVerified
                  ? 'Signed chain verified (HMAC-SHA256)'
                  : `Hash mismatch at commit #${verification.brokenAtIndex + 1}`}
              </span>
              <span className="truncate md:hidden">
                {isVerified
                  ? 'Verified · HMAC-SHA256'
                  : `Hash mismatch · #${verification.brokenAtIndex + 1}`}
              </span>
            </div>

            <div className="hidden min-w-0 flex-wrap gap-x-3 font-mono text-xs leading-tight text-muted-foreground md:flex">
              <span className="truncate">key: {baseline.signingKeyId}</span>
              <span className="truncate">root: {receiptHash}</span>
            </div>
          </div>

          <Button
            className={cn(
              'h-9 shrink-0 px-2.5 text-xs md:h-7',
              !isVerified &&
                'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/80 dark:border-emerald-700 dark:bg-emerald-500/12 dark:text-emerald-300'
            )}
            data-slot="writing-replay-tamper-toggle"
            onClick={toggleTamper}
            size="sm"
            variant="outline"
          >
            {isVerified ? (
              'Simulate tamper'
            ) : (
              <>
                <span className="max-md:hidden">Restore signed chain</span>
                <span className="md:hidden">Restore chain</span>
              </>
            )}
          </Button>
        </section>
      )}

      <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/20 px-3 py-2.5">
        <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col overflow-hidden rounded-xl border bg-background shadow-xs">
          <div className="flex h-11 shrink-0 flex-nowrap items-center justify-between gap-2 border-b bg-muted/30 px-3 text-xs md:h-10">
            {mode === 'replay' && active && activeMeta ? (
              <>
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  {isForgedFrame ? (
                    <span
                      className="inline-flex min-w-0 items-center gap-1.5 font-medium text-red-700 dark:text-red-300"
                      data-slot="writing-replay-active-origin"
                    >
                      <TriangleAlert className="size-3.5 shrink-0" />
                      <span className="truncate max-sm:hidden">
                        Claimed: Typed · Actual: Pasted
                      </span>
                      <span className="truncate sm:hidden">
                        Says typed, was pasted
                      </span>
                    </span>
                  ) : isFinalOverview ? (
                    <span className="inline-flex h-6 items-center truncate font-medium">
                      Completed essay
                    </span>
                  ) : (
                    <>
                      <span
                        className={cn(
                          PILL,
                          'h-6 shrink-0 gap-1 px-2 font-semibold',
                          activeMeta.badge
                        )}
                        data-slot="writing-replay-active-origin"
                      >
                        <activeMeta.Icon
                          className={
                            active.origin === 'ai' ? 'size-4' : 'size-3'
                          }
                        />
                        {activeMeta.label}
                      </span>
                      <span className="truncate font-medium">
                        {compactSummary(active.summary)}
                      </span>
                    </>
                  )}
                </div>
                <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                  <span className="max-sm:hidden">
                    {isForgedFrame
                      ? `Commit #${idx + 1}`
                      : (baseline.authors[active.authorId] ??
                        active.authorId)}{' '}
                    ·{' '}
                  </span>
                  <span className="sm:hidden">
                    {idx + 1}/{events.length} ·{' '}
                  </span>
                  {engine.formatReplayClock(active.timestampMs)}
                </span>
              </>
            ) : (
              <>
                <span className="inline-flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
                  {state.chainRestoredNotice ? (
                    <>
                      <LockIcon
                        className={cn('size-3.5 shrink-0', META.typed.text)}
                      />
                      <span className="truncate font-medium text-emerald-700 dark:text-emerald-300">
                        <span className="max-sm:hidden">
                          Signed chain restored. Type or paste to sign new
                          commits.
                        </span>
                        <span className="sm:hidden">Chain restored</span>
                      </span>
                    </>
                  ) : (
                    <>
                      <PenLine
                        className={cn('size-3.5 shrink-0', META.typed.text)}
                      />
                      <span className="truncate">
                        <span className="max-sm:hidden">
                          Type or paste below. Every commit signs into the
                          timeline.
                        </span>
                        <span className="sm:hidden">Type or paste</span>
                      </span>
                    </>
                  )}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    className="h-9 px-2.5 text-xs md:h-7"
                    data-slot="writing-replay-insert-paste"
                    onClick={insertPaste}
                    size="sm"
                    variant="outline"
                  >
                    <Copy className={cn('size-3', META.pasted.text)} />
                    Paste quote
                  </Button>
                  <Button
                    className="h-9 px-2.5 text-xs md:h-7"
                    data-slot="writing-replay-stream-ai"
                    disabled={state.isStreamingAi}
                    onClick={streamAi}
                    size="sm"
                    variant="outline"
                  >
                    <PlateAiIcon
                      className={cn('size-4', META.ai.text)}
                      state={state.isStreamingAi ? 'writing' : 'idle'}
                    />
                    {state.isStreamingAi ? 'Streaming…' : 'Stream AI'}
                  </Button>
                </div>
              </>
            )}
          </div>

          <EditorRoot editor={editor} readOnly={mode === 'replay'}>
            <EditorFrame className="min-h-0 flex-1" ref={editorFrameRef}>
              <EditorContainer className="min-h-0 flex-1">
                <Editor
                  aria-label="Writing replay document"
                  className="px-4 pt-3.5 pb-6 text-base leading-relaxed sm:px-7 sm:py-5"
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
              ? `Commit ${idx + 1} of ${events.length}: ${active.summary}`
              : undefined
          }
          className="relative flex h-10 w-full cursor-ew-resize touch-none items-end gap-[3px] rounded-lg border bg-muted/35 px-2.5 pt-3 pb-1 select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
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
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-2.5 bottom-1 z-0 h-px bg-border"
          />

          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-1 z-0 w-0.5 -translate-x-1/2 bg-foreground/75 transition-[left] duration-75"
            style={{ left: playheadLeft }}
          />

          {events.map((event, i) => {
            const broken = !isVerified && verification.brokenAtIndex === i;

            return (
              <div
                className="relative z-10 flex h-full flex-1 items-end justify-center"
                key={event.id}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'w-full max-w-2.5 rounded-t-[2px] transition-all duration-100',
                    broken
                      ? 'bg-red-700 dark:bg-red-400'
                      : i <= idx
                        ? META[event.origin].bar
                        : 'bg-neutral-500 dark:bg-neutral-500',
                    i === idx && 'ring-1 ring-foreground/70'
                  )}
                  style={{ height: `${barHeight(event, broken)}%` }}
                />
              </div>
            );
          })}

          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0.5 z-20 h-2 w-2.5 -translate-x-1/2 rounded-[3px] bg-foreground shadow-xs transition-[left] duration-75"
            style={{
              left: playheadLeft,
            }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-0.5 sm:gap-2">
          {mode === 'replay' ? (
            <div className="flex items-center gap-0.5 sm:gap-1">
              <Button
                aria-label={isPlaying ? 'Pause replay' : 'Play replay'}
                className="h-9 w-[72px] justify-center gap-1 rounded-full px-0 text-xs md:h-7 md:w-20 md:gap-1.5"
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

              <div className="flex items-center">
                <IconBtn
                  className="size-9 md:size-7"
                  disabled={idx <= 0}
                  icon={ChevronLeft}
                  label="Previous edit"
                  onClick={() => seekTo(idx - 1)}
                />
                <IconBtn
                  className="size-9 md:size-7"
                  disabled={idx >= events.length - 1}
                  icon={ChevronRight}
                  label="Next edit"
                  onClick={() => seekTo(idx + 1)}
                />
              </div>

              <button
                aria-label={`Playback speed ${speed}x`}
                className="inline-flex size-9 items-center justify-center rounded-md border border-border bg-background font-mono text-xs font-medium text-foreground tabular-nums transition-colors hover:bg-muted md:h-7 md:w-auto md:px-2"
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

              <span className="ml-1 font-mono text-xs text-muted-foreground tabular-nums max-sm:hidden">
                {idx + 1}/{events.length}
              </span>

              {showReset && (
                <button
                  aria-label="Reset draft"
                  className="ml-1 inline-flex h-9 items-center gap-1 rounded-md border border-border bg-background px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted md:h-7"
                  data-slot="writing-replay-reset"
                  onClick={() => {
                    stopStream();
                    patch(initState(baseline.events));
                  }}
                  type="button"
                >
                  <RotateCcw className="size-3" />
                  <span>Reset draft</span>
                </button>
              )}
            </div>
          ) : (
            <div className="flex h-9 w-full items-center justify-between gap-2 md:h-7">
              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                {events.length} signed commits
              </span>

              {showReset && (
                <button
                  aria-label="Reset draft"
                  className="inline-flex h-9 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted md:h-7"
                  data-slot="writing-replay-reset"
                  onClick={() => {
                    stopStream();
                    patch(initState(baseline.events));
                  }}
                  type="button"
                >
                  <RotateCcw className="size-3" />
                  <span>Reset draft</span>
                </button>
              )}
            </div>
          )}

          {mode === 'replay' && (
            <div className="flex items-center gap-1 sm:gap-1.5">
              <span className="text-xs text-muted-foreground max-sm:hidden">
                Jump:
              </span>
              {pasteJumpIndex !== -1 && (
                <button
                  aria-label={`Jump to paste burst commit ${pasteJumpIndex + 1}`}
                  className={cn(
                    'inline-flex h-9 items-center gap-1 rounded-md border px-1.5 text-xs font-medium text-foreground tabular-nums transition-colors sm:gap-1.5 sm:px-2.5 md:h-7',
                    idx === pasteJumpIndex
                      ? 'border-foreground/50 bg-muted/80 ring-1 ring-foreground/15'
                      : 'border-border bg-background hover:bg-muted'
                  )}
                  data-slot="writing-replay-jump-paste"
                  onClick={() => seekTo(pasteJumpIndex)}
                  type="button"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'size-1.5 shrink-0 rounded-full',
                      tamperedIndex === pasteJumpIndex
                        ? 'bg-red-700 dark:bg-red-400'
                        : META.pasted.bar
                    )}
                  />
                  <span>Paste #{pasteJumpIndex + 1}</span>
                </button>
              )}
              {firstAi !== -1 && (
                <button
                  aria-label={`Jump to AI block commit ${firstAi + 1}`}
                  className={cn(
                    'inline-flex h-9 items-center gap-1 rounded-md border px-1.5 text-xs font-medium text-foreground tabular-nums transition-colors sm:gap-1.5 sm:px-2.5 md:h-7',
                    idx === firstAi
                      ? 'border-foreground/50 bg-muted/80 ring-1 ring-foreground/15'
                      : 'border-border bg-background hover:bg-muted'
                  )}
                  data-slot="writing-replay-jump-ai"
                  onClick={() => seekTo(firstAi)}
                  type="button"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'size-1.5 shrink-0 rounded-full',
                      META.ai.bar
                    )}
                  />
                  <span>AI #{firstAi + 1}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </footer>
    </div>
  );
}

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
import { type Decoration, definePlugin, TextApi } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  appendReplayEvent,
  type AuthorshipOrigin,
  classifyLiveEdit,
  computeAuthorshipBreakdown,
  createSeededWritingReplaySession,
  type DocumentProvenance,
  forgeEventOriginForTamperTest,
  formatReplayClock,
  formatShortHash,
  hashDocumentValue,
  LIVE_AI_SAMPLE_CHUNKS,
  LIVE_PASTE_SAMPLE_TEXT,
  type ReplayEvent,
  verifyReplayChain,
  type WritingReplaySession,
} from '@/previews/writing-replay/writing-replay-engine';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

/** Active origin highlight filter for the writing replay editor. */
export type WritingReplayFilter = 'all' | AuthorshipOrigin;

/** Workspace mode switching between timeline playback and live signed capture. */
export type WritingReplayMode = 'compose' | 'replay';

type PlaybackSpeed = 1 | 2 | 4;

type PendingLiveOrigin = Readonly<{
  authorId: string;
  origin: AuthorshipOrigin;
  summary?: string;
}>;

const PLAYBACK_SPEEDS: readonly PlaybackSpeed[] = [1, 2, 4];

const ORIGIN_META: Readonly<
  Record<
    AuthorshipOrigin,
    Readonly<{
      badgeClassName: string;
      barClassName: string;
      dotClassName: string;
      label: string;
      shortLabel: string;
    }>
  >
> = {
  ai: {
    badgeClassName:
      'border-violet-500/35 bg-violet-500/12 text-violet-700 dark:text-violet-300',
    barClassName: 'bg-violet-500 dark:bg-violet-400',
    dotClassName: 'bg-violet-500',
    label: 'AI Generated',
    shortLabel: 'AI',
  },
  pasted: {
    badgeClassName:
      'border-amber-500/40 bg-amber-500/14 text-amber-800 dark:text-amber-300',
    barClassName: 'bg-amber-500 dark:bg-amber-400',
    dotClassName: 'bg-amber-500',
    label: 'Pasted Burst',
    shortLabel: 'Pasted',
  },
  typed: {
    badgeClassName:
      'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    barClassName: 'bg-emerald-500 dark:bg-emerald-400',
    dotClassName: 'bg-emerald-500',
    label: 'Human Typed',
    shortLabel: 'Typed',
  },
};

/**
 * Copied plugin that paints character-level authorship provenance decorations
 * (`typed`, `pasted`, `ai`) onto any live editor without mutating the document.
 */
export const WritingReplayPlugin = definePlugin('writingReplay', {
  api: ({ store }) => ({
    setFilter: (filter: WritingReplayFilter) => {
      store.set({ filter });
    },
    setFrame: (
      provenance: DocumentProvenance,
      activeEventId: string | null
    ) => {
      store.set({ activeEventId, provenance });
    },
    setHighlight: (enabled: boolean) => {
      store.set({ highlightEnabled: enabled });
    },
  }),
  decorate: {
    attributes: ({ decoration }) => {
      const origin = decoration.attributes?.['data-replay-origin'];
      const muted = decoration.attributes?.['data-replay-muted'] !== undefined;
      const active =
        decoration.attributes?.['data-replay-active'] !== undefined;

      if (muted) {
        return {
          className: 'opacity-30 transition-opacity duration-150',
        };
      }

      if (origin === 'pasted') {
        return {
          className: cn(
            'rounded-[3px] bg-amber-500/22 text-foreground transition-colors duration-150 dark:bg-amber-400/24',
            active &&
              'bg-amber-500/34 ring-1 ring-amber-500/65 dark:bg-amber-400/34'
          ),
        };
      }

      if (origin === 'ai') {
        return {
          className: cn(
            'rounded-[3px] bg-violet-500/20 text-foreground transition-colors duration-150 dark:bg-violet-400/24',
            active &&
              'bg-violet-500/34 ring-1 ring-violet-500/65 dark:bg-violet-400/34'
          ),
        };
      }

      return {
        className: cn(
          'rounded-[3px] bg-emerald-500/14 text-foreground transition-colors duration-150 dark:bg-emerald-400/18',
          active &&
            'bg-emerald-500/28 ring-1 ring-emerald-500/55 dark:bg-emerald-400/30'
        ),
      };
    },
    observe: ({ refresh, store }) =>
      store.subscribe(() => refresh({ nodeKeys: 'all' })),
    read: ({ entry: [node, path], store }) => {
      if (!TextApi.isText(node) || !store.get('highlightEnabled')) return [];

      const pathKey = path.join(',');
      const spans = store.get('provenance')[pathKey];

      if (!spans || spans.length === 0) return [];

      const textLength = node.text.length;
      const filter = store.get('filter');
      const activeEventId = store.get('activeEventId');
      const decorations: Decoration[] = [];

      for (const span of spans) {
        const start = Math.max(0, Math.min(span.start, textLength));
        const end = Math.max(start, Math.min(span.end, textLength));

        if (end <= start) continue;

        const muted = filter !== 'all' && span.origin !== filter;
        const active = activeEventId !== null && span.eventId === activeEventId;

        decorations.push({
          attributes: {
            'data-replay-active': active ? '' : undefined,
            'data-replay-author': span.authorId,
            'data-replay-muted': muted ? '' : undefined,
            'data-replay-origin': span.origin,
          },
          key: `${pathKey}:${start}-${end}:${span.origin}`,
          range: {
            anchor: { offset: start, path },
            focus: { offset: end, path },
          },
        });
      }

      return decorations;
    },
    static: false,
  },
  initialState: (): {
    activeEventId: string | null;
    filter: WritingReplayFilter;
    highlightEnabled: boolean;
    provenance: DocumentProvenance;
  } => ({
    activeEventId: null,
    filter: 'all',
    highlightEnabled: true,
    provenance: {},
  }),
});

/** Kit installing basic blocks, marks, and live writing replay provenance paint. */
export const WritingReplayKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  WritingReplayPlugin,
] as const;

const computeBarHeightPercent = (event: ReplayEvent): number => {
  const magnitude = Math.abs(event.charDelta);

  if (event.flag === 'paste-burst') return 94;
  if (event.origin === 'ai') {
    return Math.min(
      86,
      Math.max(52, Math.round(34 + Math.log2(magnitude + 2) * 8))
    );
  }
  if (event.charDelta < 0) return 26;

  return Math.min(
    54,
    Math.max(20, Math.round(14 + Math.log2(magnitude + 2) * 7))
  );
};

const nextFrameDelayMs = (event: ReplayEvent, speed: PlaybackSpeed): number => {
  const baseMs =
    event.flag === 'paste-burst'
      ? 920
      : event.origin === 'ai'
        ? 460
        : event.charDelta < 0
          ? 420
          : 340;

  return Math.max(95, Math.round(baseMs / speed));
};

function OriginIcon({
  className,
  origin,
}: {
  readonly className?: string;
  readonly origin: AuthorshipOrigin;
}) {
  if (origin === 'pasted') {
    return <Copy className={className} />;
  }
  if (origin === 'ai') {
    return <PlateAiIcon className={className} />;
  }

  return <KeyboardIcon className={className} />;
}

/**
 * Interactive writing replay studio: scrubs signed document history separating
 * typed human edits from pasted bursts and AI-generated blocks, supports live
 * editing with automatic provenance capture, and verifies the HMAC-SHA256 chain.
 */
export function WritingReplayPlayer({
  className,
  initialSession,
}: {
  readonly className?: string;
  readonly initialSession?: WritingReplaySession;
}) {
  const baselineSession = React.useMemo(
    () => initialSession ?? createSeededWritingReplaySession(),
    [initialSession]
  );

  const [events, setEvents] = React.useState<readonly ReplayEvent[]>(
    () => baselineSession.events
  );
  const [currentIndex, setCurrentIndex] = React.useState(() =>
    Math.max(0, baselineSession.events.length - 1)
  );
  const [mode, setMode] = React.useState<WritingReplayMode>('replay');
  const [isPlaying, setIsPlaying] = React.useState(false);
  const [speed, setSpeed] = React.useState<PlaybackSpeed>(2);
  const [filter, setFilter] = React.useState<WritingReplayFilter>('all');
  const [highlightEnabled, setHighlightEnabled] = React.useState(true);
  const [receiptOpen, setReceiptOpen] = React.useState(false);
  const [tamperedBackup, setTamperedBackup] = React.useState<
    readonly ReplayEvent[] | null
  >(null);
  const [isStreamingAi, setIsStreamingAi] = React.useState(false);

  const isApplyingReplayRef = React.useRef(false);
  const pendingOriginRef = React.useRef<PendingLiveOrigin | null>(null);
  const eventsRef = React.useRef(events);
  const modeRef = React.useRef(mode);
  const streamTimersRef = React.useRef<number[]>([]);
  const scrubberRef = React.useRef<HTMLDivElement | null>(null);
  const draggingRef = React.useRef(false);

  React.useEffect(() => {
    eventsRef.current = events;
    modeRef.current = mode;
  }, [events, mode]);

  const clampedIndex = Math.min(
    Math.max(0, currentIndex),
    Math.max(0, events.length - 1)
  );
  const activeEvent = events[clampedIndex] ?? events[0];

  const editor = useCreateEditor(
    {
      initialValue: structuredClone(
        baselineSession.events.at(-1)?.value ?? [
          { children: [{ text: '' }], type: 'paragraph' },
        ]
      ),
      plugins: WritingReplayKit,
    },
    [baselineSession]
  );

  const verification = React.useMemo(
    () => verifyReplayChain(events, baselineSession.signingKey),
    [baselineSession.signingKey, events]
  );

  const breakdown = React.useMemo(
    () =>
      activeEvent
        ? computeAuthorshipBreakdown(activeEvent.provenance)
        : computeAuthorshipBreakdown({}),
    [activeEvent]
  );

  const firstPasteIndex = React.useMemo(
    () => events.findIndex((event) => event.flag === 'paste-burst'),
    [events]
  );

  const firstAiIndex = React.useMemo(
    () => events.findIndex((event) => event.origin === 'ai'),
    [events]
  );

  const clearStreamTimers = React.useCallback(() => {
    for (const timer of streamTimersRef.current) {
      window.clearTimeout(timer);
    }
    streamTimersRef.current = [];
    setIsStreamingAi(false);
  }, []);

  React.useEffect(() => clearStreamTimers, [clearStreamTimers]);

  // Synchronize the live editor content and provenance decorations when scrubbing or filtering.
  React.useEffect(() => {
    if (!activeEvent) return;

    const replayPlugin = editor.plugin(WritingReplayPlugin);

    replayPlugin.api.setFilter(filter);
    replayPlugin.api.setHighlight(highlightEnabled);
    replayPlugin.api.setFrame(activeEvent.provenance, activeEvent.id);

    if (mode !== 'replay') return;

    const currentDocHash = hashDocumentValue(editor.read.children());

    if (currentDocHash !== activeEvent.documentHash) {
      isApplyingReplayRef.current = true;
      try {
        editor.update({ history: 'skip' }).value.replace({
          children: structuredClone(activeEvent.value),
        });
      } finally {
        isApplyingReplayRef.current = false;
      }
    }
  }, [activeEvent, editor, filter, highlightEnabled, mode]);

  // Record real editor commits while in live Compose mode into the signed chain.
  React.useEffect(() => {
    const unsubscribe = editor.subscribeCommit(() => {
      if (isApplyingReplayRef.current || modeRef.current !== 'compose') return;

      const currentEvents = eventsRef.current;
      const prev = currentEvents.at(-1);
      const nextValue = structuredClone(editor.read.children());
      const nextHash = hashDocumentValue(nextValue);

      if (prev && prev.documentHash === nextHash) return;

      const prevChars = prev
        ? computeAuthorshipBreakdown(prev.provenance).totalChars
        : 0;
      const pending = pendingOriginRef.current;

      pendingOriginRef.current = null;

      let nextChars = 0;

      for (const node of nextValue) {
        if ('children' in node && Array.isArray(node.children)) {
          for (const child of node.children) {
            if ('text' in child && typeof child.text === 'string') {
              nextChars += child.text.length;
            }
          }
        }
      }

      const charDelta = nextChars - prevChars;
      const classification = classifyLiveEdit({
        charDelta,
        explicitOrigin: pending?.origin ?? null,
        isPaste: pending?.origin === 'pasted',
      });
      const authorId =
        pending?.authorId ??
        (classification.origin === 'pasted'
          ? 'clipboard'
          : classification.origin === 'ai'
            ? 'ai'
            : 'maya');
      const nextTimestamp = (prev?.timestampMs ?? 0) + 1800;
      const updated = appendReplayEvent(currentEvents, {
        authorId,
        flag: classification.flag,
        origin: classification.origin,
        signingKey: baselineSession.signingKey,
        summary: pending?.summary,
        timestampMs: nextTimestamp,
        value: nextValue,
      });
      const latest = updated.at(-1);

      eventsRef.current = updated;
      setTamperedBackup(null);
      setEvents(updated);
      setCurrentIndex(updated.length - 1);

      if (latest) {
        editor
          .plugin(WritingReplayPlugin)
          .api.setFrame(latest.provenance, latest.id);
      }
    });

    return unsubscribe;
  }, [baselineSession.signingKey, editor]);

  // Drive smooth timed playback across frames in Replay mode.
  React.useEffect(() => {
    if (
      !isPlaying ||
      mode !== 'replay' ||
      !activeEvent ||
      clampedIndex >= events.length - 1
    ) {
      return undefined;
    }

    const delay = nextFrameDelayMs(activeEvent, speed);
    const timer = window.setTimeout(() => {
      setCurrentIndex((prev) => {
        const next = Math.min(events.length - 1, prev + 1);

        if (next >= events.length - 1) {
          setIsPlaying(false);
        }

        return next;
      });
    }, delay);

    return () => {
      window.clearTimeout(timer);
    };
  }, [activeEvent, clampedIndex, events.length, isPlaying, mode, speed]);

  const seekTo = React.useCallback((index: number) => {
    const clamped = Math.min(
      Math.max(0, index),
      Math.max(0, eventsRef.current.length - 1)
    );

    setIsPlaying(false);
    setMode('replay');
    setCurrentIndex(clamped);
  }, []);

  const togglePlayback = React.useCallback(() => {
    clearStreamTimers();
    setMode('replay');

    if (isPlaying) {
      setIsPlaying(false);
      return;
    }

    if (clampedIndex >= events.length - 1) {
      setCurrentIndex(0);
    }
    setIsPlaying(true);
  }, [clampedIndex, clearStreamTimers, events.length, isPlaying]);

  const switchMode = React.useCallback(
    (nextMode: WritingReplayMode) => {
      clearStreamTimers();
      setIsPlaying(false);
      setMode(nextMode);

      if (nextMode === 'compose') {
        const tipIndex = Math.max(0, eventsRef.current.length - 1);
        const tip = eventsRef.current[tipIndex];

        setCurrentIndex(tipIndex);

        if (tip) {
          const currentHash = hashDocumentValue(editor.read.children());

          if (currentHash !== tip.documentHash) {
            isApplyingReplayRef.current = true;
            try {
              editor.update({ history: 'skip' }).value.replace({
                children: structuredClone(tip.value),
              });
            } finally {
              isApplyingReplayRef.current = false;
            }
          }
          editor
            .plugin(WritingReplayPlugin)
            .api.setFrame(tip.provenance, tip.id);
        }
      }
    },
    [clearStreamTimers, editor]
  );

  const handleReset = React.useCallback(() => {
    clearStreamTimers();
    setIsPlaying(false);
    setTamperedBackup(null);
    setFilter('all');
    setHighlightEnabled(true);
    setMode('replay');
    eventsRef.current = baselineSession.events;
    setEvents(baselineSession.events);
    setCurrentIndex(Math.max(0, baselineSession.events.length - 1));
  }, [baselineSession.events, clearStreamTimers]);

  const handleToggleTamper = React.useCallback(() => {
    if (tamperedBackup) {
      eventsRef.current = tamperedBackup;
      setEvents(tamperedBackup);
      setTamperedBackup(null);
      return;
    }

    const targetIndex =
      firstPasteIndex >= 0
        ? firstPasteIndex
        : firstAiIndex >= 0
          ? firstAiIndex
          : Math.max(0, events.length - 1);
    const forged = forgeEventOriginForTamperTest(events, targetIndex);

    setTamperedBackup(events);
    eventsRef.current = forged;
    setEvents(forged);
    setIsPlaying(false);
    setMode('replay');
    setCurrentIndex(targetIndex);
  }, [events, firstAiIndex, firstPasteIndex, tamperedBackup]);

  const handleInsertSamplePaste = React.useCallback(() => {
    switchMode('compose');
    pendingOriginRef.current = {
      authorId: 'clipboard',
      origin: 'pasted',
      summary: `Pasted quote (+${LIVE_PASTE_SAMPLE_TEXT.length} chars)`,
    };

    const nextChildren = [
      ...structuredClone(editor.read.children()),
      {
        children: [{ text: LIVE_PASTE_SAMPLE_TEXT }],
        id: `replay-live-paste-${Date.now()}`,
        type: 'paragraph',
      },
    ];

    editor.update.value.replace({ children: nextChildren });
  }, [editor, switchMode]);

  const handleStreamSampleAi = React.useCallback(() => {
    switchMode('compose');
    clearStreamTimers();
    setIsStreamingAi(true);

    const blockId = `replay-live-ai-${Date.now()}`;
    let accumulated = '';

    LIVE_AI_SAMPLE_CHUNKS.forEach((chunk, idx) => {
      const timer = window.setTimeout(() => {
        accumulated += chunk;
        pendingOriginRef.current = {
          authorId: 'ai',
          origin: 'ai',
          summary:
            idx === LIVE_AI_SAMPLE_CHUNKS.length - 1
              ? `AI Assistant finished block (+${accumulated.length} chars)`
              : 'AI Assistant streaming draft',
        };

        const existing = structuredClone(editor.read.children());
        const nextBlock = {
          children: [{ text: accumulated }],
          id: blockId,
          type: 'paragraph',
        };
        const existingIdx = existing.findIndex(
          (node) => 'id' in node && node.id === blockId
        );
        const nextChildren =
          existingIdx === -1
            ? [...existing, nextBlock]
            : existing.map((node, index) =>
                index === existingIdx ? nextBlock : node
              );

        editor.update.value.replace({ children: nextChildren });

        if (idx === LIVE_AI_SAMPLE_CHUNKS.length - 1) {
          setIsStreamingAi(false);
        }
      }, idx * 240);

      streamTimersRef.current.push(timer);
    });
  }, [clearStreamTimers, editor, switchMode]);

  const indexFromPointer = React.useCallback((clientX: number): number => {
    const track = scrubberRef.current;
    const count = eventsRef.current.length;

    if (!track || count <= 1) return 0;

    const rect = track.getBoundingClientRect();
    const ratio = Math.min(
      1,
      Math.max(0, (clientX - rect.left) / Math.max(1, rect.width))
    );

    return Math.round(ratio * (count - 1));
  }, []);

  const handleScrubberPointerDown = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    draggingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    seekTo(indexFromPointer(event.clientX));
  };

  const handleScrubberPointerMove = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    if (!draggingRef.current) return;
    seekTo(indexFromPointer(event.clientX));
  };

  const handleScrubberPointerUp = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleScrubberKeyDown = (
    event: React.KeyboardEvent<HTMLDivElement>
  ) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      seekTo(clampedIndex - 1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      seekTo(clampedIndex + 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      seekTo(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      seekTo(events.length - 1);
    } else if (event.key === ' ') {
      event.preventDefault();
      togglePlayback();
    }
  };

  const toggleFilter = (origin: AuthorshipOrigin) => {
    setHighlightEnabled(true);
    setFilter((current) => (current === origin ? 'all' : origin));
  };

  const cycleSpeed = () => {
    setSpeed((current) => {
      const idx = PLAYBACK_SPEEDS.indexOf(current);

      return PLAYBACK_SPEEDS[(idx + 1) % PLAYBACK_SPEEDS.length];
    });
  };

  const activeAuthor = activeEvent
    ? baselineSession.authors[activeEvent.authorId]
    : undefined;
  const activeMeta = activeEvent ? ORIGIN_META[activeEvent.origin] : null;
  const playheadPercent =
    events.length > 1 ? (clampedIndex / (events.length - 1)) * 100 : 100;
  const isModified =
    tamperedBackup !== null || events.length !== baselineSession.events.length;

  return (
    <div
      className={cn(
        'flex h-full min-h-0 w-full flex-col bg-background text-foreground',
        className
      )}
      data-slot="writing-replay"
    >
      {/* Top workspace header */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 py-1.5 backdrop-blur-xs">
        <div
          aria-label="Replay workspace mode"
          className="inline-flex items-center rounded-lg border bg-muted/50 p-0.5"
          role="tablist"
        >
          <button
            aria-selected={mode === 'replay'}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              mode === 'replay'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
            data-slot="writing-replay-mode-replay"
            onClick={() => switchMode('replay')}
            role="tab"
            type="button"
          >
            <Play className="size-3" />
            Replay
          </button>
          <button
            aria-selected={mode === 'compose'}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              mode === 'compose'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
            data-slot="writing-replay-mode-compose"
            onClick={() => switchMode('compose')}
            role="tab"
            type="button"
          >
            <PenLine className="size-3" />
            Write live
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            aria-expanded={receiptOpen}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
              verification.status === 'verified'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/16 dark:text-emerald-300'
                : 'border-destructive/50 bg-destructive/12 text-destructive hover:bg-destructive/18'
            )}
            data-slot="writing-replay-receipt-trigger"
            data-state={verification.status}
            onClick={() => setReceiptOpen((open) => !open)}
            type="button"
          >
            {verification.status === 'verified' ? (
              <LockIcon className="size-3.5 shrink-0" />
            ) : (
              <TriangleAlert className="size-3.5 shrink-0" />
            )}
            <span>
              {verification.status === 'verified'
                ? `Signed · ${verification.checkedCount}/${events.length}`
                : `Tampered · #${verification.brokenAtIndex + 1}`}
            </span>
          </button>

          {isModified && (
            <Button
              aria-label="Reset demo timeline"
              className="size-7"
              onClick={handleReset}
              size="icon"
              variant="ghost"
            >
              <RotateCcw className="size-3.5" />
            </Button>
          )}
        </div>
      </header>

      {/* Signed authorship receipt inspector */}
      {receiptOpen && (
        <section
          aria-label="Signed authorship receipt"
          className="shrink-0 border-b bg-muted/35 px-3 py-2.5 text-xs"
          data-slot="writing-replay-receipt-panel"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold">
                {verification.status === 'verified' ? (
                  <LockIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <TriangleAlert className="size-3.5 text-destructive" />
                )}
                <span>
                  {verification.status === 'verified'
                    ? 'Authorship chain verified (HMAC-SHA256)'
                    : `Tamper detected at frame #${verification.brokenAtIndex + 1} (${verification.reason})`}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-muted-foreground">
                <span>key: {baselineSession.signingKeyId}</span>
                <span>
                  root:{' '}
                  {verification.status === 'verified'
                    ? formatShortHash(verification.rootHash)
                    : formatShortHash(verification.foundHash)}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <Button
                data-slot="writing-replay-tamper-toggle"
                onClick={handleToggleTamper}
                size="sm"
                variant={tamperedBackup ? 'default' : 'outline'}
              >
                {tamperedBackup ? 'Restore signed chain' : 'Simulate tamper'}
              </Button>
              <Button
                aria-label="Close receipt"
                className="size-7"
                onClick={() => setReceiptOpen(false)}
                size="icon"
                variant="ghost"
              >
                <X className="size-3.5" />
              </Button>
            </div>
          </div>
        </section>
      )}

      {/* Authorship breakdown strip + interactive origin filters */}
      <section
        aria-label="Authorship breakdown"
        className="shrink-0 space-y-1.5 border-b bg-card/60 px-3 py-1.5"
        data-slot="writing-replay-breakdown"
      >
        <div
          aria-hidden="true"
          className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          <div
            className="bg-emerald-500 transition-[width] duration-200 dark:bg-emerald-400"
            style={{ width: `${breakdown.typedPercent}%` }}
          />
          <div
            className="bg-amber-500 transition-[width] duration-200 dark:bg-amber-400"
            style={{ width: `${breakdown.pastedPercent}%` }}
          />
          <div
            className="bg-violet-500 transition-[width] duration-200 dark:bg-violet-400"
            style={{ width: `${breakdown.aiPercent}%` }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['typed', breakdown.typedPercent],
                ['pasted', breakdown.pastedPercent],
                ['ai', breakdown.aiPercent],
              ] as const
            ).map(([origin, percent]) => {
              const meta = ORIGIN_META[origin];
              const selected = filter === origin;

              return (
                <button
                  aria-pressed={selected}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium tabular-nums transition-colors',
                    selected
                      ? meta.badgeClassName
                      : 'border-border/70 bg-background text-muted-foreground hover:text-foreground'
                  )}
                  data-origin={origin}
                  data-slot="writing-replay-filter-chip"
                  key={origin}
                  onClick={() => toggleFilter(origin)}
                  type="button"
                >
                  <span
                    aria-hidden="true"
                    className={cn('size-2 rounded-full', meta.dotClassName)}
                  />
                  <span>{meta.shortLabel}</span>
                  <span className="font-semibold text-foreground">
                    {percent}%
                  </span>
                </button>
              );
            })}
          </div>

          <button
            aria-label={
              highlightEnabled
                ? 'Hide authorship highlights'
                : 'Show authorship highlights'
            }
            aria-pressed={highlightEnabled}
            className={cn(
              'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium transition-colors',
              highlightEnabled
                ? 'border-border bg-background text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
            data-slot="writing-replay-highlight-toggle"
            onClick={() => setHighlightEnabled((prev) => !prev)}
            type="button"
          >
            {highlightEnabled ? (
              <EyeIcon className="size-3" />
            ) : (
              <EyeOffIcon className="size-3" />
            )}
            <span className="hidden sm:inline">Highlights</span>
          </button>
        </div>
      </section>

      {/* Live document canvas */}
      <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/20 px-3 py-2.5">
        <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col overflow-hidden rounded-xl border bg-background shadow-xs">
          {/* Active frame telemetry / live compose actions bar */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs">
            {mode === 'replay' && activeEvent && activeMeta ? (
              <>
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold',
                      activeMeta.badgeClassName
                    )}
                    data-slot="writing-replay-active-origin"
                  >
                    <OriginIcon
                      className="size-3"
                      origin={activeEvent.origin}
                    />
                    {activeMeta.label}
                  </span>
                  <span className="truncate font-medium text-foreground">
                    {activeEvent.summary}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-muted-foreground tabular-nums">
                  <span>{activeAuthor?.name ?? activeEvent.authorId}</span>
                  <span>{formatReplayClock(activeEvent.timestampMs)}</span>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-1.5 text-muted-foreground">
                  <PenLine className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>
                    Type or paste below. Every commit signs into the timeline.
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    className="h-6 px-2 text-[11px]"
                    data-slot="writing-replay-insert-paste"
                    onClick={handleInsertSamplePaste}
                    size="sm"
                    variant="outline"
                  >
                    <Copy className="size-3 text-amber-600 dark:text-amber-400" />
                    Paste quote
                  </Button>
                  <Button
                    className="h-6 px-2 text-[11px]"
                    data-slot="writing-replay-stream-ai"
                    disabled={isStreamingAi}
                    onClick={handleStreamSampleAi}
                    size="sm"
                    variant="outline"
                  >
                    <PlateAiIcon className="size-3 text-violet-600 dark:text-violet-400" />
                    {isStreamingAi ? 'Streaming…' : 'Stream AI'}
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
                    if (modeRef.current === 'compose') {
                      pendingOriginRef.current = {
                        authorId: 'clipboard',
                        origin: 'pasted',
                      };
                    }
                  }}
                  variant="none"
                />
              </EditorContainer>
            </EditorFrame>
          </EditorRoot>
        </div>
      </main>

      {/* Tactile timeline heat-strip scrubber & playback controls */}
      <footer
        className="shrink-0 space-y-1.5 border-t bg-background px-3 py-2"
        data-slot="writing-replay-timeline"
      >
        <div
          aria-label="Writing timeline scrubber"
          aria-valuemax={events.length}
          aria-valuemin={1}
          aria-valuenow={clampedIndex + 1}
          aria-valuetext={
            activeEvent
              ? `Frame ${clampedIndex + 1} of ${events.length}: ${activeEvent.summary}`
              : undefined
          }
          className="relative flex h-9 w-full cursor-ew-resize touch-none items-end gap-[3px] rounded-lg border bg-muted/35 px-2.5 pt-1.5 pb-1 select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          data-slot="writing-replay-scrubber"
          onKeyDown={handleScrubberKeyDown}
          onPointerDown={handleScrubberPointerDown}
          onPointerMove={handleScrubberPointerMove}
          onPointerUp={handleScrubberPointerUp}
          ref={scrubberRef}
          role="slider"
          tabIndex={0}
        >
          {events.map((event, idx) => {
            const meta = ORIGIN_META[event.origin];
            const heightPct = computeBarHeightPercent(event);
            const past = idx <= clampedIndex;
            const current = idx === clampedIndex;
            const brokenHere =
              verification.status === 'tampered' &&
              verification.brokenAtIndex === idx;

            return (
              <div
                className="relative flex h-full flex-1 items-end justify-center"
                key={event.id}
              >
                {(event.flag === 'paste-burst' || brokenHere) && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      'absolute -top-0.5 size-1.5 rounded-full',
                      brokenHere ? 'bg-destructive' : 'bg-amber-500'
                    )}
                  />
                )}
                <span
                  aria-hidden="true"
                  className={cn(
                    'w-full max-w-2.5 rounded-t-[2px] transition-all duration-100',
                    brokenHere ? 'bg-destructive' : meta.barClassName,
                    current
                      ? 'opacity-100 ring-1 ring-foreground/60'
                      : past
                        ? 'opacity-85'
                        : 'opacity-28'
                  )}
                  style={{ height: `${heightPct}%` }}
                />
              </div>
            );
          })}

          {/* Playhead needle */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-1 bottom-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground transition-[left] duration-75"
            style={{
              left: `calc(10px + (100% - 20px) * ${playheadPercent / 100})`,
            }}
          >
            <span className="absolute -top-1 left-1/2 size-2.5 -translate-x-1/2 rounded-full border-2 border-background bg-foreground shadow-xs" />
          </div>
        </div>

        {/* Transport controls + anomaly quick-jumps */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <Button
              aria-label={isPlaying ? 'Pause replay' : 'Play replay'}
              className="h-7 gap-1.5 rounded-full px-3 text-xs"
              data-slot="writing-replay-play-toggle"
              onClick={togglePlayback}
              size="sm"
            >
              {isPlaying ? (
                <>
                  <Pause className="size-3" />
                  Pause
                </>
              ) : (
                <>
                  <Play className="size-3" />
                  {clampedIndex >= events.length - 1 ? 'Replay' : 'Play'}
                </>
              )}
            </Button>

            <Button
              aria-label="Previous edit"
              className="size-7"
              disabled={clampedIndex <= 0}
              onClick={() => seekTo(clampedIndex - 1)}
              size="icon"
              variant="ghost"
            >
              <ChevronLeft className="size-3.5" />
            </Button>

            <Button
              aria-label="Next edit"
              className="size-7"
              disabled={clampedIndex >= events.length - 1}
              onClick={() => seekTo(clampedIndex + 1)}
              size="icon"
              variant="ghost"
            >
              <ChevronRight className="size-3.5" />
            </Button>

            <button
              aria-label={`Playback speed ${speed}x`}
              className="inline-flex h-7 items-center rounded-md border px-2 font-mono text-xs font-medium text-muted-foreground tabular-nums hover:text-foreground"
              data-slot="writing-replay-speed"
              onClick={cycleSpeed}
              type="button"
            >
              {speed}x
            </button>

            <span className="ml-1 font-mono text-xs text-muted-foreground tabular-nums">
              {clampedIndex + 1}/{events.length}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {firstPasteIndex >= 0 && (
              <button
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors',
                  clampedIndex === firstPasteIndex
                    ? ORIGIN_META.pasted.badgeClassName
                    : 'border-amber-500/35 bg-amber-500/8 text-amber-800 hover:bg-amber-500/16 dark:text-amber-300'
                )}
                data-slot="writing-replay-jump-paste"
                onClick={() => seekTo(firstPasteIndex)}
                type="button"
              >
                <TriangleAlert className="size-3" />
                <span>Paste burst</span>
              </button>
            )}

            {firstAiIndex >= 0 && (
              <button
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors',
                  clampedIndex >= firstAiIndex && activeEvent?.origin === 'ai'
                    ? ORIGIN_META.ai.badgeClassName
                    : 'border-violet-500/35 bg-violet-500/8 text-violet-700 hover:bg-violet-500/16 dark:text-violet-300'
                )}
                data-slot="writing-replay-jump-ai"
                onClick={() => seekTo(firstAiIndex)}
                type="button"
              >
                <PlateAiIcon className="size-3" />
                <span>AI block</span>
              </button>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}

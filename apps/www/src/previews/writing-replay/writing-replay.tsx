'use client';

import { cn } from 'cn';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';

import {
  appendReplayEvent,
  type AuthorshipOrigin,
  classifyLiveEdit,
  computeAuthorshipBreakdown,
  createSeededWritingReplaySession,
  forgeEventOriginForTamperTest,
  hashDocumentValue,
  LIVE_AI_SAMPLE_CHUNKS,
  LIVE_PASTE_SAMPLE_TEXT,
  type ReplayEvent,
  verifyReplayChain,
  type WritingReplaySession,
} from './writing-replay-engine';
import {
  WritingReplayBreakdownBar,
  WritingReplayCanvasBar,
  WritingReplayHeader,
  WritingReplayReceiptPanel,
} from './writing-replay-panels';
import {
  type WritingReplayFilter,
  WritingReplayKit,
  type WritingReplayMode,
  WritingReplayPlugin,
} from './writing-replay-plugin';
import {
  nextFrameDelayMs,
  PLAYBACK_SPEEDS,
  type PlaybackSpeed,
  WritingReplayTimeline,
} from './writing-replay-timeline';

export {
  type WritingReplayFilter,
  WritingReplayKit,
  type WritingReplayMode,
  WritingReplayPlugin,
} from './writing-replay-plugin';

type PendingLiveOrigin = Readonly<{
  authorId: string;
  origin: AuthorshipOrigin;
  summary?: string;
}>;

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
      <WritingReplayHeader
        eventCount={events.length}
        isModified={isModified}
        mode={mode}
        onReset={handleReset}
        onSwitchMode={switchMode}
        onToggleReceipt={() => setReceiptOpen((open) => !open)}
        receiptOpen={receiptOpen}
        verification={verification}
      />

      {receiptOpen && (
        <WritingReplayReceiptPanel
          isTampered={tamperedBackup !== null}
          onClose={() => setReceiptOpen(false)}
          onToggleTamper={handleToggleTamper}
          signingKeyId={baselineSession.signingKeyId}
          verification={verification}
        />
      )}

      <WritingReplayBreakdownBar
        breakdown={breakdown}
        filter={filter}
        highlightEnabled={highlightEnabled}
        onToggleFilter={toggleFilter}
        onToggleHighlight={() => setHighlightEnabled((prev) => !prev)}
      />

      <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/20 px-3 py-2.5">
        <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col overflow-hidden rounded-xl border bg-background shadow-xs">
          <WritingReplayCanvasBar
            activeAuthor={activeAuthor}
            activeEvent={activeEvent}
            isStreamingAi={isStreamingAi}
            mode={mode}
            onInsertSamplePaste={handleInsertSamplePaste}
            onStreamSampleAi={handleStreamSampleAi}
          />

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

      <WritingReplayTimeline
        activeEvent={activeEvent}
        clampedIndex={clampedIndex}
        events={events}
        firstAiIndex={firstAiIndex}
        firstPasteIndex={firstPasteIndex}
        isPlaying={isPlaying}
        onCycleSpeed={cycleSpeed}
        onSeekTo={seekTo}
        onTogglePlayback={togglePlayback}
        speed={speed}
        verification={verification}
      />
    </div>
  );
}

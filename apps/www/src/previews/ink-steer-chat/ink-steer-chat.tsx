'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  Loader2Icon,
  RotateCcwIcon,
  Undo2Icon,
} from 'lucide-react';
import { BaseInkPlugin } from 'platejs/ink';
import { InkPlugin } from 'platejs/ink/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import {
  Marker,
  MarkerContent,
  MarkerIcon,
} from '@/registry/components/editor/marker';
import { Message, MessageContent } from '@/registry/components/editor/message';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { PromptEditor } from '@/registry/components/editor/prompt-editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  DEFAULT_BYOK,
  InkSteerByokContext,
  InkSteerByokPopover,
} from './ink-steer-chat-byok';
import { InkSteerCardElement, InkSteerChatKit } from './ink-steer-chat-card';
import {
  applyScopedInkSteer,
  buildInkPreviewSvg,
  classifyInkSteerMarks,
  countPendingSteer,
  createInitialInkSteerPlanValue,
  type InkSteerTarget,
  type InkSteerTurn,
  requestByokInkSteer,
  SECTION_LABELS,
} from './ink-steer-chat-engine';
import {
  nextFrame,
  playMarkPlan,
  seedSteerMarkup,
  shownMarksKey,
  STEER_ERASER,
  STEER_PEN,
  wait,
} from './ink-steer-chat-playback';
import {
  type AnchoredComposer,
  AnchoredPromptPopover,
  type CanvasMode,
  CanvasModePill,
  type CommentHit,
  hitTestCommentBlock,
  measureMarkAnchor,
  MODE_HINT,
  snapCommentWord,
} from './ink-steer-chat-popover';
import { ReviewDock, SteerTurn, TargetChip } from './ink-steer-chat-transcript';

export { InkSteerByokPopover, InkSteerCardElement, InkSteerChatKit };

// Strokes of the same pen used to annotate the response; diffs read as an
// editor's redline rather than per-author suggestion tints.
const REDLINE = cn(
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:me-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-[3px] [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-rose-500/10! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:px-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-700! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-rose-500/80 dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-300!',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-[3px] [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-emerald-500/12! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:px-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-800! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:no-underline! dark:[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-300!'
);

const targetsKey = (targets: readonly InkSteerTarget[]) =>
  targets
    .map((target) => `${target.label}:${target.markIds.join(',')}`)
    .join('|');

type UndoableTurn = Readonly<{
  canChainPrevious: boolean;
  id: string;
  marksKey: string;
  value: unknown;
}>;

function InkSteerChat({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const { byok } = React.useContext(InkSteerByokContext);
  const { canUndo } = useEditorHistory({ editor });
  const tool = useViewStore(InkPlugin, (state) => state.tool);
  const canvasWrapRef = React.useRef<HTMLDivElement>(null);
  const surfaceRef = React.useRef<HTMLDivElement>(null);
  const streamRef = React.useRef<HTMLDivElement>(null);
  const seenMarkIdsRef = React.useRef<Set<string> | null>(null);
  const [mode, setMode] = React.useState<CanvasMode>('draw');
  const [turns, setTurns] = React.useState<InkSteerTurn[]>([]);
  const [undoableTurns, setUndoableTurns] = React.useState<UndoableTurn[]>([]);
  const [note, setNote] = React.useState('');
  const [popoverNote, setPopoverNote] = React.useState('');
  const [composer, setComposer] = React.useState<AnchoredComposer | null>(null);
  const [commentHover, setCommentHover] = React.useState<Omit<
    CommentHit,
    'quote'
  > | null>(null);
  const [containerSize, setContainerSize] = React.useState({
    height: 0,
    width: 640,
  });
  const [busy, setBusy] = React.useState(false);
  const [playing, setPlaying] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const targets = useEditorSelector(
    (current) => classifyInkSteerMarks(current),
    { equalityFn: (a, b) => targetsKey(a) === targetsKey(b) }
  );
  const shownKey = useEditorSelector(shownMarksKey);
  const shownCount = React.useMemo(
    () => (shownKey ? shownKey.split(',').length : 0),
    [shownKey]
  );
  const docValue = useEditorSelector((current) => current.read.value());
  const pendingCount = useEditorSelector((current) =>
    countPendingSteer(current)
  );
  const [seededKey, setSeededKey] = React.useState<string | null>(null);
  const activeMode: CanvasMode =
    mode === 'draw' && tool === null && seededKey !== null ? 'select' : mode;
  const activeComposer =
    composer?.kind === 'ink' && shownCount === 0 ? null : composer;
  const topUndoable = undoableTurns.at(-1);
  const latestUndoableTurnId =
    topUndoable &&
    topUndoable.value === docValue &&
    topUndoable.marksKey === shownKey
      ? topUndoable.id
      : null;
  const canSteer = !busy && (targets.length > 0 || note.trim() !== '');
  const lastOutcome = turns.at(-1)?.outcome;
  const showHint =
    turns.length === 0 && (seededKey === null || seededKey === shownKey);

  const syncContainerSize = React.useCallback(() => {
    const wrap = canvasWrapRef.current;

    if (!wrap) return;

    const rect = wrap.getBoundingClientRect();

    setContainerSize((current) =>
      Math.round(current.width) === Math.round(rect.width) &&
      Math.round(current.height) === Math.round(rect.height)
        ? current
        : { height: rect.height, width: rect.width }
    );
  }, []);

  React.useEffect(() => {
    const wrap = canvasWrapRef.current;

    if (!wrap) return undefined;
    syncContainerSize();

    const observer = new ResizeObserver(syncContainerSize);

    observer.observe(wrap);

    return () => observer.disconnect();
  }, [syncContainerSize]);

  React.useEffect(() => {
    const ink = editor.plugin(InkPlugin).api;

    ink.setTool(STEER_PEN);
    ink.setFingerDraws(true);
    ink.setDigitizedMode('hide');
  }, [editor]);

  React.useEffect(() => {
    let attempts = 0;
    let rafId = 0;

    const trySeed = () => {
      if (seedSteerMarkup(editor) || attempts >= 30) {
        const key = shownMarksKey(editor);

        seenMarkIdsRef.current = new Set(key ? key.split(',') : []);
        setSeededKey(key);

        return;
      }
      attempts += 1;
      rafId = requestAnimationFrame(trySeed);
    };

    rafId = requestAnimationFrame(trySeed);

    return () => cancelAnimationFrame(rafId);
  }, [editor]);

  React.useEffect(() => {
    if (turns.length === 0) return;
    streamRef.current?.lastElementChild?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    });
  }, [turns.length]);

  const setCanvasMode = (nextMode: CanvasMode) => {
    setMode(nextMode);
    setCommentHover(null);

    const ink = editor.plugin(InkPlugin).api;

    if (nextMode === 'draw') {
      setComposer((current) => (current?.kind === 'comment' ? null : current));
      ink.setTool(STEER_PEN);
    } else {
      setComposer((current) =>
        nextMode === 'select' || current?.kind === 'ink' ? null : current
      );
      ink.setTool(null);
    }
  };

  const clearMarks = (markIds: readonly string[]) => {
    if (markIds.length === 0) return;
    editor.update((tx) => {
      tx.plugin(BaseInkPlugin).remove(markIds);
    });
  };

  const openPopoverForNewStroke = () => {
    if (playing || activeMode !== 'draw' || tool?.type === 'erase') return;

    const currentIds = editor
      .plugin(BaseInkPlugin)
      .read.shownMarks()
      .map((mark) => mark.id);
    const seen = seenMarkIdsRef.current ?? new Set<string>();
    const added = currentIds.filter((id) => !seen.has(id));

    seenMarkIdsRef.current = new Set(currentIds);

    const latestId = added.at(-1);

    if (!latestId) return;

    const anchor = measureMarkAnchor(
      editor,
      latestId,
      canvasWrapRef.current,
      surfaceRef.current
    );

    if (anchor) {
      syncContainerSize();
      setComposer({ anchor, kind: 'ink' });
    }
  };

  const handleSurfacePointerUp = () => {
    if (playing || activeMode !== 'draw') return;
    requestAnimationFrame(openPopoverForNewStroke);
  };

  const markPlan = async () => {
    setPlaying(true);
    setMode('draw');
    setComposer(null);
    setCommentHover(null);
    clearMarks(
      editor
        .plugin(BaseInkPlugin)
        .read.marks()
        .map((mark) => mark.id)
    );
    editor.plugin(InkPlugin).api.setDigitizedMode('hide');
    editor.plugin(InkPlugin).api.setTool(STEER_PEN);
    await nextFrame();
    await playMarkPlan(editor, surfaceRef.current);

    const playedMarks = editor.plugin(BaseInkPlugin).read.shownMarks();
    const lastPlayed = playedMarks.at(-1);

    seenMarkIdsRef.current = new Set(playedMarks.map((mark) => mark.id));
    setPlaying(false);

    if (lastPlayed) {
      const anchor = measureMarkAnchor(
        editor,
        lastPlayed.id,
        canvasWrapRef.current,
        surfaceRef.current
      );

      if (anchor) {
        syncContainerSize();
        setComposer({ anchor, kind: 'ink' });
      }
    }
  };

  const steer = async (override?: {
    note?: string;
    targets?: readonly InkSteerTarget[];
  }) => {
    const sent = override?.targets ?? targets;
    const text = (override?.note ?? note).trim();

    if (busy || (sent.length === 0 && text === '')) return;

    const startedAt = Date.now();
    const canChainPrevious = latestUndoableTurnId !== null;
    const ink = editor.plugin(BaseInkPlugin).read;
    const preview = buildInkPreviewSvg(
      [...new Set(sent.flatMap((target) => target.markIds))].flatMap((id) => {
        const mark = ink.mark(id);

        return mark ? [mark] : [];
      })
    );

    setBusy(true);
    setFailure(null);
    setComposer(null);
    setCommentHover(null);
    setPopoverNote('');
    if (!override) setNote('');

    let byokOverride = null;

    if (byok.enabled && byok.apiKey && sent.length > 0) {
      try {
        byokOverride = await requestByokInkSteer(byok, editor, sent, text);
      } catch (error) {
        setFailure(
          `${error instanceof Error ? error.message : 'Model request failed'}. Used offline rewrites instead.`
        );
      }
    } else {
      await wait(420);
    }

    const outcome =
      sent.length > 0
        ? applyScopedInkSteer(editor, sent, text, byokOverride)
        : {
            cardChanged: false,
            editedBlockIds: [],
            summary:
              'Circle or scratch out what should change and send it. I only touch what you mark.',
            untouchedSections: 4,
          };

    if (outcome.editedBlockIds.length > 0) {
      editor.plugin(InkPlugin).api.setDigitizedMode('hide');
      editor.plugin(InkPlugin).api.setTool(null);
      setMode('select');
    }

    const nextMarksKey = shownMarksKey(editor);
    const nextValue = editor.read.value();
    const durationMs = Math.max(100, Date.now() - startedAt);
    const turnId = `turn-${Date.now()}-${turns.length + 2}`;

    seenMarkIdsRef.current = new Set(
      nextMarksKey ? nextMarksKey.split(',') : []
    );

    setTurns((current) => [
      ...current,
      {
        durationMs,
        id: turnId,
        note: text,
        outcome,
        preview,
        targets: sent,
      },
    ]);
    if (outcome.editedBlockIds.length > 0) {
      setUndoableTurns((current) => [
        ...(canChainPrevious ? current : []),
        {
          canChainPrevious,
          id: turnId,
          marksKey: nextMarksKey,
          value: nextValue,
        },
      ]);
    }
    setBusy(false);
  };

  const undoTurn = (turnId: string) => {
    if (!canUndo || !topUndoable || turnId !== latestUndoableTurnId) return;

    editor.api.history.undo();
    editor.plugin(InkPlugin).api.setDigitizedMode('hide');

    const restoredMarksKey = shownMarksKey(editor);
    const restoredValue = editor.read.value();

    seenMarkIdsRef.current = new Set(
      restoredMarksKey ? restoredMarksKey.split(',') : []
    );
    setUndoableTurns((current) => {
      const rest = current.slice(0, -1);
      const previous = rest.at(-1);

      if (!topUndoable.canChainPrevious || !previous) return [];

      return [
        ...rest.slice(0, -1),
        {
          ...previous,
          marksKey: restoredMarksKey,
          value: restoredValue,
        },
      ];
    });
    setTurns((current) =>
      current.map((turn) =>
        turn.id === turnId ? { ...turn, resolution: 'undone' } : turn
      )
    );
  };

  const handleReviewDecide = (action: 'accepted' | 'rejected') => {
    setUndoableTurns([]);
    setTurns((current) =>
      current.map((turn) =>
        turn.outcome.editedBlockIds.length > 0 && !turn.resolution
          ? { ...turn, resolution: action }
          : turn
      )
    );
  };

  const handleSurfacePointerMove = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    if (activeMode !== 'comment') return;

    const wrap = canvasWrapRef.current;

    if (!wrap) return;

    const hit = hitTestCommentBlock(editor, wrap, event.clientX, event.clientY);

    setCommentHover((current) =>
      current?.blockId === hit?.blockId ? current : hit
    );
  };

  const handleSurfaceMouseDownCapture = (
    event: React.MouseEvent<HTMLDivElement>
  ) => {
    if (activeMode !== 'comment') return;

    const wrap = canvasWrapRef.current;

    if (!wrap) return;
    if (hitTestCommentBlock(editor, wrap, event.clientX, event.clientY)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const handleSurfaceClickCapture = (
    event: React.MouseEvent<HTMLDivElement>
  ) => {
    if (activeMode !== 'comment') return;

    const wrap = canvasWrapRef.current;

    if (!wrap) return;

    const hit = hitTestCommentBlock(editor, wrap, event.clientX, event.clientY);

    if (!hit) return;

    event.preventDefault();
    event.stopPropagation();
    syncContainerSize();

    const snapped =
      hit.section === 'card'
        ? { anchor: hit.anchor, quote: null }
        : snapCommentWord(wrap, event.clientX, event.clientY, hit.anchor);

    setPopoverNote('');
    setComposer({
      anchor: snapped.anchor,
      blockId: hit.blockId,
      kind: 'comment',
      quote: snapped.quote,
      section: hit.section,
    });
  };

  const submitAnchoredPopover = () => {
    if (!activeComposer) return;

    if (activeComposer.kind === 'ink') {
      void steer({ note: popoverNote, targets });

      return;
    }

    const sectionLabel = SECTION_LABELS[activeComposer.section];
    const commentTarget: InkSteerTarget = {
      blockIds: [activeComposer.blockId],
      gesture: 'mark',
      label: activeComposer.quote
        ? `Comment · ${sectionLabel} · “${activeComposer.quote}”`
        : `Comment · ${sectionLabel}`,
      markIds: [],
      section: activeComposer.section,
    };

    void steer({ note: popoverNote, targets: [commentTarget] });
  };

  const cancelAnchoredPopover = () => {
    if (activeComposer?.kind === 'ink') {
      clearMarks(
        editor
          .plugin(BaseInkPlugin)
          .read.shownMarks()
          .map((mark) => mark.id)
      );
      seenMarkIdsRef.current = new Set();
    }
    setPopoverNote('');
    setComposer(null);
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-slot="ink-steer-chat"
    >
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 backdrop-blur-xs sm:px-4">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-semibold tracking-tight">
            Ink Steer Chat
          </span>
          <Button
            aria-label="Undo"
            className="extend-touch-target size-7 rounded-full text-muted-foreground"
            disabled={!canUndo}
            size="icon-sm"
            type="button"
            variant="ghost"
            onClick={() => {
              if (latestUndoableTurnId) {
                undoTurn(latestUndoableTurnId);
              } else {
                editor.api.history.undo();
              }
            }}
          >
            <Undo2Icon className="size-3.5" />
          </Button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            className="h-7 gap-1.5 rounded-full px-3 text-xs"
            data-slot="ink-steer-mark-plan"
            disabled={playing || busy}
            size="sm"
            type="button"
            variant={
              targets.length > 0 || pendingCount > 0 ? 'outline' : 'default'
            }
            onClick={markPlan}
          >
            <span className="size-1.5 rounded-full bg-red-500" />
            Mark plan
          </Button>
          <InkSteerByokPopover />
          <Button
            aria-label="Reset conversation"
            className="extend-touch-target size-7 rounded-full text-muted-foreground"
            size="icon-sm"
            type="button"
            variant="ghost"
            onClick={onReset}
          >
            <RotateCcwIcon className="size-3.5" />
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
        <div
          className="mx-auto flex max-w-2xl flex-col gap-3 px-3 py-3 sm:px-5"
          ref={streamRef}
        >
          <Message align="end">
            <MessageContent className="items-end">
              <Bubble align="end" variant="secondary">
                <BubbleContent className="text-sm">
                  Draft the Q2 self-serve billing launch plan with an inline
                  upgrade card.
                </BubbleContent>
              </Bubble>
            </MessageContent>
          </Message>

          <Message>
            <MessageContent className="w-full gap-2">
              <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <PlateAiIcon className="size-4 shrink-0 text-foreground" />
                <span className="shrink-0">Plate AI</span>
                {showHint && (
                  <span
                    className="flex min-w-0 items-center gap-1.5 font-normal text-muted-foreground/80"
                    data-slot="ink-steer-hint"
                  >
                    <span aria-hidden className="shrink-0">
                      ·
                    </span>
                    <span className="truncate">{MODE_HINT[activeMode]}</span>
                  </span>
                )}
              </span>

              <div className="relative" ref={canvasWrapRef}>
                <CanvasModePill
                  mode={activeMode}
                  tool={tool}
                  onModeChange={setCanvasMode}
                  onToggleEraser={() =>
                    editor
                      .plugin(InkPlugin)
                      .api.setTool(
                        tool?.type === 'erase' ? STEER_PEN : STEER_ERASER
                      )
                  }
                />

                <div
                  className={cn(
                    'overflow-hidden rounded-2xl border bg-card shadow-xs',
                    activeMode === 'comment' &&
                      'cursor-crosshair select-none [&_[data-ink-hover-card]]:hidden!'
                  )}
                  data-mode={activeMode}
                  data-slot="ink-steer-response"
                  ref={surfaceRef}
                  onClickCapture={handleSurfaceClickCapture}
                  onMouseDownCapture={handleSurfaceMouseDownCapture}
                  onPointerLeave={() => setCommentHover(null)}
                  onPointerMove={handleSurfacePointerMove}
                  onPointerUp={handleSurfacePointerUp}
                >
                  <EditorContainer className="overflow-visible">
                    <Editor
                      aria-label="AI response"
                      className={cn(
                        'px-4 pt-3.5 pb-2 text-sm leading-relaxed sm:px-5 [&_.editor-paragraph]:mb-1.5 [&_h3]:mt-0 [&_h3]:mb-2.5 [&_h3]:text-base [&_h3]:font-semibold [&_h3]:tracking-tight',
                        REDLINE
                      )}
                      variant="none"
                    />
                  </EditorContainer>
                  <ReviewDock
                    scoped={lastOutcome?.editedBlockIds.length ?? 0}
                    untouched={lastOutcome?.untouchedSections ?? 0}
                    onDecide={handleReviewDecide}
                  />
                </div>

                {activeMode === 'comment' &&
                  commentHover &&
                  activeComposer?.kind !== 'comment' && (
                    <div
                      aria-hidden
                      className="pointer-events-none absolute z-10 rounded-md border border-dashed border-emerald-500/70 bg-emerald-500/5 transition-[top,left,width,height] duration-100"
                      data-slot="ink-steer-comment-hover"
                      style={{
                        height: commentHover.anchor.height,
                        left: commentHover.anchor.left,
                        top: commentHover.anchor.top,
                        width: commentHover.anchor.width,
                      }}
                    />
                  )}

                {activeComposer?.kind === 'comment' && (
                  <div
                    aria-hidden
                    className="pointer-events-none absolute z-20 rounded-sm border-2 border-emerald-500 bg-emerald-500/10 shadow-[0_0_0_2px_color-mix(in_oklab,var(--color-emerald-500)_14%,transparent)]"
                    data-slot="ink-steer-comment-box"
                    style={{
                      height: activeComposer.anchor.height,
                      left: activeComposer.anchor.left,
                      top: activeComposer.anchor.top,
                      width: activeComposer.anchor.width,
                    }}
                  />
                )}

                {activeComposer && (
                  <AnchoredPromptPopover
                    busy={busy}
                    composer={activeComposer}
                    containerSize={containerSize}
                    markCount={shownCount}
                    note={popoverNote}
                    targets={targets}
                    onCancel={cancelAnchoredPopover}
                    onClose={() => setComposer(null)}
                    onNoteChange={setPopoverNote}
                    onSubmit={submitAnchoredPopover}
                  />
                )}
              </div>
            </MessageContent>
          </Message>

          {turns.map((turn) => (
            <SteerTurn
              key={turn.id}
              canUndo={canUndo && turn.id === latestUndoableTurnId}
              turn={turn}
              onUndo={() => undoTurn(turn.id)}
            />
          ))}

          {busy && (
            <Marker data-slot="ink-steer-thinking">
              <MarkerIcon>
                <Loader2Icon className="animate-spin" />
              </MarkerIcon>
              <MarkerContent>
                Reading {targets.length || 'your'} inked{' '}
                {targets.length === 1 ? 'target' : 'targets'}…
              </MarkerContent>
            </Marker>
          )}
        </div>
      </div>

      <form
        className="shrink-0 border-t bg-background/95 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur-xs"
        onSubmit={(event) => {
          event.preventDefault();
          void steer();
        }}
      >
        <div className="mx-auto flex max-w-2xl flex-col gap-1.5 px-3 sm:px-5">
          {failure && (
            <p className="text-xs text-destructive" role="status">
              {failure}
            </p>
          )}
          {targets.length > 0 && (
            <div
              className="flex items-center gap-1.5"
              data-slot="ink-steer-targets"
            >
              <div className="scrollbar-hide flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
                {targets.map((target) => (
                  <TargetChip
                    key={target.label}
                    target={target}
                    onClear={() => clearMarks(target.markIds)}
                  />
                ))}
              </div>
              <button
                className="shrink-0 text-xs whitespace-nowrap text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                type="button"
                onClick={() =>
                  clearMarks(targets.flatMap((target) => target.markIds))
                }
              >
                Clear ink
              </button>
            </div>
          )}
          <InputGroup className="h-auto items-end rounded-xl">
            <PromptEditor
              aria-label="Steer note"
              className="max-h-24 min-h-10 overflow-y-auto py-2.5 pr-2 pl-3 text-sm pointer-coarse:text-base"
              placeholder={
                targets.length > 0
                  ? 'Add a steer note, or tap Steer...'
                  : 'Draw on the plan or type a steer note...'
              }
              value={note}
              onChange={setNote}
            />
            <InputGroupAddon
              align="inline-end"
              className="self-end py-1.5 pr-1.5"
            >
              <InputGroupButton
                className="h-7 gap-1 rounded-full px-3"
                data-slot="ink-steer-submit"
                disabled={!canSteer}
                size="sm"
                type="submit"
                variant="default"
              >
                Steer
                <ArrowUpIcon className="size-3.5" />
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </div>
      </form>
    </div>
  );
}

/**
 * AI chat whose response is a live Plate document: draw on it with the red
 * pen, then send. The next turn rewrites only what the ink marked, as tracked
 * word-level diffs plus a pending card proposal.
 */
export function InkSteerChatWorkspace({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createInitialInkSteerPlanValue(),
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...SuggestionKit,
      ...InkSteerChatKit,
    ],
    userId: 'you',
  });
  const [byok, setByok] = React.useState(DEFAULT_BYOK);
  const byokValue = React.useMemo(() => ({ byok, setByok }), [byok]);

  return (
    <UserDirectoryProvider
      initialUsers={{
        ai: { id: 'ai', name: 'Plate AI' },
        you: { id: 'you', name: 'You' },
      }}
    >
      <EditorRoot authored={{ intent: 'edit' }} editor={editor}>
        <InkSteerByokContext.Provider value={byokValue}>
          <InkSteerChat onReset={onReset} />
        </InkSteerByokContext.Provider>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

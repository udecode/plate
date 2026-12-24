'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  CheckIcon,
  CircleIcon,
  EraserIcon,
  Loader2Icon,
  MessageSquareIcon,
  MinusIcon,
  MousePointer2Icon,
  PenToolIcon,
  RotateCcwIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import { childrenGet, historySnapshot, toPath, undo } from 'platejs';
import { type InkTool, inkRemove, inkMark } from 'platejs/ink';
import {
  InkPlugin,
  inkReplayMarks,
  inkSetDigitizedMode,
  inkSetFingerDraws,
  inkSetTool,
  inkStopReplay,
} from 'platejs/ink/react';
import {
  EditorRoot,
  type Editor as PlateEditor,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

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
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  Marker,
  MarkerContent,
  MarkerIcon,
} from '@/registry/components/editor/marker';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { PromptEditor } from '@/registry/components/editor/prompt-editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';

import {
  InkSteerChatKit,
  markIdsOf,
  seedSteerMarkup,
  STEER_ERASER,
  STEER_PEN,
} from './ink-steer-chat-card';
import {
  acceptAllSteerChanges,
  applyScopedInkSteer,
  buildInkPreviewSvg,
  classifyInkSteerMarks,
  countPendingSteer,
  createInitialInkSteerPlanValue,
  type InkSteerSectionKey,
  type InkSteerTarget,
  type InkSteerTurn,
  rejectAllSteerChanges,
  SECTION_LABELS,
  SECTION_OF_BLOCK,
} from './ink-steer-chat-engine';

type CanvasMode = 'comment' | 'draw' | 'select';
type Composer =
  | Readonly<{ anchor: Element; kind: 'ink' }>
  | Readonly<{
      anchor: Element;
      blockId: string;
      kind: 'comment';
      section: InkSteerSectionKey;
    }>;

const REDLINE =
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:me-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-[3px] [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-rose-500/10! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:px-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-700! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-rose-500/80 dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-300! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-[3px] [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-emerald-500/12! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:px-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-800! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:no-underline! dark:[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-300!';
const COMMENT_SURFACE =
  'cursor-crosshair select-none [&_[data-ink-hover-card]]:hidden! [&_[data-editor-node=element]:not(h3):hover]:rounded-md [&_[data-editor-node=element]:not(h3):hover]:outline-1 [&_[data-editor-node=element]:not(h3):hover]:outline-dashed [&_[data-editor-node=element]:not(h3):hover]:outline-emerald-500/70';
const PILL_CLS =
  'border border-zinc-800 bg-zinc-950/92 text-zinc-300 shadow-md backdrop-blur-sm dark:border-white/15 dark:bg-zinc-900/95';
const ICON_BTN =
  'extend-touch-target grid size-7 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40';
const PRIMARY_PILL =
  'inline-flex h-7 items-center gap-1 rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-50';
const MODE_HINT: Readonly<Record<CanvasMode, string>> = {
  comment: 'Click any section or card to comment',
  draw: 'Draw on the plan or tap Steer',
  select: 'Select text or switch to Draw / Comment',
};
const MODES = [
  [MousePointer2Icon, 'select', 'Select', 'ink-steer-select'],
  [PenToolIcon, 'draw', 'Draw', 'ink-steer-pen'],
  [MessageSquareIcon, 'comment', 'Comment', 'ink-steer-comment'],
] as const;

const nextFrame = () => new Promise<number>(requestAnimationFrame);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const targetsKey = (ts: readonly InkSteerTarget[]) =>
  ts.map((t) => `${t.label}:${t.markIds.join(',')}`).join('|');

const commentAt = (
  editor: PlateEditor,
  surface: HTMLElement,
  target: EventTarget | null
) => {
  const el =
    target instanceof Element
      ? target.closest<HTMLElement>(
          '[data-editor-node="element"]:not([data-editor-inline])'
        )
      : null;
  const path = el && surface.contains(el) ? toPath(editor, el) : null;
  const top = path?.length ? childrenGet(editor)[path[0]] : null;
  const blockId =
    top && 'id' in top && typeof top.id === 'string' ? top.id : null;
  const section = blockId ? SECTION_OF_BLOCK[blockId] : undefined;

  if (!el || !blockId || !section) return null;
  const anchor =
    section === 'card'
      ? (el.querySelector('[data-slot="ink-steer-card"]') ?? el)
      : el;

  return { anchor, blockId, kind: 'comment' as const, section };
};

function TargetChip({
  onClear,
  target,
}: {
  onClear?: () => void;
  target: InkSteerTarget;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border bg-background ps-1.5 text-xs font-medium whitespace-nowrap',
        onClear ? 'pe-0.5' : 'pe-2'
      )}
      data-gesture={target.gesture}
      data-slot="ink-steer-target"
    >
      {target.gesture === 'circle' ? (
        <CircleIcon className="size-3 text-red-600 dark:text-red-400" />
      ) : target.gesture === 'scratch' ? (
        <MinusIcon className="size-3 text-red-600 dark:text-red-400" />
      ) : (
        <span aria-hidden className="size-1.5 rounded-full bg-red-600" />
      )}
      {target.label}
      {onClear && (
        <button
          aria-label={`Clear ${target.label}`}
          className="extend-touch-target grid size-5 place-items-center rounded-full text-muted-foreground hover:bg-muted"
          type="button"
          onClick={onClear}
        >
          <XIcon className="size-3" />
        </button>
      )}
    </span>
  );
}

function SteerTurn(p: {
  canUndo: boolean;
  onUndo: () => void;
  status?: 'accepted' | 'rejected' | 'undone';
  turn: InkSteerTurn;
}) {
  const { outcome } = p.turn;
  const count = outcome.editedBlockIds.length;
  const undone = p.status === 'undone';

  return (
    <>
      <div className="flex justify-end">
        <Bubble align="end" variant="secondary">
          <BubbleContent className="flex flex-col items-end gap-1.5">
            {p.turn.preview && (
              <svg
                aria-hidden
                className="h-12 w-auto max-w-44 rounded-md border bg-background p-1 dark:bg-white/5 dark:[&_path]:stroke-red-400"
                data-slot="ink-steer-preview"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.75}
                viewBox={p.turn.preview.viewBox}
              >
                {p.turn.preview.paths.map((s) => (
                  <path
                    key={s.id}
                    d={s.d}
                    stroke={s.color}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              </svg>
            )}
            {p.turn.targets.length > 0 && (
              <div className="flex flex-wrap justify-end gap-1">
                {p.turn.targets.map((t) => (
                  <TargetChip key={t.label} target={t} />
                ))}
              </div>
            )}
            <span className="text-sm">
              {p.turn.note || 'Steer marked sections'}
            </span>
          </BubbleContent>
        </Bubble>
      </div>
      <div
        className={cn(
          'rounded-xl border bg-card px-3 py-2.5 shadow-2xs',
          undone && 'opacity-70'
        )}
        data-slot={count > 0 ? 'ink-steer-receipt' : undefined}
        data-state={p.status ?? 'pending'}
      >
        <p
          className={cn(
            'text-sm leading-snug',
            undone && 'line-through decoration-muted-foreground/60'
          )}
        >
          {outcome.summary}
        </p>
        {count > 0 && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-2">
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
              {undone ? (
                <Undo2Icon className="size-3" />
              ) : (
                <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
              )}
              {plural(count, 'block')} · {outcome.untouchedSections} untouched
            </span>
            {p.status ? (
              <span
                className={cn(
                  'inline-flex h-6 items-center rounded-full border px-2 text-xs font-medium capitalize',
                  p.status === 'accepted'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'bg-muted/60 text-muted-foreground'
                )}
                data-slot="ink-steer-turn-status"
              >
                {p.status}
              </span>
            ) : (
              <button
                className="inline-flex h-6 items-center gap-1 rounded-full border bg-background px-2.5 text-xs font-medium hover:bg-muted disabled:opacity-40"
                data-slot="ink-steer-turn-undo"
                disabled={!p.canUndo}
                title={p.canUndo ? 'Undo this turn' : 'Undo newer turns first'}
                type="button"
                onClick={p.onUndo}
              >
                <Undo2Icon className="size-3" /> Undo
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function InkSteerChat({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });
  const { canUndo: canUndoAi, undo: undoAi } = useEditorHistory({
    editor,
    filter: { authors: ['ai'] },
  });
  const tool: InkTool | null = useViewStore(InkPlugin, (s) => s.tool);
  const replaying = useViewStore(InkPlugin, (s) => s.replaying);

  const [scrollEl, setScrollEl] = React.useState<HTMLDivElement | null>(null);
  const [surface, setSurface] = React.useState<HTMLDivElement | null>(null);
  const streamRef = React.useRef<HTMLDivElement>(null);
  const popoverInputRef = React.useRef<HTMLInputElement>(null);
  const beforeDrawRef = React.useRef<Set<string>>(new Set());
  const openAfterReplayRef = React.useRef(false);
  const markingRef = React.useRef(false);

  const [mode, setMode] = React.useState<CanvasMode>('draw');
  const [turns, setTurns] = React.useState<InkSteerTurn[]>([]);
  const [note, setNote] = React.useState('');
  const [composer, setComposer] = React.useState<Composer | null>(null);
  const [busy, setBusy] = React.useState(false);

  const targets = useEditorSelector(classifyInkSteerMarks, {
    equalityFn: (a, b) => targetsKey(a) === targetsKey(b),
  });
  const shownCount = useEditorSelector((cur) => markIdsOf(cur).length);
  const canSteer = targets.length > 0 || note.trim() !== '';
  const pendingCount = useEditorSelector(countPendingSteer);
  const undoRows = useEditorSelector((cur) =>
    historySnapshot(cur)
      .undos.map((e) => `${e.id ?? ''}:${e.userId ?? ''}`)
      .join(',')
  )
    .split(',')
    .filter(Boolean)
    .map((s) => s.split(':'));
  const undoIds = new Set(undoRows.flatMap(([id]) => (id ? [Number(id)] : [])));
  const topAiUndoId =
    Number(undoRows.findLast(([, u]) => u === 'ai')?.[0] ?? 0) || null;

  const activeMode: CanvasMode =
    mode === 'draw' && tool === null ? 'select' : mode;
  const activeComposer =
    composer?.kind === 'ink' && shownCount === 0 ? null : composer;
  const isInkComposer = activeComposer?.kind === 'ink';
  const composerTags = activeComposer
    ? isInkComposer
      ? [...new Set(targets.map((t) => SECTION_LABELS[t.section]))]
      : [SECTION_LABELS[activeComposer.section]]
    : [];
  const drawing = activeMode === 'draw' && tool?.type !== 'erase';
  const lastOutcome = turns.at(-1)?.outcome;

  const openInkAt = React.useCallback(
    (id?: string) => {
      const anchor = id
        ? surface?.querySelector(`[data-ink-mark="${CSS.escape(id)}"]`)
        : null;

      if (anchor) setComposer({ anchor, kind: 'ink' });
    },
    [surface]
  );

  React.useEffect(() => {
    inkSetTool(editor, STEER_PEN);
    inkSetFingerDraws(editor, true);
    inkSetDigitizedMode(editor, 'hide');
    let [tries, raf] = [0, 0];
    const seed = () => {
      if (!seedSteerMarkup(editor) && tries < 30) {
        tries += 1;
        raf = requestAnimationFrame(seed);
      }
    };

    raf = requestAnimationFrame(seed);

    return () => cancelAnimationFrame(raf);
  }, [editor]);

  React.useEffect(() => {
    if (turns.length > 0) {
      streamRef.current?.lastElementChild?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }
  }, [turns.length]);

  React.useEffect(() => {
    if (!replaying && openAfterReplayRef.current) {
      openAfterReplayRef.current = false;
      openInkAt(markIdsOf(editor).at(-1));
    }
  }, [editor, openInkAt, replaying]);

  const clearMarks = (ids: readonly string[]) => {
    if (ids.length > 0) {
      editor.update((tx) => inkRemove(tx, ids));
    }
  };

  const setCanvasMode = (next: CanvasMode) => {
    setMode(next);
    setComposer(null);
    inkSetTool(editor, next === 'draw' ? STEER_PEN : null);
  };

  const markPlan = async () => {
    if (markingRef.current || replaying || busy) return;
    markingRef.current = true;
    try {
      inkStopReplay(editor);
      setCanvasMode('draw');
      clearMarks(markIdsOf(editor, true));
      inkSetDigitizedMode(editor, 'hide');
      surface
        ?.querySelector('[data-slot="ink-steer-card"]')
        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      await nextFrame();
      seedSteerMarkup(editor, { force: true, history: 'push' });
      await nextFrame();
      openAfterReplayRef.current = true;
      if (!inkReplayMarks(editor, { speed: 1.5 })) {
        openAfterReplayRef.current = false;
        openInkAt(markIdsOf(editor).at(-1));
      }
    } finally {
      markingRef.current = false;
    }
  };

  const steer = async (override?: {
    note?: string;
    targets?: readonly InkSteerTarget[];
  }) => {
    const sent = override?.targets ?? targets;
    const text = (override?.note ?? note).trim();

    if (busy || (sent.length === 0 && text === '')) return;
    const preview = buildInkPreviewSvg(
      [...new Set(sent.flatMap((t) => t.markIds))]
        .map((id) => inkMark(editor, id))
        .filter((m) => m !== undefined)
    );

    openAfterReplayRef.current = false;
    inkStopReplay(editor);
    setBusy(true);
    setComposer(null);
    setNote('');
    try {
      await new Promise((resolve) => {
        window.setTimeout(resolve, 420);
      });

      const outcome = applyScopedInkSteer(editor, sent, text);
      const undoEntryId =
        outcome.editedBlockIds.length > 0
          ? (historySnapshot(editor).undos.at(-1)?.id ?? null)
          : null;

      if (outcome.editedBlockIds.length > 0) {
        inkSetDigitizedMode(editor, 'hide');
        setCanvasMode('select');
      }
      setTurns((cur) => [
        ...cur,
        {
          id: `turn-${Date.now()}-${cur.length + 2}`,
          note: text,
          outcome,
          preview,
          targets: sent,
          undoEntryId,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const undoTurn = (entryId: number | null) => {
    if (canUndoAi && entryId !== null && entryId === topAiUndoId && undoAi()) {
      inkSetDigitizedMode(editor, 'hide');
    }
  };

  const decideReview = (action: 'accepted' | 'rejected') => {
    (action === 'accepted' ? acceptAllSteerChanges : rejectAllSteerChanges)(
      editor
    );
    inkSetDigitizedMode(editor, action === 'accepted' ? 'hide' : 'dim');
    setTurns((cur) =>
      cur.map((t) =>
        t.outcome.editedBlockIds.length > 0 &&
        !t.resolution &&
        (t.undoEntryId === null || undoIds.has(t.undoEntryId))
          ? { ...t, resolution: action }
          : t
      )
    );
  };

  const submitComposer = (text: string) => {
    if (!activeComposer || busy) return;
    if (activeComposer.kind === 'comment' && text.trim() === '') return;
    if (activeComposer.kind === 'ink' && targets.length === 0) return;
    const sent: readonly InkSteerTarget[] =
      activeComposer.kind === 'ink'
        ? targets
        : [
            {
              blockIds: [activeComposer.blockId],
              gesture: 'mark',
              label: `Comment · ${SECTION_LABELS[activeComposer.section]}`,
              markIds: [],
              section: activeComposer.section,
            },
          ];

    void steer({ note: text, targets: sent });
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-slot="ink-steer-chat"
    >
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-semibold tracking-tight">
            Ink Steer Chat
          </span>
          <button
            aria-label="Undo"
            className={ICON_BTN}
            disabled={!canUndo}
            type="button"
            onClick={() => undo(editor)}
          >
            <Undo2Icon className="size-3.5" />
          </button>
        </div>
        <div className="flex items-center gap-1">
          <button
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-medium disabled:opacity-50',
              targets.length > 0 || pendingCount > 0
                ? 'border bg-background hover:bg-muted'
                : 'bg-primary text-primary-foreground'
            )}
            data-slot="ink-steer-mark-plan"
            disabled={replaying || busy}
            type="button"
            onClick={markPlan}
          >
            <span className="size-1.5 rounded-full bg-red-500" /> Mark plan
          </button>
          <button
            aria-label="Reset conversation"
            className={ICON_BTN}
            type="button"
            onClick={onReset}
          >
            <RotateCcwIcon className="size-3.5" />
          </button>
        </div>
      </header>

      <div
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
        ref={setScrollEl}
      >
        <div
          className="mx-auto flex max-w-2xl flex-col gap-3 px-3 py-3 sm:px-5"
          ref={streamRef}
        >
          <div className="flex justify-end">
            <Bubble align="end" variant="secondary">
              <BubbleContent className="text-sm">
                Draft the Q2 self-serve billing launch plan with an inline
                upgrade card.
              </BubbleContent>
            </Bubble>
          </div>

          <div className="flex flex-col gap-2">
            <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <PlateAiIcon className="size-4 shrink-0 text-foreground" />
              <span>Plate AI</span>
              {turns.length === 0 && (
                <span
                  className="max-w-60 shrink-0 truncate font-normal text-muted-foreground/80 sm:max-w-none"
                  data-slot="ink-steer-hint"
                >
                  · {MODE_HINT[activeMode]}
                </span>
              )}
            </span>

            <div className="relative">
              <div className="sticky top-2 z-20 mx-auto mb-2 flex w-fit items-center gap-1.5">
                <div
                  aria-label="Canvas mode"
                  className={cn(
                    'inline-flex items-center rounded-full p-0.5',
                    PILL_CLS
                  )}
                  data-slot="ink-steer-mode-pill"
                  role="group"
                >
                  {MODES.map(([Icon, id, label, slot]) => (
                    <button
                      key={id}
                      aria-label={label}
                      aria-pressed={activeMode === id}
                      className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium hover:text-white aria-pressed:bg-white aria-pressed:text-zinc-950 pointer-coarse:h-8"
                      data-slot={slot}
                      type="button"
                      onClick={() => setCanvasMode(id)}
                    >
                      <Icon
                        className={cn(
                          'size-3',
                          id === 'draw' && 'text-red-500'
                        )}
                      />{' '}
                      {label}
                    </button>
                  ))}
                </div>
                {activeMode === 'draw' && (
                  <button
                    aria-label="Eraser"
                    aria-pressed={tool?.type === 'erase'}
                    className={cn(
                      'inline-flex size-8 items-center justify-center rounded-full hover:text-white aria-pressed:bg-white aria-pressed:text-zinc-950',
                      PILL_CLS
                    )}
                    data-slot="ink-steer-eraser"
                    title="Toggle eraser"
                    type="button"
                    onClick={() =>
                      inkSetTool(
                        editor,
                        tool?.type === 'erase' ? STEER_PEN : STEER_ERASER
                      )
                    }
                  >
                    <EraserIcon className="size-3.5" />
                  </button>
                )}
              </div>

              <div
                className={cn(
                  'relative overflow-hidden rounded-2xl border bg-card shadow-xs',
                  activeMode === 'comment' && COMMENT_SURFACE
                )}
                data-mode={activeMode}
                data-slot="ink-steer-response"
                ref={setSurface}
                onClickCapture={(e) => {
                  const hit =
                    activeMode === 'comment' && surface
                      ? commentAt(editor, surface, e.target)
                      : null;

                  if (!hit) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setComposer(hit);
                }}
                onPointerDown={() => {
                  if (drawing) {
                    beforeDrawRef.current = new Set(markIdsOf(editor));
                  }
                }}
                onPointerUp={() => {
                  if (!replaying && drawing) {
                    requestAnimationFrame(() =>
                      openInkAt(
                        markIdsOf(editor).findLast(
                          (id) => !beforeDrawRef.current.has(id)
                        )
                      )
                    );
                  }
                }}
              >
                <EditorContainer className="overflow-visible">
                  <Editor
                    aria-label="AI response"
                    className={cn(
                      'px-4 pt-3.5 pb-2 text-sm leading-relaxed sm:px-5 [&_.editor-paragraph]:mb-1.5 [&_h3]:mt-0 [&_h3]:mb-2.5 [&_h3]:text-base [&_h3]:font-semibold',
                      REDLINE
                    )}
                    variant="none"
                  />
                </EditorContainer>
                {pendingCount > 0 && (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/40 px-3 py-2 sm:px-4"
                    data-slot="ink-steer-review"
                  >
                    <span className="text-xs text-muted-foreground tabular-nums">
                      <span className="font-medium text-foreground">
                        {plural(
                          lastOutcome?.editedBlockIds.length ?? 0,
                          'scoped edit'
                        )}
                      </span>{' '}
                      · {plural(lastOutcome?.untouchedSections ?? 0, 'section')}{' '}
                      untouched
                    </span>
                    <div className="flex gap-1">
                      <button
                        className="h-7 rounded-full px-3 text-xs font-medium text-muted-foreground hover:bg-muted"
                        type="button"
                        onClick={() => decideReview('rejected')}
                      >
                        Reject all
                      </button>
                      <button
                        className={PRIMARY_PILL}
                        data-slot="ink-steer-accept-all"
                        type="button"
                        onClick={() => decideReview('accepted')}
                      >
                        <CheckIcon className="size-3.5" /> Accept all
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {activeComposer && (
                <FloatingPopover
                  open
                  onOpenChange={(open) => !open && setComposer(null)}
                >
                  <FloatingPopoverAnchor element={activeComposer.anchor} />
                  <FloatingPopoverContent
                    align="start"
                    boundary={scrollEl}
                    className="w-[min(300px,calc(100vw-2rem))] rounded-xl border bg-popover p-2.5 shadow-xl dark:bg-zinc-900"
                    data-kind={activeComposer.kind}
                    data-slot="ink-steer-anchored-popover"
                    side="top"
                    sideOffset={10}
                    onInitialFocus={(e) => {
                      e.preventDefault();
                      popoverInputRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    <form
                      className="flex flex-col gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        submitComposer(note);
                      }}
                    >
                      <div className="flex flex-wrap items-center gap-1">
                        {isInkComposer && (
                          <span
                            className="inline-flex h-5 items-center gap-1 rounded-full bg-red-500/10 px-2 text-xs font-medium text-red-700 tabular-nums dark:text-red-300"
                            data-slot="ink-steer-popover-count"
                          >
                            <span className="size-1.5 rounded-full bg-red-500" />{' '}
                            {plural(shownCount, 'mark')}
                          </span>
                        )}
                        {composerTags.map((l) => (
                          <span
                            key={l}
                            className="inline-flex h-5 items-center rounded-full border bg-muted/60 px-2 text-xs text-muted-foreground"
                          >
                            {l}
                          </span>
                        ))}
                      </div>
                      <input
                        aria-label={
                          isInkComposer
                            ? 'Prompt for inked marks'
                            : 'Comment for selected section'
                        }
                        className="h-8 w-full rounded-lg border bg-background px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/40 pointer-coarse:text-base"
                        data-slot="ink-steer-popover-input"
                        placeholder={
                          isInkComposer
                            ? 'Make this tighter, switch to annual...'
                            : `Edit ${composerTags[0]}...`
                        }
                        ref={popoverInputRef}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                      />
                      <div className="flex items-center justify-between gap-2">
                        <button
                          className="text-xs font-medium text-muted-foreground hover:text-foreground"
                          data-slot="ink-steer-popover-cancel"
                          type="button"
                          onClick={() => {
                            if (isInkComposer) clearMarks(markIdsOf(editor));
                            setNote('');
                            setComposer(null);
                          }}
                        >
                          {isInkComposer ? 'Cancel drawing' : 'Cancel'}
                        </button>
                        <button
                          className={PRIMARY_PILL}
                          data-slot="ink-steer-popover-send"
                          disabled={
                            busy ||
                            (isInkComposer
                              ? targets.length === 0
                              : note.trim() === '')
                          }
                          type="submit"
                        >
                          Send to agent <ArrowUpIcon className="size-3.5" />
                        </button>
                      </div>
                    </form>
                  </FloatingPopoverContent>
                </FloatingPopover>
              )}
            </div>
          </div>

          {turns.map((turn) => (
            <SteerTurn
              key={turn.id}
              canUndo={
                canUndoAi &&
                pendingCount > 0 &&
                turn.undoEntryId !== null &&
                turn.undoEntryId === topAiUndoId
              }
              status={
                turn.resolution ??
                (turn.undoEntryId !== null && !undoIds.has(turn.undoEntryId)
                  ? 'undone'
                  : undefined)
              }
              turn={turn}
              onUndo={() => undoTurn(turn.undoEntryId)}
            />
          ))}

          {busy && (
            <Marker data-slot="ink-steer-thinking">
              <MarkerIcon>
                <Loader2Icon className="animate-spin" />
              </MarkerIcon>
              <MarkerContent>
                Reading{' '}
                {targets.length
                  ? plural(targets.length, 'inked target')
                  : 'your note'}
                ...
              </MarkerContent>
            </Marker>
          )}
        </div>
      </div>

      <form
        className="shrink-0 border-t bg-background/95 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        onSubmit={(e) => {
          e.preventDefault();
          void steer();
        }}
      >
        <div className="mx-auto flex max-w-2xl flex-col gap-1.5 px-3 sm:px-5">
          {targets.length > 0 && (
            <div
              className="flex items-start gap-1.5"
              data-slot="ink-steer-targets"
            >
              <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                {targets.map((target) => (
                  <TargetChip
                    key={target.label}
                    target={target}
                    onClear={() => clearMarks(target.markIds)}
                  />
                ))}
              </div>
              <button
                aria-label="Clear ink"
                className="h-6 shrink-0 text-xs text-muted-foreground hover:text-foreground hover:underline"
                type="button"
                onClick={() => clearMarks(targets.flatMap((t) => t.markIds))}
              >
                Clear<span className="max-sm:hidden"> ink</span>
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
              className="self-end py-1.5 pr-1.5 has-[>button]:mr-0"
            >
              <InputGroupButton
                className="h-7 gap-1 rounded-full px-3"
                data-slot="ink-steer-submit"
                disabled={busy || !canSteer}
                size="sm"
                type="submit"
                variant={canSteer ? 'default' : 'ghost'}
              >
                Steer <ArrowUpIcon className="size-3.5" />
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </div>
      </form>
    </div>
  );
}

function InkSteerChatWorkspace({ onReset }: { onReset: () => void }) {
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

  return (
    <EditorRoot authored={{ intent: 'edit' }} editor={editor}>
      <InkSteerChat onReset={onReset} />
    </EditorRoot>
  );
}

export function InkSteerChatDemo() {
  const [key, setKey] = React.useState(0);

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="ink-steer-chat-demo"
    >
      <InkSteerChatWorkspace key={key} onReset={() => setKey((k) => k + 1)} />
    </div>
  );
}

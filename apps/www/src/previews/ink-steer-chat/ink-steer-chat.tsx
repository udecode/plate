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
import {
  childrenGet,
  historySnapshot,
  nodesById,
  toDOMNode,
  toPath,
  undo,
} from 'platejs';
import { type InkTool, inkMark, inkRemove } from 'platejs/ink';
import {
  InkPlugin,
  inkSetDigitizedMode,
  inkSetFingerDraws,
  inkSetTool,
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
  Marker,
  MarkerContent,
  MarkerIcon,
} from '@/registry/components/editor/marker';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { PromptEditor } from '@/registry/components/editor/prompt-editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';

import {
  InkSteerChatKit,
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

const REDLINE =
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:me-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-[3px] [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-rose-500/10! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:px-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-700! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-rose-500/80 dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-300! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-[3px] [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-emerald-500/12! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:px-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-800! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:no-underline! dark:[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-300!';
const COMMENT_SURFACE =
  'cursor-crosshair select-none [&_[data-ink-hover-card]]:hidden!';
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

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const targetsKey = (ts: readonly InkSteerTarget[]) =>
  ts.map((t) => `${t.label}:${t.markIds.join(',')}`).join('|');

const commentAt = (
  editor: PlateEditor,
  surface: HTMLElement,
  target: EventTarget | null
): { blockId: string; section: InkSteerSectionKey } | null => {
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

  return el && blockId && section ? { blockId, section } : null;
};

type SectionHighlight = Readonly<{
  height: number;
  left: number;
  section: InkSteerSectionKey;
  selected: boolean;
  top: number;
  width: number;
}>;

const sectionRectOf = (
  editor: PlateEditor,
  surface: HTMLElement,
  section: InkSteerSectionKey
) => {
  const blockIds = Object.entries(SECTION_OF_BLOCK)
    .filter(([, s]) => s === section)
    .map(([id]) => id);
  const sRect = surface.getBoundingClientRect();
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];

  for (const id of blockIds) {
    const entry = nodesById(editor, id);
    const dom = entry ? toDOMNode(editor, entry.node) : null;
    const target =
      section === 'card' && dom
        ? (dom.querySelector<HTMLElement>('[data-slot="ink-steer-card"]') ??
          dom)
        : dom;

    if (!target) continue;
    const r = target.getBoundingClientRect();

    left = Math.min(left, r.left - sRect.left);
    top = Math.min(top, r.top - sRect.top);
    right = Math.max(right, r.right - sRect.left);
    bottom = Math.max(bottom, r.bottom - sRect.top);
  }

  if (!Number.isFinite(left)) return null;
  const padX = section === 'card' ? 6 : 8;
  const padY = section === 'card' ? 6 : 5;

  return {
    height: bottom - top + padY * 2,
    left: left - padX,
    top: top - padY,
    width: right - left + padX * 2,
  };
};

function TargetChip({
  onClear,
  target,
}: {
  onClear?: () => void;
  target: InkSteerTarget;
}) {
  const isComment = target.markIds.length === 0;

  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border bg-background ps-1.5 text-xs font-medium whitespace-nowrap',
        onClear ? 'pe-0.5' : 'pe-2'
      )}
      data-gesture={target.gesture}
      data-slot="ink-steer-target"
    >
      {isComment ? (
        <MessageSquareIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
      ) : target.gesture === 'circle' ? (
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
                className="h-11 w-auto max-w-40 rounded-md border bg-background p-1 dark:bg-white/5 dark:[&_path]:stroke-red-400"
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
          'flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-3 py-2.5 shadow-2xs',
          undone && 'opacity-70'
        )}
        data-slot={count > 0 ? 'ink-steer-receipt' : undefined}
        data-state={p.status ?? 'pending'}
      >
        <p
          className={cn(
            'min-w-0 flex-1 text-sm leading-snug',
            undone && 'line-through decoration-muted-foreground/60'
          )}
        >
          {outcome.summary}
        </p>
        {count > 0 && p.status && (
          <span
            className={cn(
              'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-xs font-medium capitalize',
              p.status === 'accepted'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'bg-muted/60 text-muted-foreground'
            )}
            data-slot="ink-steer-turn-status"
          >
            {p.status === 'accepted' && <CheckIcon className="size-3" />}
            {p.status}
          </span>
        )}
      </div>
    </>
  );
}

function InkSteerChat({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });
  const tool: InkTool | null = useViewStore(InkPlugin, (s) => s.tool);

  const [scrollEl, setScrollEl] = React.useState<HTMLDivElement | null>(null);
  const [surface, setSurface] = React.useState<HTMLDivElement | null>(null);
  const streamRef = React.useRef<HTMLDivElement>(null);
  const composerRef = React.useRef<HTMLFormElement>(null);

  const [mode, setMode] = React.useState<CanvasMode>('draw');
  const [turns, setTurns] = React.useState<InkSteerTurn[]>([]);
  const [commentTargets, setCommentTargets] = React.useState<
    readonly InkSteerTarget[]
  >([]);
  const [hoveredSection, setHoveredSection] =
    React.useState<InkSteerSectionKey | null>(null);
  const [highlights, setHighlights] = React.useState<
    readonly SectionHighlight[]
  >([]);
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [scrollFades, setScrollFades] = React.useState({
    bottom: false,
    top: false,
  });

  const inkTargets = useEditorSelector(classifyInkSteerMarks, {
    equalityFn: (a, b) => targetsKey(a) === targetsKey(b),
  });
  const targets = React.useMemo(
    () => [
      ...inkTargets,
      ...commentTargets.filter(
        (c) => !inkTargets.some((t) => t.section === c.section)
      ),
    ],
    [commentTargets, inkTargets]
  );
  const canSteer = targets.length > 0 || note.trim() !== '';
  const pendingCount = useEditorSelector(countPendingSteer);
  const undoIds = new Set(
    useEditorSelector((cur) =>
      historySnapshot(cur)
        .undos.map((e) => (e.id ? String(e.id) : ''))
        .join(',')
    )
      .split(',')
      .filter(Boolean)
      .map(Number)
  );

  const activeMode: CanvasMode =
    mode === 'draw' && tool === null ? 'select' : mode;
  const lastOutcome = turns.at(-1)?.outcome;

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

  const clearMarks = (ids: readonly string[]) => {
    if (ids.length > 0) {
      editor.update((tx) => inkRemove(tx, ids));
    }
  };

  const clearTarget = (target: InkSteerTarget) => {
    if (target.markIds.length > 0) {
      clearMarks(target.markIds);
    }
    setCommentTargets((cur) =>
      cur.filter((item) => item.section !== target.section)
    );
  };

  const clearAllTargets = () => {
    clearMarks(inkTargets.flatMap((t) => t.markIds));
    setCommentTargets([]);
  };

  const setCanvasMode = (next: CanvasMode) => {
    setMode(next);
    if (next !== 'comment') setHoveredSection(null);
    inkSetTool(editor, next === 'draw' ? STEER_PEN : null);
  };

  const selectedSections = React.useMemo(
    () => new Set(commentTargets.map((t) => t.section)),
    [commentTargets]
  );
  const highlightSections = React.useMemo(
    () => [
      ...new Set([
        ...selectedSections,
        ...(activeMode === 'comment' && hoveredSection ? [hoveredSection] : []),
      ]),
    ],
    [activeMode, hoveredSection, selectedSections]
  );

  React.useEffect(() => {
    if (!surface || highlightSections.length === 0) return undefined;

    const ro = new ResizeObserver(() => {
      setHighlights(
        highlightSections.flatMap((section) => {
          const rect = sectionRectOf(editor, surface, section);

          return rect
            ? [{ ...rect, section, selected: selectedSections.has(section) }]
            : [];
        })
      );
    });

    ro.observe(surface);

    return () => ro.disconnect();
  }, [
    editor,
    highlightSections,
    pendingCount,
    selectedSections,
    surface,
    turns.length,
  ]);

  const scrollToEditedBlock = (blockId: string | undefined) => {
    if (!scrollEl) return;
    const scrollerRect = scrollEl.getBoundingClientRect();

    if (
      surface &&
      surface.getBoundingClientRect().height <= scrollerRect.height - 24
    ) {
      const top =
        scrollEl.scrollTop +
        (surface.getBoundingClientRect().top - scrollerRect.top) -
        12;

      scrollEl.scrollTo({ behavior: 'smooth', top: Math.max(0, top) });
      return;
    }

    const entry = blockId ? nodesById(editor, blockId) : null;
    const domNode = entry ? toDOMNode(editor, entry.node) : null;
    const el = domNode ?? surface;

    if (!el) return;
    const targetTop =
      scrollEl.scrollTop +
      (el.getBoundingClientRect().top - scrollerRect.top) -
      4;

    scrollEl.scrollTo({
      behavior: 'smooth',
      top: Math.max(0, targetTop),
    });
  };

  const steer = async () => {
    const sent = targets;
    const text = note.trim();

    if (busy || (sent.length === 0 && text === '')) return;
    const preview = buildInkPreviewSvg(
      [...new Set(sent.flatMap((t) => t.markIds))]
        .map((id) => inkMark(editor, id))
        .filter((m) => m !== undefined)
    );

    setBusy(true);
    setCommentTargets([]);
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

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (outcome.editedBlockIds.length > 0) {
            scrollToEditedBlock(outcome.editedBlockIds[0]);
          } else {
            streamRef.current?.lastElementChild?.scrollIntoView({
              behavior: 'smooth',
              block: 'nearest',
            });
          }
        });
      });
    } finally {
      setBusy(false);
    }
  };

  React.useEffect(() => {
    const form = composerRef.current;

    if (!form || !scrollEl) return undefined;
    let prevHeight = form.getBoundingClientRect().height;
    const ro = new ResizeObserver(() => {
      const nextHeight = form.getBoundingClientRect().height;
      const delta = nextHeight - prevHeight;

      prevHeight = nextHeight;
      if (delta <= 0) return;
      const distFromBottom =
        scrollEl.scrollHeight - scrollEl.clientHeight - scrollEl.scrollTop;

      if (distFromBottom <= delta + 32) {
        scrollEl.scrollTop += delta;
      }
    });

    ro.observe(form);

    return () => ro.disconnect();
  }, [scrollEl]);

  const syncScrollFades = React.useCallback((el: HTMLDivElement) => {
    const top = el.scrollTop > 2;
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop > 4;

    setScrollFades((cur) =>
      cur.top === top && cur.bottom === bottom ? cur : { bottom, top }
    );
  }, []);

  React.useEffect(() => {
    if (!scrollEl) return undefined;
    const onScroll = () => syncScrollFades(scrollEl);
    const ro = new ResizeObserver(onScroll);

    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    ro.observe(scrollEl);

    return () => {
      scrollEl.removeEventListener('scroll', onScroll);
      ro.disconnect();
    };
  }, [scrollEl, syncScrollFades]);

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
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!scrollEl) return;
        scrollEl.scrollTo({
          behavior: 'smooth',
          top: scrollEl.scrollHeight,
        });
      });
    });
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-slot="ink-steer-chat"
    >
      <header className="shrink-0 border-b bg-background/95">
        <div className="flex flex-wrap items-center justify-between sm:grid sm:h-11 sm:grid-cols-[1fr_auto_1fr] sm:items-center sm:px-4">
          <div className="flex h-10 min-w-0 items-center gap-1.5 ps-3 sm:h-auto sm:justify-self-start sm:ps-0">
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

          <div className="order-3 flex h-10 w-full items-center justify-center border-t px-3 sm:order-2 sm:h-auto sm:w-auto sm:justify-self-center sm:border-t-0 sm:px-0">
            <div className="relative inline-flex items-center">
              <div
                aria-label="Canvas mode"
                className="inline-flex h-8 items-center rounded-full border bg-muted/60 p-0.5"
                data-slot="ink-steer-mode-pill"
                role="group"
              >
                {MODES.map(([Icon, id, label, slot]) => (
                  <button
                    key={id}
                    aria-label={label}
                    aria-pressed={activeMode === id}
                    className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
                    data-slot={slot}
                    type="button"
                    onClick={() => setCanvasMode(id)}
                  >
                    <Icon
                      className={cn(
                        'size-3',
                        id === 'draw' && 'text-red-600 dark:text-red-400'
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
                  className="absolute top-1/2 left-full ms-1.5 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-full border bg-muted/60 text-muted-foreground hover:text-foreground aria-pressed:border-foreground/20 aria-pressed:bg-foreground aria-pressed:text-background"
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
          </div>

          <div className="order-2 flex h-10 items-center pe-3 sm:order-3 sm:h-auto sm:justify-self-end sm:pe-0">
            <button
              aria-label="Reset conversation"
              className={ICON_BTN}
              type="button"
              onClick={onReset}
            >
              <RotateCcwIcon className="size-3.5" />
            </button>
          </div>
        </div>
      </header>

      <div className="relative min-h-0 flex-1">
        <div
          className="h-full overflow-x-hidden overflow-y-auto overscroll-contain"
          ref={setScrollEl}
        >
          <div
            className="mx-auto flex max-w-3xl flex-col gap-3 px-3 pt-3 pb-7 sm:px-5"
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
                    className="max-w-60 shrink-0 truncate font-normal text-muted-foreground sm:max-w-none"
                    data-slot="ink-steer-hint"
                  >
                    · {MODE_HINT[activeMode]}
                  </span>
                )}
              </span>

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
                  setCommentTargets((cur) =>
                    cur.some((item) => item.section === hit.section)
                      ? cur
                      : [
                          ...cur,
                          {
                            blockIds: [hit.blockId],
                            gesture: 'mark',
                            label: `Comment · ${SECTION_LABELS[hit.section]}`,
                            markIds: [],
                            section: hit.section,
                          },
                        ]
                  );
                  composerRef.current
                    ?.querySelector<HTMLElement>('[contenteditable="true"]')
                    ?.focus({ preventScroll: true });
                }}
                onPointerLeave={() => setHoveredSection(null)}
                onPointerMove={(e) => {
                  if (activeMode !== 'comment' || !surface) return;
                  const hit = commentAt(editor, surface, e.target);

                  setHoveredSection(hit?.section ?? null);
                }}
              >
                {highlightSections.length > 0 &&
                  highlights
                    .filter((h) => highlightSections.includes(h.section))
                    .map((h) => (
                      <div
                        key={h.section}
                        aria-hidden
                        className={cn(
                          'pointer-events-none absolute z-10 rounded-lg border border-dashed',
                          h.selected
                            ? 'border-emerald-500/80 bg-emerald-500/[0.04]'
                            : 'border-emerald-500/60 bg-emerald-500/[0.025]'
                        )}
                        data-slot="ink-steer-section-highlight"
                        style={{
                          height: h.height,
                          left: h.left,
                          top: h.top,
                          width: h.width,
                        }}
                      />
                    ))}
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
              </div>
            </div>

            {turns.map((turn) => (
              <SteerTurn
                key={turn.id}
                status={
                  turn.resolution ??
                  (turn.undoEntryId !== null && !undoIds.has(turn.undoEntryId)
                    ? 'undone'
                    : undefined)
                }
                turn={turn}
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
        {scrollFades.top && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 z-10 h-5 bg-linear-to-b from-background to-transparent"
          />
        )}
        {scrollFades.bottom && (scrollFades.top || inkTargets.length === 0) && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-6 bg-linear-to-t from-background to-transparent"
          />
        )}
      </div>

      {pendingCount > 0 && (
        <div
          className="shrink-0 border-t bg-muted/40"
          data-slot="ink-steer-review"
        >
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-2 px-3 py-2 sm:px-5">
            <span className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">
              <span className="font-medium text-foreground">
                {plural(lastOutcome?.editedBlockIds.length ?? 0, 'scoped edit')}
              </span>
              <span className="max-sm:hidden">
                {' '}
                · {plural(lastOutcome?.untouchedSections ?? 0, 'section')}{' '}
                untouched
              </span>
            </span>
            <div className="flex shrink-0 items-center gap-1">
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
        </div>
      )}

      <form
        className="shrink-0 border-t bg-background/95 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        ref={composerRef}
        onSubmit={(e) => {
          e.preventDefault();
          void steer();
        }}
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-1.5 px-3 sm:px-5">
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
                    onClear={() => clearTarget(target)}
                  />
                ))}
              </div>
              <button
                aria-label="Clear targets"
                className="h-6 shrink-0 text-xs text-muted-foreground hover:text-foreground hover:underline"
                type="button"
                onClick={clearAllTargets}
              >
                Clear
                {inkTargets.length > 0 && (
                  <span className="max-sm:hidden"> ink</span>
                )}
              </button>
            </div>
          )}
          <InputGroup className="h-auto items-center rounded-xl">
            <PromptEditor
              aria-label="Steer note"
              className="max-h-24 min-h-10 overflow-y-auto py-2.5 pr-2 pl-3 text-sm pointer-coarse:text-base"
              placeholder={
                targets.length > 0
                  ? commentTargets.length === 1 && inkTargets.length === 0
                    ? `Comment on ${SECTION_LABELS[commentTargets[0].section]}, or tap Steer...`
                    : targets.length > 1 && commentTargets.length > 0
                      ? `Add a steer note for ${plural(targets.length, 'target')}, or tap Steer...`
                      : 'Add a steer note, or tap Steer...'
                  : activeMode === 'comment'
                    ? 'Click a section to comment, or type a steer note...'
                    : activeMode === 'select'
                      ? 'Switch to Draw or Comment, or type a steer note...'
                      : 'Draw on the plan or type a steer note...'
              }
              value={note}
              onChange={setNote}
            />
            <InputGroupAddon
              align="inline-end"
              className="py-1.5 pr-2 has-[>button]:mr-0"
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

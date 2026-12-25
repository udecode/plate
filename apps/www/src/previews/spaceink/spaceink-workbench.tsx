'use client';

import { cn } from 'cn';
import {
  BookOpenIcon,
  EraserIcon,
  HighlighterIcon,
  PanelRightOpenIcon,
  PenToolIcon,
  PlusIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import { valueGet, provide, slotFacet } from 'platejs';
import {
  type InkBox,
  type InkBrush,
  type InkPoint,
  type InkStroke,
  inkCopy,
  inkRemove,
  inkShownMarks,
  strokeToSvgPath,
} from 'platejs/ink';
import {
  InkContent,
  InkPlugin,
  inkMeasureAnchor,
  inkSetTool,
  inkSetFingerDraws,
} from 'platejs/ink/react';
import {
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  type RenderNodeWrapperProps,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
  useViewStore,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';

import * as M from './spaceink-model';

const SpaceInkCtx = React.createContext<{
  cards: readonly M.SpaceInkProgramCard[];
  clean: boolean;
  freshId: string | null;
  marginPx: number;
  marginTop: Readonly<Record<string, number>>;
  pockets: readonly M.SpaceInkPocketElementNode[];
} | null>(null);

const MINI =
  'inline-flex size-5 items-center justify-center rounded-full hover:bg-muted';
const ICON =
  'inline-flex size-8 items-center justify-center rounded-lg text-foreground/80 hover:bg-muted disabled:text-muted-foreground disabled:opacity-35';
const PILL =
  'inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium';
const BADGE =
  'inline-flex items-center gap-1 rounded-full bg-emerald-600/12 px-2 py-0.5 font-medium text-emerald-800 dark:text-emerald-200';
const IDLE = 'text-foreground/80 hover:bg-muted';
const PAPER = 'bg-[#FCFBF8] dark:bg-zinc-900';
const ENTER =
  'animate-in fade-in-0 slide-in-from-bottom-1 duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:animate-none';
const STAGE_CLS = {
  'allocated-row':
    'mt-2 mb-6 flex items-center gap-2 rounded-xl border bg-[#F5F1E8]/85 px-3 py-2 dark:bg-zinc-800/60',
  'bare-margin': 'px-1 py-0.5',
  'crossing-pill': 'rounded-xl border bg-card px-2 py-1 shadow-sm',
} as const;
const CUE_PILL_CLS =
  'absolute -top-2 right-0 z-20 rounded-full border bg-card px-2 py-0.5 shadow-sm';
const LAYOUT_LABEL = {
  'between-lines': 'Between lines',
  'between-words': 'Between words',
  wrapped: 'Wrap',
} as const;
const POCKET_CLS = {
  'between-lines': 'clear-both my-2.5 block w-full',
  'between-words': 'mx-1.5 inline-flex align-middle',
  wrapped: 'clear-right mt-1 mb-2 ml-3.5 inline-block sm:ml-4',
} as const;
const BRUSHES = [
  [
    'pen',
    'Pen',
    { color: M.PEN_COLOR, opacity: 1, size: 2.4 },
    'bg-foreground text-background',
    PenToolIcon,
  ],
  [
    'citation',
    'Cite',
    M.PROGRAM_HIGHLIGHTERS.citation,
    'bg-emerald-700 text-white',
    HighlighterIcon,
  ],
  [
    'claim',
    'Verify',
    M.PROGRAM_HIGHLIGHTERS.claim,
    'bg-orange-700 text-white',
    HighlighterIcon,
  ],
] as const;
const TARGET_CUE = {
  citation: [
    'Drag or tap a citation',
    'border-emerald-600/55 bg-emerald-500/8 hover:bg-emerald-500/20',
  ],
  claim: [
    'Drag or tap a claim',
    'border-orange-600/55 bg-orange-500/8 hover:bg-orange-500/20',
  ],
} as const;

const Btn = (p: React.ComponentProps<'button'>) => (
  <button type="button" {...p} />
);
const stopEv = (e: React.SyntheticEvent) => {
  e.preventDefault();
  e.stopPropagation();
};
const liveStroke = (points: readonly InkPoint[], id: string): InkStroke => ({
  color: M.PEN_COLOR,
  id,
  points,
  width: 2.4,
});
const reveal = (selector: string, block: ScrollLogicalPosition) => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  requestAnimationFrame(() =>
    requestAnimationFrame(() =>
      document
        .querySelector(selector)
        ?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block })
    )
  );
};
const pathsOf = (strokes: readonly InkStroke[], thumbnail = false) =>
  strokes.map((s) => (
    <path
      d={strokeToSvgPath(s.points)}
      fill="none"
      key={s.id}
      stroke={s.color}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={thumbnail ? 2 : s.width}
      vectorEffect={thumbnail ? 'non-scaling-stroke' : undefined}
    />
  ));
const svgPt = (e: React.PointerEvent<SVGSVGElement>): InkPoint => {
  const r = e.currentTarget.getBoundingClientRect();
  return {
    x: Math.max(4, e.clientX - r.left),
    y: Math.max(4, e.clientY - r.top),
  };
};
const pocketStyle = (n: M.SpaceInkPocketElementNode): React.CSSProperties =>
  n.layout === 'between-lines'
    ? { height: n.height, width: '100%' }
    : n.layout === 'wrapped'
      ? {
          float: 'right',
          height: n.height,
          maxWidth: 'min(100%, 276px)',
          width: `min(${n.width}px, 56%)`,
        }
      : { height: n.height, maxWidth: '100%', width: n.width };
function SpaceInkPocketElement(
  props: EditorElementProps<typeof M.BaseSpaceInkPocketPlugin>
) {
  const editor = useEditor();
  const ctx = React.useContext(SpaceInkCtx);
  const [draft, setDraft] = React.useState<readonly InkPoint[]>([]);
  const pts = React.useRef<InkPoint[]>([]);
  if (!ctx || !M.isSpaceInkPocket(props.element)) return null;
  const node = props.element;
  const idx = Math.max(
    1,
    ctx.pockets.findIndex((p) => p.pocketId === node.pocketId) + 1
  );
  const commit = () => {
    if (pts.current.length === 0) return;
    const strokes = [
      ...node.strokes,
      liveStroke(pts.current, `st-${Date.now()}`),
    ];
    pts.current = [];
    setDraft([]);
    M.updateSpaceInkPocket(editor, node.pocketId, {
      ...M.computePocketAutoGrow(node, strokes),
      strokes,
    });
  };
  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    stopEv(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    pts.current = [svgPt(e)];
    setDraft(pts.current);
  };
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const prev = pts.current.at(-1);
    if (!prev) return;
    stopEv(e);
    const pt = svgPt(e);
    if (Math.hypot(pt.x - prev.x, pt.y - prev.y) < 2.2) return;
    pts.current = [...pts.current, pt];
    setDraft(pts.current);
    const g = M.computePocketAutoGrow(node, [
      ...node.strokes,
      liveStroke(pts.current, 'd'),
    ]);
    if (g.width > node.width + 12 || g.height > node.height + 12) {
      M.updateSpaceInkPocket(editor, node.pocketId, g);
    }
  };
  const strokes =
    draft.length > 0 ? [...node.strokes, liveStroke(draft, 'd')] : node.strokes;
  const fresh = ctx.freshId === node.pocketId && strokes.length === 0;
  return (
    <EditorElement
      {...props}
      as="span"
      attributes={{
        ...props.attributes,
        contentEditable: false,
        'data-ink-ui': '',
        'data-pocket-fresh': fresh || undefined,
        'data-pocket-id': node.pocketId,
        'data-pocket-layout': node.layout,
        'data-pocket-state': ctx.clean ? 'rail' : 'inline',
      }}
      className={
        ctx.clean
          ? cn(
              'inline-flex align-baseline select-none',
              node.layout === 'wrapped' ? 'ml-1' : 'mx-1'
            )
          : cn('group/pocket relative select-none', POCKET_CLS[node.layout])
      }
      style={ctx.clean ? undefined : pocketStyle(node)}
    >
      {ctx.clean ? (
        <span
          className="inline-flex h-5 min-w-5 items-center justify-center rounded-full border bg-muted px-1 text-xs font-semibold tabular-nums"
          data-slot="spaceink-rail-marker"
        >
          {idx}
        </span>
      ) : (
        <span
          className={cn(
            'relative block size-full overflow-hidden rounded-xl border border-dashed transition-colors duration-200',
            fresh
              ? 'border-amber-600 bg-amber-500/15'
              : draft.length > 0
                ? 'border-amber-600/55 bg-[#F4EFE4]/85 dark:bg-amber-950/20'
                : 'border-stone-300/90 bg-[#F6F2E9]/70 dark:border-zinc-700/80 dark:bg-zinc-800/45'
          )}
          data-slot="spaceink-pocket-canvas"
        >
          <svg
            aria-label={`Draw in ${node.label}`}
            className="size-full cursor-crosshair touch-none"
            onPointerCancel={commit}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={commit}
            role="img"
          >
            {pathsOf(strokes)}
          </svg>
          {strokes.length === 0 && (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs font-medium text-stone-700 dark:text-zinc-300">
              Draw
            </span>
          )}
          <span
            className="pointer-events-auto absolute top-1 right-1 flex gap-0.5 rounded-full border bg-card/95 p-0.5 opacity-0 group-hover/pocket:opacity-100"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <Btn
              aria-label="Clear pocket"
              className={MINI}
              onClick={() =>
                M.updateSpaceInkPocket(editor, node.pocketId, { strokes: [] })
              }
            >
              <EraserIcon className="size-3" />
            </Btn>
            <Btn
              aria-label="Remove pocket"
              className={MINI}
              onClick={() => M.removeSpaceInkPocket(editor, node.pocketId)}
            >
              <Trash2Icon className="size-3" />
            </Btn>
          </span>
          {node.layout !== 'between-words' && (
            <span className="pointer-events-none absolute bottom-1 left-2 text-xs text-stone-600 tabular-nums dark:text-zinc-400">
              {idx} · {node.label}
            </span>
          )}
        </span>
      )}
      <span className="sr-only">{props.children}</span>
    </EditorElement>
  );
}

const noteInMargin = (n: { note: M.MarginNote; stage: M.MarginStage }) =>
  n.note.shortLabel ? n.stage === 'bare-margin' : n.stage !== 'allocated-row';
const cardInMargin = (px: number) => px >= 248;

function MarginNoteLabel({
  note,
  px,
  stage,
}: {
  note: M.MarginNote;
  px: number;
  stage: M.MarginStage;
}) {
  const isCue = note.shortLabel && stage === 'crossing-pill';
  const width =
    note.shortLabel || stage === 'allocated-row'
      ? undefined
      : Math.min(px - 22, 224);
  return (
    <div
      className={cn(
        'pointer-events-auto select-none',
        isCue ? CUE_PILL_CLS : STAGE_CLS[stage]
      )}
      contentEditable={false}
      data-ink-ui=""
      data-margin-note-id={note.id}
      data-margin-short={String(note.shortLabel)}
      data-margin-stage={stage}
      style={{ width }}
    >
      {stage === 'allocated-row' && (
        <span
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: note.color }}
        />
      )}
      <span
        className={cn(
          'block font-medium',
          note.shortLabel && !isCue
            ? 'text-[22px]'
            : stage === 'crossing-pill'
              ? 'text-[17px]'
              : 'text-[19px]',
          'leading-tight'
        )}
        style={{ color: note.color, fontFamily: M.HANDWRITING_FONT }}
      >
        {note.text}
      </span>
    </div>
  );
}

function ProgramCard({
  card,
  px,
}: {
  card: M.SpaceInkProgramCard;
  px: number;
}) {
  const editor = useEditor();
  const isCite = card.kind === 'citation';
  const inMargin = cardInMargin(px);
  const Icon = isCite ? BookOpenIcon : ShieldCheckIcon;
  return (
    <div
      className={cn(
        'pointer-events-auto relative z-[55] scroll-mb-28 rounded-xl border font-sans text-xs select-none',
        isCite
          ? 'border-emerald-700/20 bg-emerald-50/85 p-2.5 shadow-sm dark:bg-emerald-950/35'
          : 'border-orange-700/20 bg-[#FCF9F4]/95 p-2.5 shadow-sm dark:bg-zinc-900/95',
        !inMargin && 'mt-2 mb-6 px-3.5 py-2.5'
      )}
      contentEditable={false}
      data-ink-ui=""
      data-program-key={M.programCardKey(card)}
      data-program-kind={card.kind}
      data-program-placement={inMargin ? 'margin' : 'inline'}
      data-slot={isCite ? 'spaceink-source-card' : 'spaceink-factcheck-card'}
      style={{ width: inMargin ? Math.min(264, px - 24) : undefined }}
    >
      <div className="flex items-start justify-between gap-2">
        <span
          className={cn(
            'flex min-w-0 items-start gap-1.5 font-semibold',
            isCite
              ? 'text-emerald-900 dark:text-emerald-200'
              : 'text-orange-800 uppercase dark:text-orange-300'
          )}
        >
          <Icon className="mt-0.5 size-3.5 shrink-0" />
          <span className="leading-snug">
            {isCite ? card.title : 'Fact check'}
          </span>
        </span>
        <Btn
          aria-label="Dismiss card"
          className={MINI}
          onClick={() => inkRemove(editor, card.markIds)}
        >
          <XIcon className="size-3" />
        </Btn>
      </div>
      {isCite ? (
        <>
          <div className="mt-0.5 font-medium text-emerald-900/85 dark:text-emerald-300/85">
            {card.authors}
          </div>
          <p className="mt-1 leading-snug text-foreground/85">{card.summary}</p>
        </>
      ) : (
        <>
          <span className={cn(BADGE, 'mt-1 font-semibold')}>
            {card.verdict}
          </span>
          <div
            className={cn(
              'mt-1.5 grid gap-1 leading-snug',
              !inMargin && 'sm:grid-cols-2'
            )}
          >
            <div>
              <strong className="text-stone-600 dark:text-zinc-400">
                Holds up:
              </strong>{' '}
              {card.holdsUp}
            </div>
            <div>
              <strong className="text-stone-600 dark:text-zinc-400">
                Qualify:
              </strong>{' '}
              {card.qualify}
            </div>
          </div>
          <div className="mt-1.5 flex items-center gap-1.5 border-t pt-1.5">
            <span className="text-stone-600 dark:text-zinc-400">Source</span>
            <Btn
              className={cn(BADGE, 'hover:bg-emerald-600/20')}
              data-cite-source={card.sourceId}
              onClick={() => M.highlightCitationSource(editor, card.sourceId)}
            >
              <span className="size-1.5 rounded-full bg-emerald-600" />
              {card.sourceLabel}
            </Btn>
          </div>
        </>
      )}
    </div>
  );
}

function SpaceInkBlockSlot({ children, element }: RenderNodeWrapperProps) {
  const ctx = React.useContext(SpaceInkCtx);
  const blockId = typeof element.id === 'string' ? element.id : undefined;
  if (!ctx || !blockId) return <>{children}</>;
  const px = ctx.marginPx;
  const anchored = M.INITIAL_MARGIN_NOTES.filter(
    (n) => n.anchorBlockId === blockId
  );
  const blockCards = ctx.cards.filter((c) => c.blockId === blockId);
  if (anchored.length + blockCards.length === 0) return <>{children}</>;
  const notes = ctx.clean
    ? []
    : anchored.map((note) => ({
        note,
        stage: M.computeMarginStage(note, px),
      }));
  const cards = ctx.clean ? [] : blockCards;
  const marginNotes = notes.filter(noteInMargin);
  const inlineNotes = notes.filter((n) => !noteInMargin(n));
  const marginCards = cards.filter(() => cardInMargin(px));
  const top = ctx.marginTop[blockId] ?? 2;
  return (
    <div
      className={cn(
        'relative',
        inlineNotes.some((n) => n.note.shortLabel) && 'pt-6'
      )}
      data-spaceink-block={blockId}
    >
      {children}
      {inlineNotes.map((n) => (
        <MarginNoteLabel key={n.note.id} px={px} {...n} />
      ))}
      {cards
        .filter(() => !cardInMargin(px))
        .map((c) => (
          <ProgramCard card={c} key={M.programCardKey(c)} px={px} />
        ))}
      {marginNotes.length + marginCards.length > 0 && (
        <div
          className="pointer-events-none absolute left-[calc(100%+26px)] z-[55] flex flex-col items-start gap-2.5"
          contentEditable={false}
          data-slot="spaceink-margin-stack"
          style={{ top }}
        >
          {marginNotes.map((n) => (
            <MarginNoteLabel key={n.note.id} px={px} {...n} />
          ))}
          {marginCards.map((c) => (
            <ProgramCard card={c} key={M.programCardKey(c)} px={px} />
          ))}
        </div>
      )}
    </div>
  );
}

const railViewBox = (p: M.SpaceInkPocketElementNode) => {
  const pts = p.strokes.flatMap((s) => s.points);
  if (pts.length === 0) {
    return `0 0 ${Math.max(120, p.width)} ${Math.max(44, p.height)}`;
  }
  const xs = pts.map((q) => q.x);
  const ys = pts.map((q) => q.y);
  const pad = 14;
  const minX = Math.min(...xs) - pad;
  const minY = Math.min(...ys) - pad;
  return `${minX} ${minY} ${Math.max(80, Math.max(...xs) - minX + pad)} ${Math.max(36, Math.max(...ys) - minY + pad)}`;
};

function MarginRail({
  compact,
  pockets,
}: {
  compact: boolean;
  pockets: readonly M.SpaceInkPocketElementNode[];
}) {
  return (
    <aside
      aria-label="Margin rail"
      className={cn(
        'flex flex-col gap-2.5 bg-[#F7F4EC]/75 dark:bg-zinc-900/75',
        compact
          ? 'border-t px-4 pt-4 pb-28'
          : 'w-60 shrink-0 overflow-y-auto border-l px-3 py-5'
      )}
      data-ink-ui=""
      data-slot="spaceink-margin-rail"
    >
      <span className="text-xs font-semibold text-stone-600 uppercase dark:text-zinc-400">
        Margin rail ({pockets.length + M.INITIAL_MARGIN_NOTES.length})
      </span>
      {pockets.map((p, i) => (
        <div
          className={cn(
            'flex shrink-0 flex-col gap-1.5 rounded-xl border p-2.5 text-xs font-medium',
            PAPER
          )}
          data-rail-pocket-id={p.pocketId}
          key={p.pocketId}
        >
          {i + 1}. {p.label}
          <svg
            aria-hidden="true"
            className="h-14 w-full rounded-lg bg-[#F6F2E9]/70 dark:bg-zinc-800/50"
            preserveAspectRatio="xMidYMid meet"
            viewBox={railViewBox(p)}
          >
            {pathsOf(p.strokes, true)}
          </svg>
        </div>
      ))}
      <ul
        className={cn(
          'flex shrink-0 flex-col gap-2.5 rounded-xl border p-2.5',
          PAPER
        )}
      >
        {M.INITIAL_MARGIN_NOTES.map((n) => (
          <li
            className="flex flex-col gap-0.5"
            data-rail-note-id={n.id}
            key={n.id}
          >
            <span className="font-sans text-[11px] leading-snug text-stone-600 dark:text-zinc-400">
              &ldquo;{n.excerpt}&rdquo;
            </span>
            <span
              className="flex items-start gap-2 text-[17px] leading-tight font-medium"
              style={{ color: n.color, fontFamily: M.HANDWRITING_FONT }}
            >
              <span className="mt-2 size-1.5 shrink-0 rounded-full bg-current" />
              {n.text}
            </span>
          </li>
        ))}
      </ul>
    </aside>
  );
}

function ProgramTargets({
  kind,
  layoutKey,
  targets,
}: {
  kind: M.SpaceInkProgramCard['kind'];
  layoutKey: string;
  targets: readonly M.ProgramTarget[];
}) {
  const editor = useEditor();
  const hostRef = React.useRef<HTMLDivElement | null>(null);
  const [outlines, setOutlines] = React.useState<
    ReadonlyArray<{ boxes: readonly InkBox[]; id: string; text: string }>
  >([]);
  React.useEffect(() => {
    const page = hostRef.current?.parentElement;
    if (!page) return undefined;
    const ro = new ResizeObserver(() =>
      setOutlines(
        targets.map(({ blockId, id, text }) => ({
          boxes:
            inkMeasureAnchor(editor, {
              blockId,
              kind: 'text',
              occurrence: 0,
              text,
            })?.segmentBoxes ?? [],
          id,
          text,
        }))
      )
    );
    ro.observe(page);
    return () => ro.disconnect();
  }, [editor, layoutKey, targets]);
  const highlight = (id: string) =>
    kind === 'citation'
      ? M.highlightCitationSource(editor, id)
      : M.highlightClaimTarget(editor, id);
  return (
    <div data-ink-ui="" data-slot="spaceink-targets" ref={hostRef}>
      {outlines.map(({ boxes, id, text }) =>
        boxes.map((box, i) => (
          <Btn
            aria-hidden={i > 0 || undefined}
            aria-label={`Highlight ${text}`}
            className={cn(
              'absolute z-[52] cursor-pointer touch-none rounded-sm border border-dashed',
              TARGET_CUE[kind][1]
            )}
            data-program-target={id}
            key={`${id}:${box.left}:${box.top}`}
            onClick={(e) => {
              if (e.detail === 0) highlight(id);
            }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerUp={(e) => {
              if (e.button === 0) highlight(id);
            }}
            style={{
              height: box.height + 4,
              left: box.left - 2,
              top: box.top - 2,
              width: box.width + 4,
            }}
            tabIndex={i > 0 ? -1 : 0}
          />
        ))
      )}
    </div>
  );
}

function WidthHandle({
  col,
  left,
  maxCol,
  onChange,
}: {
  col: number;
  left: number;
  maxCol: number;
  onChange: React.Dispatch<React.SetStateAction<number>>;
}) {
  const drag = React.useRef<{ col: number; x: number } | null>(null);
  const clamp = (n: number) => Math.round(Math.min(maxCol, Math.max(340, n)));
  const end = () => {
    drag.current = null;
  };
  return (
    <div
      aria-label="Resize column"
      aria-valuemax={maxCol}
      aria-valuemin={340}
      aria-valuenow={col}
      className="group/col absolute inset-y-4 z-[55] flex w-6 -translate-x-1/2 cursor-ew-resize touch-none items-center justify-center outline-none"
      data-ink-ui=""
      data-slot="spaceink-width-handle"
      onKeyDown={(e) => {
        const d = e.key === 'ArrowRight' ? 28 : e.key === 'ArrowLeft' ? -28 : 0;
        if (d) {
          e.preventDefault();
          onChange((w) => clamp(w + d));
        }
      }}
      onPointerCancel={end}
      onPointerDown={(e) => {
        stopEv(e);
        e.currentTarget.focus();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { col, x: e.clientX };
      }}
      onPointerMove={(e) => {
        if (drag.current) {
          onChange(clamp(drag.current.col + e.clientX - drag.current.x));
        }
      }}
      onPointerUp={end}
      role="slider"
      style={{ left: left + col + 12 }}
      tabIndex={0}
    >
      <div className="h-full border-l border-dashed border-border/50 group-hover/col:border-amber-600/60" />
      <span
        aria-hidden="true"
        className="pointer-events-none sticky top-1/2 flex h-8 w-2.5 -translate-y-1/2 items-center justify-center rounded-full border bg-card opacity-0 transition-opacity duration-150 group-hover/col:opacity-100 group-focus-visible/col:opacity-100"
      >
        <span className="h-3.5 w-0.5 rounded-full bg-muted-foreground/50" />
      </span>
    </div>
  );
}

function PocketPicker({
  onOpenChange,
  onPick,
  open,
}: {
  onOpenChange: (open: boolean) => void;
  onPick: (layout: M.PocketLayout) => void;
  open: boolean;
}) {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const onKeyDown = React.useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    onOpenChange(false);
    triggerRef.current?.focus();
  });
  const onPointerDown = React.useEffectEvent((e: PointerEvent) => {
    if (!(e.target instanceof Node && rootRef.current?.contains(e.target))) {
      onOpenChange(false);
    }
  });
  React.useEffect(() => {
    if (!open) return undefined;
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open]);
  return (
    <div className="relative" ref={rootRef}>
      <Btn
        aria-expanded={open}
        aria-label="Add pocket"
        className={cn(PILL, IDLE, open && 'bg-muted')}
        data-slot="spaceink-add-pocket"
        onClick={() => onOpenChange(!open)}
        ref={triggerRef}
      >
        <PlusIcon className="size-3.5" />
        <span className="max-[380px]:hidden">Pocket</span>
      </Btn>
      {open && (
        <div
          aria-label="Pocket layout"
          className={cn(
            'absolute right-0 bottom-full mb-3.5 flex w-max origin-bottom-right flex-col rounded-xl border bg-card p-1 shadow-lg zoom-in-95',
            ENTER
          )}
          data-slot="spaceink-pocket-menu"
          role="group"
        >
          {(['wrapped', 'between-lines', 'between-words'] as const).map((k) => (
            <Btn
              className="rounded-lg px-3 py-1.5 text-left text-xs font-medium hover:bg-muted"
              data-insert-pocket={k}
              key={k}
              onClick={() => onPick(k)}
            >
              {LAYOUT_LABEL[k]}
            </Btn>
          ))}
        </div>
      )}
    </div>
  );
}

function SpaceInkDock({
  cue,
  onInsert,
  onProgram,
}: {
  cue: string | null;
  onInsert: (layout: M.PocketLayout) => void;
  onProgram: () => void;
}) {
  const editor = useEditor();
  const tool = useViewStore(InkPlugin, (s) => s.tool);
  const [picking, setPicking] = React.useState(false);
  const activeId =
    tool?.type === 'draw'
      ? (M.classifyProgramHighlight(tool.brush) ?? 'pen')
      : null;
  const setBrush = (brush: InkBrush | null) => {
    if (brush) inkSetFingerDraws(editor, true);
    inkSetTool(editor, brush ? { brush, type: 'draw' } : null);
  };
  return (
    <div
      className={cn(
        'relative z-40 flex shrink-0 flex-col items-center justify-center gap-1.5 px-3 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))]',
        'before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-6 before:bg-linear-to-t before:from-[#FCFBF8] before:to-transparent dark:before:from-zinc-900',
        PAPER
      )}
      data-ink-ui=""
    >
      <div className="relative flex max-w-full flex-col items-center gap-1.5 sm:flex-row">
        {cue && !picking && (
          <div
            className={cn(
              'rounded-full border bg-card px-2.5 py-1 text-xs font-medium whitespace-nowrap text-stone-600 shadow-2xs sm:absolute sm:top-1/2 sm:left-full sm:ml-2.5 sm:-translate-y-1/2 dark:text-zinc-400',
              ENTER
            )}
            data-slot="spaceink-cue"
            key={cue}
            role="status"
          >
            {cue}
          </div>
        )}
        <div
          aria-label="SpaceInk tools"
          className={cn(
            'flex max-w-full items-center gap-1 rounded-full border px-2 py-1.5 shadow-lg',
            PAPER
          )}
          data-slot="spaceink-dock"
          role="toolbar"
        >
          <Btn
            aria-pressed={!tool}
            className={cn(PILL, !tool ? 'bg-foreground text-background' : IDLE)}
            onClick={() => setBrush(null)}
          >
            Edit
          </Btn>
          {BRUSHES.map(([id, label, brush, activeCls, Icon]) => {
            const on = activeId === id;
            return (
              <Btn
                aria-pressed={on}
                className={cn(PILL, on ? activeCls : IDLE)}
                data-highlighter={id === 'pen' ? undefined : id}
                key={id}
                onClick={() => {
                  if (id !== 'pen') onProgram();
                  setBrush(on ? null : brush);
                }}
              >
                <Icon
                  className="size-3.5"
                  style={{ color: on ? undefined : brush.color }}
                />
                {label}
              </Btn>
            );
          })}
          <span className="mx-0.5 h-4 w-px bg-border" />
          <PocketPicker
            onOpenChange={setPicking}
            onPick={(layout) => {
              setPicking(false);
              setBrush(null);
              onInsert(layout);
            }}
            open={picking}
          />
        </div>
      </div>
    </div>
  );
}

const SPACEINK_PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  InkPlugin,
  provide(slotFacet, {
    component: (p: React.ComponentProps<typeof InkContent>) => (
      <InkContent
        {...p}
        className="[--ink-highlight-blend:multiply] dark:[--ink-highlight-blend:screen]"
      />
    ),
    name: 'wrapContent',
    pluginKey: InkPlugin.key,
  }),
  M.BaseSpaceInkPocketPlugin,
  nodeView({
    component: SpaceInkPocketElement,
    hydrate: 'eager',
    type: M.BaseSpaceInkPocketPlugin.key,
  }),
  provide(slotFacet, {
    component: {
      component: SpaceInkBlockSlot,
      match: ({ renderPath }: { readonly renderPath: readonly number[] }) =>
        renderPath.length === 1,
    },
    name: 'wrapNode',
    pluginKey: M.BaseSpaceInkPocketPlugin.key,
  }),
];

export function SpaceInkWorkbench({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: M.createInitialSpaceInkValue(),
    plugins: SPACEINK_PLUGINS,
    userId: 'reader',
  });
  return (
    <EditorRoot editor={editor}>
      <SpaceInkSurface onReset={onReset} />
    </EditorRoot>
  );
}

function SpaceInkSurface({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const { canUndo, undo } = useEditorHistory();
  const { pockets, shownMarks } = useEditorSelector(
    editor,
    (ed) => ({
      pockets: M.collectSpaceInkPockets(valueGet(ed)),
      shownMarks: inkShownMarks(ed),
    }),
    {
      equalityFn: (a, b) =>
        a.pockets.length === b.pockets.length &&
        a.shownMarks.length === b.shownMarks.length &&
        a.pockets.every((p, i) => p === b.pockets[i]) &&
        a.shownMarks.every((m, i) => m.id === b.shownMarks[i].id),
    }
  );
  const stageRef = React.useRef<HTMLDivElement | null>(null);
  const [stageW, setStageW] = React.useState(960);
  const [typoKey, setTypoKey] = React.useState<M.TypographyPreset>('editorial');
  const [colW, setColW] = React.useState<number>(
    M.TYPOGRAPHY_PRESETS.editorial[0]
  );
  const [clean, setClean] = React.useState(false);
  const [freshId, setFreshId] = React.useState<string | null>(null);
  const [marginTop, setMarginTop] = React.useState<
    Readonly<Record<string, number>>
  >({});
  const tool = useViewStore(InkPlugin, (s) => s.tool);

  React.useEffect(() => {
    const el = stageRef.current;
    const syncW = () => setStageW(el?.clientWidth || 960);
    syncW();
    const ro = el ? new ResizeObserver(syncW) : null;
    if (el && ro) ro.observe(el);
    let stop = false;
    let tries = 0;
    let raf = 0;
    const tick = () => {
      if (!stop && !M.seedSpaceInkMarks(editor) && tries < 12) {
        tries += 1;
        raf = requestAnimationFrame(tick);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      stop = true;
      cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [editor]);

  const cards = React.useMemo(
    () =>
      M.resolveSpaceInkProgramCards(shownMarks, (id: string) =>
        inkCopy(editor, id)
      ),
    [editor, shownMarks]
  );
  const seenCards = React.useRef<readonly string[]>([]);
  React.useEffect(() => {
    const keys = cards.map(M.programCardKey);
    const added = keys.find((k) => !seenCards.current.includes(k));
    seenCards.current = keys;
    if (added) reveal(`[data-program-key="${added}"]`, 'nearest');
  }, [cards]);
  React.useEffect(() => {
    if (!freshId) return undefined;
    reveal(`[data-pocket-id="${freshId}"]`, 'center');
    const timer = setTimeout(() => setFreshId(null), 2400);
    return () => clearTimeout(timer);
  }, [freshId]);
  const kind =
    tool?.type === 'draw' ? M.classifyProgramHighlight(tool.brush) : null;
  const targets = React.useMemo(
    () =>
      kind
        ? M.PROGRAM_TARGETS[kind].filter(
            (t) => !cards.some((c) => c.kind === kind && c.id === t.id)
          )
        : [],
    [cards, kind]
  );
  const insertPocket = (layout: M.PocketLayout) => {
    const stage = stageRef.current?.getBoundingClientRect();
    setClean(false);
    setFreshId(
      M.insertSpaceInkPocket(
        editor,
        layout,
        stage && M.proseBlockNearest(editor, stage.top + stage.height / 2)
      )
    );
  };

  const isMobile = stageW < 640;
  const paneW = Math.max(280, stageW - (clean && !isMobile ? 240 : 0));
  const usable = clean || isMobile ? paneW : Math.min(paneW, 1080);
  const presetCol = M.TYPOGRAPHY_PRESETS[typoKey][0];
  // Text plus a 300px note lane sits centered at the preset width, and the left
  // edge then holds still while the column is dragged.
  const lane = Math.max(28, Math.floor((usable - presetCol - 300) / 2));
  const maxCol = Math.max(300, usable - (clean ? 56 : lane + 40));
  const col = isMobile ? usable - 32 : Math.min(maxCol, Math.max(340, colW));
  const left = isMobile ? 16 : clean ? Math.floor((usable - col) / 2) : lane;
  const right = usable - left - col;
  const marginPx = isMobile ? 28 : Math.max(0, right - 12);

  React.useEffect(() => {
    const raf = requestAnimationFrame(() => M.reseedSpaceInkMarks(editor));
    return () => cancelAnimationFrame(raf);
  }, [clean, col, editor, isMobile, typoKey]);

  React.useLayoutEffect(() => {
    const root = stageRef.current;
    if (!root || clean || isMobile) {
      setMarginTop((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return undefined;
    }
    const firstGlyphBottom = (el: Element | null) => {
      if (!el) return null;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.textContent?.trim()) continue;
        const range = document.createRange();
        range.setStart(node, 0);
        range.setEnd(node, 1);
        const rect = range.getClientRects()[0];
        if (rect && rect.height > 0) return rect.bottom;
      }
      return null;
    };
    const syncMarginTop = () => {
      const stacks = root.querySelectorAll<HTMLDivElement>(
        '[data-slot="spaceink-margin-stack"]'
      );
      const next: Record<string, number> = {};
      let minNextBottom = -Infinity;
      for (const stack of stacks) {
        const block = stack.closest<HTMLElement>('[data-spaceink-block]');
        const id = block?.dataset.spaceinkBlock;
        if (!block || !id) continue;
        const blockRect = block.getBoundingClientRect();
        const stackRect = stack.getBoundingClientRect();
        const proseBottom = firstGlyphBottom(
          block.querySelector('[data-editor-node="text"]')
        );
        const noteBottom = firstGlyphBottom(
          stack.querySelector('[data-margin-note-id] span:last-child')
        );
        const baselineBias =
          typoKey === 'compact' ? 5 : typoKey === 'editorial' ? 3 : 2;
        const baseTop =
          proseBottom !== null && noteBottom !== null
            ? Math.round(
                proseBottom -
                  blockRect.top -
                  (noteBottom - stackRect.top) +
                  baselineBias
              )
            : 2;
        const naturalAbsTop = blockRect.top + baseTop;
        const push = Math.max(0, Math.ceil(minNextBottom - naturalAbsTop));
        next[id] = baseTop + push;
        minNextBottom = naturalAbsTop + push + stack.offsetHeight + 12;
      }
      setMarginTop((prev) => {
        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(next);
        if (
          prevKeys.length === nextKeys.length &&
          nextKeys.every((k) => prev[k] === next[k])
        ) {
          return prev;
        }
        return next;
      });
    };
    syncMarginTop();
    const ro = new ResizeObserver(syncMarginTop);
    for (const stack of root.querySelectorAll(
      '[data-slot="spaceink-margin-stack"]'
    )) {
      ro.observe(stack);
    }
    return () => ro.disconnect();
  }, [cards, clean, col, isMobile, pockets, typoKey]);

  const ctx = React.useMemo(
    () => ({
      cards,
      clean,
      freshId,
      marginPx,
      marginTop,
      pockets,
    }),
    [cards, clean, freshId, marginPx, marginTop, pockets]
  );
  const [, font, , lh, px] = M.TYPOGRAPHY_PRESETS[typoKey];
  const rail = clean && <MarginRail compact={isMobile} pockets={pockets} />;

  return (
    <SpaceInkCtx.Provider value={ctx}>
      <div
        className="flex h-full min-h-0 flex-col bg-[#F5F2EB] text-stone-900 dark:bg-zinc-950 dark:text-zinc-100"
        data-margin-stage-summary={M.computeMarginStage(
          M.INITIAL_MARGIN_NOTES[1],
          marginPx
        )}
        data-slot="spaceink-demo"
      >
        <header
          className={cn(
            'flex h-11 shrink-0 items-center justify-between gap-1.5 border-b px-2.5 sm:px-4',
            PAPER
          )}
        >
          <div className="inline-flex rounded-lg bg-muted/80 p-0.5">
            {(['compact', 'editorial', 'reader'] as const).map((k) => (
              <Btn
                aria-pressed={typoKey === k}
                className={cn(
                  'rounded-md px-2 py-1 text-xs font-medium sm:px-2.5',
                  typoKey === k
                    ? 'bg-card text-foreground shadow-2xs'
                    : 'text-stone-600 dark:text-zinc-400'
                )}
                data-typography={k}
                key={k}
                onClick={() => {
                  setTypoKey(k);
                  setColW(M.TYPOGRAPHY_PRESETS[k][0]);
                }}
              >
                {M.TYPOGRAPHY_PRESETS[k][2]}
              </Btn>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <Btn
              aria-pressed={clean}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium whitespace-nowrap',
                clean
                  ? 'border-transparent bg-foreground text-background'
                  : 'bg-card hover:bg-muted'
              )}
              data-slot="spaceink-clean-toggle"
              onClick={() => {
                if (kind) inkSetTool(editor, null);
                setClean((v) => !v);
              }}
            >
              <PanelRightOpenIcon
                className={cn('size-3.5 shrink-0', clean && 'rotate-180')}
              />
              <span>
                Clean<span className="max-[420px]:hidden"> reading</span>
              </span>
            </Btn>
            <Btn
              aria-label="Undo"
              className={ICON}
              disabled={!canUndo}
              onClick={() => undo()}
            >
              <Undo2Icon className="size-3.5" />
            </Btn>
            <Btn aria-label="Reset draft" className={ICON} onClick={onReset}>
              <RotateCcwIcon className="size-3.5" />
            </Btn>
          </div>
        </header>
        <div
          className="relative flex min-h-0 flex-1 overflow-hidden"
          ref={stageRef}
        >
          <EditorFrame
            className={cn(
              'relative flex min-h-0 min-w-0 flex-1 flex-col',
              PAPER
            )}
          >
            <EditorContainer className="bg-transparent">
              <div className="relative mx-auto" style={{ width: usable }}>
                <Editor
                  aria-label="Editable SpaceInk essay"
                  className={cn(
                    'pt-8 outline-none sm:pt-10',
                    clean && isMobile ? 'pb-10' : 'pb-28',
                    '[&_.editor-paragraph]:mb-4 [&_h2]:mt-0 [&_h2]:mb-1.5 [&_h2]:text-[1.55em] [&_h2]:leading-tight [&_h2]:font-semibold [&>div:nth-child(2)]:mb-6 [&>div:nth-child(2)]:font-sans [&>div:nth-child(2)]:text-xs [&>div:nth-child(2)]:text-stone-600 dark:[&>div:nth-child(2)]:text-zinc-400'
                  )}
                  style={{
                    fontFamily: font,
                    fontSize: `${px}px`,
                    lineHeight: lh,
                    paddingLeft: left,
                    paddingRight: right,
                  }}
                  variant="none"
                />
                {kind && targets.length > 0 && (
                  <ProgramTargets
                    key={kind}
                    kind={kind}
                    layoutKey={`${typoKey}:${left}:${col}`}
                    targets={targets}
                  />
                )}
                {!isMobile && !clean && (
                  <WidthHandle
                    col={col}
                    left={left}
                    maxCol={maxCol}
                    onChange={setColW}
                  />
                )}
              </div>
              {isMobile && rail}
            </EditorContainer>
            <SpaceInkDock
              cue={
                kind &&
                !cards.some((c) => c.kind === kind) &&
                targets.length > 0
                  ? TARGET_CUE[kind][0]
                  : null
              }
              onInsert={insertPocket}
              onProgram={() => setClean(false)}
            />
          </EditorFrame>
          {!isMobile && rail}
        </div>
      </div>
    </SpaceInkCtx.Provider>
  );
}

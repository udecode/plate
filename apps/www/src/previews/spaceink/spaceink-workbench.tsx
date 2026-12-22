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
import {
  type InkBrush,
  type InkPoint,
  type InkStroke,
  strokeToSvgPath,
} from 'platejs/ink';
import { InkContent, InkPlugin } from 'platejs/ink/react';
import {
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  type RenderNodeWrapperProps,
  toReactPlugin,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
  useViewStore,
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
  marginPx: number;
  pockets: readonly M.SpaceInkPocketElementNode[];
} | null>(null);

const MINI =
  'inline-flex size-5 items-center justify-center rounded-full hover:bg-muted';
const ICON =
  'inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted disabled:opacity-35';
const PILL =
  'inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium';
const BADGE =
  'inline-flex items-center gap-1 rounded-full bg-emerald-600/12 px-2 py-0.5 font-medium text-emerald-800 dark:text-emerald-200';
const IDLE = 'text-foreground/80 hover:bg-muted';
const PAPER = 'bg-[#FCFBF8] dark:bg-zinc-900';
const STAGE_CLS = {
  'allocated-row':
    'mt-2 mb-3 flex items-center gap-2 rounded-xl border bg-[#F5F1E8]/85 px-3 py-2 dark:bg-zinc-800/60',
  'bare-margin': 'absolute z-20 px-1 py-0.5',
  'crossing-pill':
    'absolute z-20 rounded-xl border bg-card/85 px-2.5 py-1.5 shadow-sm backdrop-blur-md',
} as const;
const LAYOUT_LABEL = {
  'between-lines': 'Lines',
  'between-words': 'Words',
  wrapped: 'Wrap',
} as const;
const POCKET_CLS = {
  'between-lines': 'my-2.5 block w-full',
  'between-words': 'mx-1.5 inline-flex align-middle',
  wrapped: 'mt-1 mb-2 ml-3.5 inline-block sm:ml-4',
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
    'bg-orange-600 text-white',
    HighlighterIcon,
  ],
] as const;

const Btn = (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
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
const pathsOf = (strokes: readonly InkStroke[], scale = 1) =>
  strokes.map((s) => (
    <path
      d={strokeToSvgPath(s.points)}
      fill="none"
      key={s.id}
      stroke={s.color}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={s.width * scale}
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
const noteStyle = (
  n: M.MarginNote,
  stage: M.MarginStage,
  px: number
): React.CSSProperties => {
  if (stage === 'allocated-row') return {};
  const w = n.shortLabel
    ? undefined
    : stage === 'bare-margin'
      ? Math.max(88, Math.min(px - 28, n.minMarginWidth - 4))
      : 168;
  if (stage === 'bare-margin') {
    return { left: 'calc(100% + 26px)', top: 2, width: w };
  }
  // A short cue sits in the gap above its paragraph, clear of the first line.
  return n.shortLabel
    ? { right: px >= 44 ? -Math.min(36, px - 6) : -4, top: -14 }
    : { right: -Math.max(12, Math.min(96, px - 8)), top: 2, width: w };
};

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
  return (
    <EditorElement
      {...props}
      as="span"
      attributes={{
        ...props.attributes,
        contentEditable: false,
        'data-ink-ui': '',
        'data-pocket-id': node.pocketId,
        'data-pocket-layout': node.layout,
        'data-pocket-state': ctx.clean ? 'rail' : 'inline',
      }}
      className={
        ctx.clean
          ? 'mx-0.5 inline-flex align-baseline select-none'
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
            'relative block size-full overflow-hidden rounded-xl border border-dashed',
            draft.length > 0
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
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">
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
            <span className="pointer-events-none absolute bottom-1 left-2 text-xs text-muted-foreground/80 tabular-nums">
              {idx} · {node.label}
            </span>
          )}
        </span>
      )}
      <span className="sr-only">{props.children}</span>
    </EditorElement>
  );
}

function ProgramCard({
  card,
  px,
  top,
}: {
  card: M.SpaceInkProgramCard;
  px: number;
  top: number;
}) {
  const editor = useEditor();
  const isCite = card.kind === 'citation';
  const inMargin = !isCite && px >= 248;
  const Icon = isCite ? BookOpenIcon : ShieldCheckIcon;
  const shell = isCite
    ? 'relative mt-2 mb-3.5 border-emerald-700/20 bg-emerald-50/75 px-3.5 py-2.5 dark:bg-emerald-950/35'
    : cn(
        'border-orange-700/20 bg-[#FCF9F4]/95 p-3 shadow-sm dark:bg-zinc-900/95',
        inMargin ? 'absolute' : 'relative mt-2 mb-3.5'
      );
  return (
    <div
      className={cn(
        'z-[55] rounded-xl border font-sans text-xs select-none',
        shell
      )}
      contentEditable={false}
      data-ink-ui=""
      data-program-kind={card.kind}
      data-program-placement={inMargin ? 'margin' : 'inline'}
      data-slot={isCite ? 'spaceink-source-card' : 'spaceink-factcheck-card'}
      style={
        inMargin
          ? { left: 'calc(100% + 22px)', top, width: Math.min(264, px - 24) }
          : undefined
      }
    >
      <div className="flex items-start justify-between gap-2">
        <span
          className={cn(
            'flex min-w-0 items-center gap-1.5 font-semibold',
            isCite
              ? 'text-emerald-900 dark:text-emerald-200'
              : 'text-orange-800 uppercase dark:text-orange-300'
          )}
        >
          <Icon className="size-3.5 shrink-0" />
          <span className="truncate">{isCite ? card.title : 'Fact check'}</span>
        </span>
        <Btn
          aria-label="Dismiss card"
          className={MINI}
          onClick={() => editor.plugin(InkPlugin).update.remove(card.markIds)}
        >
          <XIcon className="size-3" />
        </Btn>
      </div>
      {isCite ? (
        <>
          <div className="mt-0.5 font-medium text-emerald-800/80 dark:text-emerald-300/80">
            {card.authors}
          </div>
          <p className="mt-1 text-foreground/80">{card.summary}</p>
        </>
      ) : (
        <>
          <span className={cn(BADGE, 'mt-1 font-semibold')}>
            {card.verdict}
          </span>
          <div
            className={cn(
              'mt-2 grid gap-1.5 leading-snug',
              !inMargin && 'sm:grid-cols-2'
            )}
          >
            <div>
              <strong className="text-muted-foreground">Holds up:</strong>{' '}
              {card.holdsUp}
            </div>
            <div>
              <strong className="text-muted-foreground">Qualify:</strong>{' '}
              {card.qualify}
            </div>
          </div>
          <div className="mt-2 flex items-center gap-1.5 border-t pt-1.5">
            <span className="text-muted-foreground">Source</span>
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
  const notes = blockId
    ? M.INITIAL_MARGIN_NOTES.filter((n) => n.anchorBlockId === blockId)
    : [];
  const cards =
    blockId && ctx ? ctx.cards.filter((c) => c.blockId === blockId) : [];
  if (!ctx || (notes.length === 0 && cards.length === 0)) {
    return <>{children}</>;
  }
  const hasLong = notes.some(
    (n) =>
      !n.shortLabel && M.computeMarginStage(n, ctx.marginPx) === 'bare-margin'
  );
  return (
    <div className="relative" data-spaceink-block={blockId}>
      {children}
      {!ctx.clean &&
        notes.map((n) => {
          const stage = M.computeMarginStage(n, ctx.marginPx);
          return (
            <div
              className={cn(
                'pointer-events-auto select-none',
                STAGE_CLS[stage],
                stage === 'crossing-pill' && n.shortLabel && 'px-2 py-0'
              )}
              contentEditable={false}
              data-ink-ui=""
              data-margin-note-id={n.id}
              data-margin-short={String(n.shortLabel)}
              data-margin-stage={stage}
              key={n.id}
              style={noteStyle(n, stage, ctx.marginPx)}
            >
              {stage === 'allocated-row' && (
                <span
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: n.color }}
                />
              )}
              <span
                className="block leading-[1.25] font-medium"
                style={{
                  color: n.color,
                  fontFamily: M.HANDWRITING_FONT,
                  fontSize: !n.shortLabel
                    ? '19px'
                    : stage === 'crossing-pill'
                      ? '17px'
                      : '22px',
                }}
              >
                {n.text}
              </span>
            </div>
          );
        })}
      {!ctx.clean &&
        cards.map((c) => (
          <ProgramCard
            card={c}
            key={`${c.kind}:${c.id}`}
            px={ctx.marginPx}
            top={hasLong ? 92 : notes.length > 0 ? 34 : 2}
          />
        ))}
    </div>
  );
}

function MarginRail({
  compact,
  onRestore,
  pockets,
}: {
  compact: boolean;
  onRestore: () => void;
  pockets: readonly M.SpaceInkPocketElementNode[];
}) {
  if (pockets.length === 0) return null;
  return (
    <aside
      aria-label="Margin rail"
      className={cn(
        'flex flex-col gap-2.5 bg-[#F7F4EC]/75 dark:bg-zinc-900/75',
        compact ? 'border-t px-4 py-4' : 'w-56 shrink-0 border-l px-3.5 py-5'
      )}
      data-ink-ui=""
      data-slot="spaceink-margin-rail"
    >
      <div className="flex items-center justify-between text-xs">
        <span className="font-semibold text-muted-foreground uppercase">
          Margin rail ({pockets.length})
        </span>
        <Btn
          className="rounded-full bg-muted px-2 py-0.5 font-medium"
          onClick={onRestore}
        >
          Restore
        </Btn>
      </div>
      {pockets.map((p, i) => (
        <div
          className={cn('flex flex-col gap-1.5 rounded-xl border p-2.5', PAPER)}
          data-rail-pocket-id={p.pocketId}
          key={p.pocketId}
        >
          <div className="flex items-center justify-between text-xs font-medium">
            <span>
              {i + 1}. {p.label}
            </span>
            <span className="text-muted-foreground">
              {LAYOUT_LABEL[p.layout]}
            </span>
          </div>
          <svg
            aria-hidden="true"
            className="h-14 w-full rounded-lg bg-[#F6F2E9]/70 dark:bg-zinc-800/50"
            preserveAspectRatio="xMidYMid meet"
            viewBox={`0 0 ${Math.max(120, p.width)} ${Math.max(44, p.height)}`}
          >
            {pathsOf(p.strokes, 1.1)}
          </svg>
        </div>
      ))}
    </aside>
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
      <div className="h-full border-l border-dashed border-border group-hover/col:border-amber-600/60" />
      <span className="pointer-events-none sticky top-1/2 flex h-8 w-2.5 -translate-y-1/2 items-center justify-center rounded-full border bg-card">
        <span className="h-3.5 w-0.5 rounded-full bg-muted-foreground/50" />
      </span>
    </div>
  );
}

function SpaceInkDock({
  clean,
  setClean,
}: {
  clean: boolean;
  setClean: (v: boolean) => void;
}) {
  const editor = useEditor();
  const tool = useViewStore(InkPlugin, (s) => s.tool);
  const [tray, setTray] = React.useState(false);
  const activeId =
    tool?.type === 'draw'
      ? (M.classifyProgramHighlight(tool.brush) ?? 'pen')
      : null;
  const setBrush = (brush: InkBrush | null) => {
    const ink = editor.plugin(InkPlugin);
    if (brush) ink.api.setFingerDraws(true);
    ink.api.setTool(brush ? { brush, type: 'draw' } : null);
  };
  return (
    <div
      className={cn(
        'relative z-40 flex shrink-0 justify-center px-3 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))]',
        'before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-6 before:bg-linear-to-t before:from-[#FCFBF8] before:to-transparent dark:before:from-zinc-900',
        PAPER
      )}
      data-ink-ui=""
    >
      <div
        aria-label="SpaceInk tools"
        className={cn(
          'flex max-w-full items-center gap-1 rounded-full border px-2 py-1.5 shadow-lg',
          PAPER
        )}
        data-slot="spaceink-dock"
        role="toolbar"
      >
        {tray ? (
          <>
            <span className="px-1.5 text-xs text-muted-foreground">Part:</span>
            {(['wrapped', 'between-lines', 'between-words'] as const).map(
              (k) => (
                <Btn
                  className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium hover:bg-amber-600 hover:text-white"
                  data-insert-pocket={k}
                  key={k}
                  onClick={() => {
                    if (clean) setClean(false);
                    setBrush(null);
                    M.insertSpaceInkPocket(editor, k);
                    setTray(false);
                  }}
                >
                  {LAYOUT_LABEL[k]}
                </Btn>
              )
            )}
            <Btn className={cn(PILL, IDLE)} onClick={() => setTray(false)}>
              Done
            </Btn>
          </>
        ) : (
          <>
            <Btn
              aria-pressed={!tool}
              className={cn(
                PILL,
                !tool ? 'bg-foreground text-background' : IDLE
              )}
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
                  onClick={() => setBrush(on ? null : brush)}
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
            <Btn
              className={cn(PILL, IDLE)}
              data-slot="spaceink-add-pocket"
              onClick={() => setTray(true)}
            >
              <PlusIcon className="size-3.5" />
              <span className="max-[400px]:hidden">Pocket</span>
            </Btn>
          </>
        )}
      </div>
    </div>
  );
}

const SPACEINK_PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  InkPlugin.configure({
    slots: {
      wrapContent: (p) => (
        <InkContent
          {...p}
          className="[--ink-highlight-blend:multiply] dark:[--ink-highlight-blend:screen]"
        />
      ),
    },
  }),
  toReactPlugin(M.BaseSpaceInkPocketPlugin).configure({
    component: SpaceInkPocketElement,
    slots: {
      wrapNode: {
        component: SpaceInkBlockSlot,
        match: ({ renderPath }) => renderPath.length === 1,
      },
    },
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
      pockets: M.collectSpaceInkPockets(ed.read.value()),
      shownMarks: ed.plugin(InkPlugin).read.shownMarks(),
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
      M.resolveSpaceInkProgramCards(
        shownMarks,
        editor.plugin(InkPlugin).read.copy
      ),
    [editor, shownMarks]
  );
  const isMobile = stageW < 640;
  const usable = Math.max(
    280,
    Math.min(stageW - (clean && !isMobile ? 224 : 0), 900)
  );
  const maxCol = Math.max(300, Math.min(790, usable - (isMobile ? 32 : 76)));
  const col = isMobile ? usable - 32 : Math.min(maxCol, Math.max(340, colW));
  const left = isMobile
    ? 16
    : Math.max(28, Math.min(68, Math.floor((usable - col) * 0.22)));
  const right = isMobile ? 16 : Math.max(24, usable - left - col);
  const marginPx = isMobile ? 28 : Math.max(0, right - 12);
  const ctx = React.useMemo(
    () => ({ cards, clean, marginPx, pockets }),
    [cards, clean, marginPx, pockets]
  );
  const [, font, , lh, px] = M.TYPOGRAPHY_PRESETS[typoKey];
  const rail = clean && (
    <MarginRail
      compact={isMobile}
      onRestore={() => setClean(false)}
      pockets={pockets}
    />
  );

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
                    : 'text-muted-foreground'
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
                  ? 'border-amber-600/50 bg-amber-500/15 text-amber-950 dark:text-amber-200'
                  : 'bg-card hover:bg-muted'
              )}
              data-slot="spaceink-clean-toggle"
              onClick={() => setClean((v) => !v)}
            >
              <PanelRightOpenIcon
                className={cn('size-3.5 shrink-0', clean && 'rotate-180')}
              />
              <span>{clean ? 'Inline' : 'Clean'}</span>
              {!clean && <span className="max-[420px]:hidden">reading</span>}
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
                  className="pt-8 pb-10 outline-none sm:pt-10 [&_.editor-paragraph]:mb-4 [&_h2]:mt-0 [&_h2]:mb-1.5 [&_h2]:text-[1.55em] [&_h2]:leading-tight [&_h2]:font-semibold [&>div:nth-child(2)]:mb-6 [&>div:nth-child(2)]:font-sans [&>div:nth-child(2)]:text-xs [&>div:nth-child(2)]:text-muted-foreground"
                  style={{
                    fontFamily: font,
                    fontSize: `${px}px`,
                    lineHeight: lh,
                    paddingLeft: left,
                    paddingRight: right,
                  }}
                  variant="none"
                />
                {!isMobile && (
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
          </EditorFrame>
          {!isMobile && rail}
        </div>
        <SpaceInkDock clean={clean} setClean={setClean} />
      </div>
    </SpaceInkCtx.Provider>
  );
}

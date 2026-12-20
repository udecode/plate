'use client';

import { cn } from 'cn';
import {
  ArrowDownToLineIcon,
  CheckIcon,
  FileTextIcon,
  LayoutDashboardIcon,
  MousePointer2Icon,
  MoveUpRightIcon,
  RotateCcwIcon,
  ScanIcon,
  StickyNoteIcon,
  Undo2Icon,
  XIcon,
  ZapIcon,
} from 'lucide-react';
import {
  BoardArrowPlugin,
  BoardFramePlugin,
  BoardNotePlugin,
  BoardPlugin,
  BoardShape,
  BoardSurface,
  useBoardActions,
  useBoardView,
} from 'platejs/board/react';
import {
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  HeadingPlugin,
  ParagraphPlugin,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  BoardArrowElement,
  boardMessages,
  BoardShapeKit,
} from '@/registry/components/editor/board';
import {
  ARROW_HEAD,
  BOARD_COLORS,
  dashArray,
  paint,
  SHAPE_HEADINGS,
  STROKE_WIDTHS,
  TEXT_SIZES,
  tint,
} from '@/registry/components/editor/board-styles';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { HeadingElement } from '@/registry/components/editor/heading';
import { LiveBlockKit } from '@/registry/components/editor/live-block';
import { liveBlockDocStateSet } from '@/registry/components/editor/live-block-schema';
import { ParagraphElement } from '@/registry/components/editor/paragraph';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import * as eng from './doc-canvas-morph-engine';
import * as proto from './doc-canvas-morph-protocol';
import { DocCanvasMorphSurfacePanel } from './doc-canvas-morph-surface';
import {
  DocCanvasMorphWireDrawer,
  type WireEntry,
} from './doc-canvas-morph-wire-drawer';

type MorphMode = 'board' | 'doc';
const PROMOTE_ITEM = 'spec-proration';
const QUOTE_KEYS = ['tier', 'seats', 'annual'] as const;
const PRESS =
  'transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]';
const FLOAT_BAR =
  'flex items-center gap-1 rounded-full border bg-background/95 p-1 backdrop-blur-md';
const DEMO_USERS = {
  [eng.MORPH_AGENT_ID]: { id: eng.MORPH_AGENT_ID, name: 'AG-UI Surface' },
  you: { id: 'you', name: 'You' },
};
const TRACKED_COLORS =
  '[&_[data-editor-authored-kind~=insert]]:[--suggestion-fg:var(--color-emerald-700)]! [&_[data-editor-authored-kind~=insert]]:[--suggestion-bg:color-mix(in_oklab,var(--color-emerald-500)_16%,transparent)]! [&_[data-editor-authored-kind~=insert]]:[--suggestion-hover:color-mix(in_oklab,var(--color-emerald-500)_24%,transparent)]! [&_[data-editor-authored-kind~=delete]]:[--suggestion-fg:var(--color-rose-700)]! [&_[data-editor-authored-kind~=delete]]:[--suggestion-bg:color-mix(in_oklab,var(--color-rose-500)_12%,transparent)]! [&_[data-editor-authored-kind~=delete]]:[--suggestion-hover:color-mix(in_oklab,var(--color-rose-500)_20%,transparent)]! dark:[&_[data-editor-authored-kind~=insert]]:[--suggestion-fg:var(--color-emerald-300)]! dark:[&_[data-editor-authored-kind~=delete]]:[--suggestion-fg:var(--color-rose-300)]!';
const PENDING_LIVE_BLOCK_CLS =
  '[&_[data-slot=live-block][data-state=pending]]:pointer-events-auto! [&_[data-slot=live-block][data-state=pending]]:cursor-not-allowed [&_[data-slot=live-block][data-state=pending]]:opacity-100! [&_[data-slot=live-block][data-state=pending]_*]:pointer-events-none! [&_[data-slot=live-block][data-state=pending]_button:disabled]:opacity-100! [&_[data-slot=live-block][data-state=pending]_[role=switch]:disabled]:opacity-100!';
const MORPH_KEYFRAMES =
  '@keyframes morph-panel-in{from{opacity:0;transform:translateX(16px)}}@keyframes morph-panel-up{from{opacity:0;transform:translateY(16px)}}';
const BOARD_MSGS = {
  ...boardMessages,
  instructions:
    'Launch spec board. Drag a card into another lane, then fold it back into the doc.',
  label: 'Checkout v2 launch board',
};
const BOARD_CLS = cn(
  '@container relative rounded-xl border bg-muted/30 bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px]',
  BOARD_COLORS
);
const DOCK_TOOLS = [
  [MousePointer2Icon, 'Select', 'select'],
  [StickyNoteIcon, 'Note', 'note'],
  [MoveUpRightIcon, 'Arrow', 'arrow'],
] as const;
const DOC_CLS =
  'mx-auto max-w-3xl px-5 pt-4 pb-20 text-base sm:px-10 sm:pt-4 [&_h1]:text-2xl [&_h1]:tracking-tight sm:[&_h1]:text-3xl';
const BOARD_EDITOR_CLS =
  'h-full p-2 sm:p-3 [&_[data-editor-node=element]:not([data-morph-board],[data-morph-board]_*)]:hidden';
const LANE_META: Record<
  eng.MorphLaneId,
  { badge: string; dot: string; label: string }
> = {
  'lane-harden': {
    badge: 'bg-blue-500/12 text-blue-700 dark:text-blue-300',
    dot: 'bg-blue-500',
    label: 'Hardening',
  },
  'lane-next': {
    badge: 'bg-orange-500/12 text-orange-700 dark:text-orange-300',
    dot: 'bg-orange-500',
    label: 'Blocked / Next',
  },
  'lane-ship': {
    badge: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    dot: 'bg-emerald-500',
    label: 'Ship Now',
  },
};
const ITEM_META: Record<string, { owner: string; target: string }> = {
  'spec-audit': { owner: '@sam', target: 'May 19' },
  'spec-failover': { owner: '@priya', target: 'May 18' },
  'spec-proration': { owner: '@maya', target: 'May 22' },
  'spec-stripe': { owner: '@maya', target: 'May 14' },
  'spec-webhook': { owner: '@devon', target: 'May 15' },
};
const ITEM_META_BY_TITLE: Record<string, { owner: string; target: string }> = {
  'Annual seat proration': ITEM_META['spec-proration'],
  'Billing audit log': ITEM_META['spec-audit'],
  'Signed webhook sync': ITEM_META['spec-webhook'],
  'Stripe Checkout sessions': ITEM_META['spec-stripe'],
  'Webhook retry failover': ITEM_META['spec-failover'],
};

const LANE_FILL: Record<eng.MorphLaneId, string> = {
  'lane-harden': 'blue',
  'lane-next': 'orange',
  'lane-ship': 'green',
};

const MorphContext = React.createContext<{
  arrowRoutes: Record<string, eng.MorphArrowRoute>;
  canPromote: boolean;
  frameCounts: Record<string, number>;
  laneByShapeId: Record<string, eng.MorphLaneId>;
  laneCounts: Record<eng.MorphLaneId, number>;
  mode: MorphMode;
  movedShapeIds: ReadonlySet<string>;
  onPromote: () => void;
  pendingItemIds: ReadonlySet<string>;
  specItemById: Record<string, { laneId: eng.MorphLaneId; title: string }>;
}>({
  arrowRoutes: {},
  canPromote: false,
  frameCounts: {},
  laneByShapeId: {},
  laneCounts: { 'lane-harden': 0, 'lane-next': 0, 'lane-ship': 0 },
  mode: 'doc',
  movedShapeIds: new Set(),
  onPromote: () => {},
  pendingItemIds: new Set(),
  specItemById: {},
});

const Pill = ({ className, ...props }: React.ComponentProps<typeof Button>) => (
  <Button
    className={cn('h-7 gap-1.5 rounded-full px-2.5 text-xs', className)}
    size="sm"
    type="button"
    {...props}
  />
);

const HEADER_CTA_CLS = 'min-w-[144px] justify-center px-3';

const FoldBtn = ({
  className,
  count,
  onClick,
}: {
  className?: string;
  count: number;
  onClick: () => void;
}) => (
  <Pill
    className={cn(
      HEADER_CTA_CLS,
      PRESS,
      'bg-emerald-600 text-white hover:bg-emerald-600/90',
      className
    )}
    onClick={onClick}
  >
    <ArrowDownToLineIcon className="size-3.5" />
    <span>Fold to Doc</span>
    <span className="rounded-full bg-amber-400/95 px-1.5 text-xs font-semibold text-amber-950 tabular-nums">
      {count}
    </span>
  </Pill>
);

function MorphBoardDock() {
  const { canPromote, onPromote } = React.useContext(MorphContext);
  const tool = useBoardView((v) => v.tool);
  const { fit, setTool } = useBoardActions();

  React.useEffect(() => {
    const board = document.querySelector('[data-morph-board]');
    if (!board) return undefined;
    let raf = 0;
    const scheduleFit = () => {
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(() => fit());
    };
    const ro = new ResizeObserver(scheduleFit);
    ro.observe(board);
    scheduleFit();
    return () => {
      ro.disconnect();
      window.cancelAnimationFrame(raf);
    };
  }, [fit]);

  return (
    <Toolbar
      aria-label="Board tools"
      className={cn(
        FLOAT_BAR,
        'absolute bottom-3 left-1/2 z-20 max-w-[calc(100%-1.5rem)] -translate-x-1/2 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_8px_24px_rgba(0,0,0,0.1)]'
      )}
    >
      {DOCK_TOOLS.map(([Icon, label, value]) => (
        <ToolbarButton
          key={value}
          aria-label={`${label} tool`}
          className="size-8 rounded-full p-0"
          pressed={tool === value}
          tooltip={label}
          onClick={() => setTool(value)}
        >
          <Icon className="size-4" />
        </ToolbarButton>
      ))}
      <span className="mx-0.5 h-5 w-px bg-border" />
      <Pill
        className={cn('h-8 gap-1.5 px-3', PRESS)}
        disabled={!canPromote}
        variant={canPromote ? 'default' : 'outline'}
        onClick={onPromote}
      >
        <ZapIcon
          className={cn(
            'size-3.5',
            canPromote ? 'text-amber-400' : 'text-amber-500'
          )}
        />
        Promote proration
      </Pill>
      <ToolbarButton
        aria-label="Fit board to view"
        className="size-8 rounded-full p-0"
        tooltip="Fit to view"
        onClick={fit}
      >
        <ScanIcon className="size-4" />
      </ToolbarButton>
    </Toolbar>
  );
}

const MORPH_BOARD_DOCK = <MorphBoardDock />;

function MorphBoardArrowElement(
  props: EditorElementProps<typeof BoardArrowPlugin>
) {
  const { arrowRoutes } = React.useContext(MorphContext);
  const route =
    typeof props.element.shapeId === 'string'
      ? arrowRoutes[props.element.shapeId]
      : undefined;
  if (!route) return <BoardArrowElement {...props} />;
  if (route.resolved) {
    return (
      <EditorElement {...props} className="hidden">
        {props.children}
      </EditorElement>
    );
  }

  const { element } = props;
  const width = Math.max(1.5, STROKE_WIDTHS[element.strokeWidth] ?? 1.5);
  const hitWidth = Math.max(14, width + 10);

  return (
    <BoardShape
      {...props}
      className="text-foreground/70 [&[data-board-cursor]_[data-board-arrow-halo]]:inline [&[data-selected]_[data-board-arrow-halo]]:inline"
      style={{ fontSize: TEXT_SIZES[element.textSize] ?? TEXT_SIZES.s }}
    >
      <div className="absolute top-0 [left:0]" contentEditable={false}>
        <svg
          aria-hidden
          className="pointer-events-none overflow-visible"
          height={1}
          width={1}
        >
          <path
            d={route.path}
            fill="none"
            pointerEvents="stroke"
            stroke="transparent"
            strokeWidth={hitWidth}
          />
          <path
            className="hidden stroke-ring/50"
            d={route.path}
            data-board-arrow-halo=""
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={width + 8}
          />
          <g
            data-board-ink=""
            opacity={element.opacity}
            style={{
              color: element.strokeColor
                ? paint(element.strokeColor)
                : 'currentColor',
            }}
          >
            <path
              d={route.path}
              fill="none"
              stroke="var(--background)"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={width + 6}
            />
            <path
              d={route.path}
              data-board-arrow-path=""
              fill="none"
              stroke="currentColor"
              strokeDasharray={dashArray(element.dash, width)}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={width}
            />
            <g
              transform={`translate(${route.end.x} ${route.end.y}) rotate(${route.endAngle})`}
            >
              <polygon fill="currentColor" points={ARROW_HEAD} />
            </g>
          </g>
        </svg>
      </div>
      <div
        className="min-w-4 rounded-md border border-border/60 px-1.5 py-0.5 text-center text-xs leading-snug font-medium whitespace-nowrap text-foreground/80 shadow-2xs has-[[data-editor-string]]:bg-background/95"
        data-board-arrow-label=""
        style={{
          left: route.label.x,
          opacity: element.opacity,
          position: 'absolute',
          top: route.label.y,
          translate: '-50% -50%',
        }}
      >
        {props.children}
      </div>
    </BoardShape>
  );
}

const FRAME_DOT_BY_ID: Record<string, string> = {
  'frame-harden': 'bg-blue-500',
  'frame-next': 'bg-orange-500',
  'frame-ship': 'bg-emerald-500',
};

function MorphBoardFrameElement(
  props: EditorElementProps<typeof BoardFramePlugin>
) {
  const { frameCounts } = React.useContext(MorphContext);
  const hand = useBoardView((view) => view.tool === 'hand');
  const shapeId =
    typeof props.element.shapeId === 'string' ? props.element.shapeId : '';
  const isEmpty = shapeId in frameCounts && frameCounts[shapeId] === 0;
  const dotCls = FRAME_DOT_BY_ID[shapeId];

  return (
    <BoardShape
      {...props}
      className="rounded-xl border border-border bg-background/75 data-[editor-authored-change]:border-dashed data-[editor-authored-change]:border-[color:var(--suggestion-fg,var(--editor-primary,_var(--primary)))] data-selected:border-ring"
    >
      <div
        className={cn(
          'absolute bottom-full [left:0] flex max-w-full items-center gap-1.5 pb-1.5 text-sm font-medium text-foreground/80 select-none',
          !hand && 'cursor-default'
        )}
        contentEditable={false}
        data-board-frame-name=""
      >
        {dotCls && (
          <span
            aria-hidden="true"
            className={cn('size-2 shrink-0 rounded-full', dotCls)}
          />
        )}
        <span className="truncate">{props.element.name || 'Frame'}</span>
      </div>
      {isEmpty && (
        <div
          className="pointer-events-none absolute inset-4 flex items-center justify-center rounded-lg border border-dashed border-border/80 bg-muted/20 px-4 text-center text-xs font-medium text-muted-foreground select-none"
          contentEditable={false}
        >
          Drop cards here
        </div>
      )}
      {props.children}
    </BoardShape>
  );
}

function MorphBoardElement(props: EditorElementProps<typeof BoardPlugin>) {
  const { mode } = React.useContext(MorphContext);
  return mode === 'doc' ? (
    <EditorElement {...props} className="hidden" data-morph-board-hidden="true">
      {props.children}
    </EditorElement>
  ) : (
    <BoardSurface
      {...props}
      attributes={{
        ...props.attributes,
        className: BOARD_CLS,
        'data-morph-board': 'true',
      }}
      height="100%"
      messages={BOARD_MSGS}
      toolbar={MORPH_BOARD_DOCK}
    />
  );
}

function MorphHeadingElement(props: EditorElementProps<typeof HeadingPlugin>) {
  const { laneCounts } = React.useContext(MorphContext);
  const id = typeof props.element.id === 'string' ? props.element.id : null;
  if (!id || !(id in LANE_META)) return <HeadingElement {...props} />;
  const laneId = id as eng.MorphLaneId;
  const meta = LANE_META[laneId];

  return (
    <EditorElement
      {...props}
      as="h2"
      className="mt-4 mb-1.5 flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground"
    >
      <span
        aria-hidden="true"
        className={cn('size-2 shrink-0 rounded-full', meta.dot)}
        contentEditable={false}
      />
      <span>{props.children}</span>
      <span
        className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums"
        contentEditable={false}
      >
        {laneCounts[laneId]}
      </span>
    </EditorElement>
  );
}

function MorphParagraphElement(
  props: EditorElementProps<typeof ParagraphPlugin>
) {
  const { pendingItemIds, specItemById } = React.useContext(MorphContext);
  const id = typeof props.element.id === 'string' ? props.element.id : null;
  if (id === 'spec-intro') {
    return (
      <EditorElement
        {...props}
        as="p"
        className="mt-1.5 mb-2.5 rounded-xl border border-border/70 bg-muted/35 px-4 py-2 text-sm leading-relaxed text-muted-foreground"
      >
        {props.children}
      </EditorElement>
    );
  }
  const specItem = id ? specItemById[id] : undefined;
  if (!specItem) return <ParagraphElement {...props} />;
  const meta = LANE_META[specItem.laneId];
  const itemMeta =
    (id ? ITEM_META[id] : undefined) ?? ITEM_META_BY_TITLE[specItem.title];
  const isBoardDiff = Boolean(id && pendingItemIds.has(id));

  return (
    <EditorElement
      {...props}
      as="div"
      className="my-1.5 scroll-mb-2 rounded-xl border border-border/70 bg-card px-3.5 py-2 shadow-2xs"
    >
      <div
        className="mb-1 flex flex-wrap items-center justify-between gap-2"
        contentEditable={false}
      >
        <div className="flex items-center gap-1.5">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium',
              meta.badge
            )}
          >
            <span
              aria-hidden="true"
              className={cn('size-1.5 rounded-full', meta.dot)}
            />
            {meta.label}
          </span>
          {isBoardDiff && (
            <span className="inline-flex items-center rounded-full border border-border/80 bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              Board
            </span>
          )}
        </div>
        {itemMeta && (
          <span className="flex items-center gap-1.5 font-mono text-xs text-muted-foreground tabular-nums">
            <span>{itemMeta.owner}</span>
            <span aria-hidden="true">·</span>
            <span>{itemMeta.target}</span>
          </span>
        )}
      </div>
      <div className="text-sm leading-relaxed text-foreground">
        {props.children}
      </div>
    </EditorElement>
  );
}

function MorphBoardNoteElement(
  props: EditorElementProps<typeof BoardNotePlugin>
) {
  const { laneByShapeId, movedShapeIds } = React.useContext(MorphContext);
  const { element } = props;
  const shapeId = typeof element.shapeId === 'string' ? element.shapeId : '';
  const laneId = shapeId ? laneByShapeId[shapeId] : undefined;
  const fill = laneId ? LANE_FILL[laneId] : element.fill;
  const isMoved = shapeId !== '' && movedShapeIds.has(shapeId);
  const itemMeta = shapeId.startsWith('card-')
    ? ITEM_META[shapeId.slice(5)]
    : undefined;

  return (
    <BoardShape
      {...props}
      className="rounded-md p-3 leading-snug data-[editor-authored-change]:outline-2 data-[editor-authored-change]:outline-[color:var(--suggestion-fg,var(--editor-primary,_var(--primary)))] data-[editor-authored-change]:outline-dashed data-selected:outline-2 data-selected:outline-ring"
      style={{ fontSize: TEXT_SIZES[element.textSize] ?? TEXT_SIZES.m }}
    >
      <div
        className={cn(
          'absolute inset-0 overflow-hidden rounded-md shadow-md',
          isMoved && 'ring-1 ring-emerald-600/45'
        )}
        contentEditable={false}
        data-board-note-paper=""
        style={{
          backgroundColor:
            !fill || fill === 'none' ? 'var(--background)' : tint(fill),
          opacity: element.opacity,
        }}
      >
        {isMoved && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 w-[3px] bg-emerald-600"
          />
        )}
      </div>
      <div
        className={cn('relative font-medium', SHAPE_HEADINGS)}
        style={{ opacity: element.opacity }}
      >
        {props.children}
      </div>
      {itemMeta && (
        <div
          className="pointer-events-none absolute right-3 bottom-2.5 left-3 flex items-center gap-1.5 font-mono text-[11px] text-foreground/55 tabular-nums select-none"
          contentEditable={false}
          style={{ opacity: element.opacity }}
        >
          <span>{itemMeta.owner}</span>
          <span aria-hidden="true">·</span>
          <span>{itemMeta.target}</span>
        </div>
      )}
    </BoardShape>
  );
}

const MORPH_PLUGINS = [
  ...BasicBlocksKit,
  ParagraphPlugin.configure({ component: MorphParagraphElement }),
  HeadingPlugin.configure({ component: MorphHeadingElement }),
  ...BasicMarksKit,
  ...SuggestionKit,
  ...LiveBlockKit,
  BoardPlugin.configure({ component: MorphBoardElement }),
  ...BoardShapeKit,
  BoardNotePlugin.configure({ component: MorphBoardNoteElement }),
  BoardFramePlugin.configure({ component: MorphBoardFrameElement }),
  BoardArrowPlugin.configure({ component: MorphBoardArrowElement }),
];

function ReviewBar() {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });
  const pending = useEditorSelector((c) => eng.countTrackedDiffs(c), {
    dependsOn: ['document', 'authored'],
  });
  const pendingSummary = useEditorSelector(
    (c) => eng.readPendingDocSummary(c),
    {
      dependsOn: ['document', 'authored'],
      equalityFn: (a, b) =>
        a.hasAgUi === b.hasAgUi && a.hasBoard === b.hasBoard,
    }
  );
  if (pending === 0) return null;
  const sourceLabel =
    pendingSummary.hasBoard && pendingSummary.hasAgUi
      ? 'Board + AG-UI'
      : pendingSummary.hasBoard
        ? 'Board'
        : 'AG-UI Surface';
  return (
    <div
      className="flex shrink-0 items-center justify-center border-t bg-background/95 px-3 py-2 backdrop-blur-xs motion-safe:animate-[morph-panel-up_220ms_cubic-bezier(0.23,1,0.32,1)]"
      data-slot="morph-review-bar"
    >
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        <span className="me-1 text-xs font-medium">
          Tracked diffs
          <span className="hidden text-muted-foreground sm:inline">
            {' '}
            · {sourceLabel}
          </span>
        </span>
        <Pill onClick={() => eng.acceptAllTrackedDiffs(editor)}>
          <CheckIcon className="size-3.5" />
          Accept all
        </Pill>
        <Pill
          variant="outline"
          onClick={() => eng.rejectAllTrackedDiffs(editor)}
        >
          <XIcon className="size-3.5" />
          Reject all
        </Pill>
        <Pill
          aria-label="Undo"
          className="size-7 px-0"
          disabled={!canUndo}
          variant="ghost"
          onClick={() => editor.api.history.undo()}
        >
          <Undo2Icon className="size-3.5" />
        </Pill>
      </div>
    </div>
  );
}

const sameQuote = (a: proto.LaunchQuoteState, b: proto.LaunchQuoteState) =>
  QUOTE_KEYS.every((k) => a[k] === b[k]);
const sameRoutes = (
  a: Record<string, eng.MorphArrowRoute>,
  b: Record<string, eng.MorphArrowRoute>
) => JSON.stringify(a) === JSON.stringify(b);
const sameSummary = (a: eng.SpatialEditSummary, b: eng.SpatialEditSummary) =>
  JSON.stringify([a.moves, a.textEdits, a.addedNotes, a.quoteDelta?.after]) ===
  JSON.stringify([b.moves, b.textEdits, b.addedNotes, b.quoteDelta?.after]);

function DocCanvasMorphSession({ onStartOver }: { onStartOver: () => void }) {
  const [initialValue] = React.useState(eng.createSeededDocCanvasMorphValue);
  const editor = useCreateEditor({
    initialValue,
    plugins: MORPH_PLUGINS,
    userId: 'you',
  });
  const [mode, setMode] = React.useState<MorphMode>('doc');
  const [baseline, setBaseline] = React.useState(() =>
    eng.captureBaseline(editor)
  );
  const [ag, setAg] = React.useState<{
    replay: proto.AgUiReplay;
    seq: number;
    started: boolean;
    wire: readonly WireEntry[];
  }>({
    replay: proto.EMPTY_AG_UI_REPLAY,
    seq: 0,
    started: false,
    wire: [],
  });
  const quoteRef = React.useRef(ag.replay.state.quote);
  const timerRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    quoteRef.current = ag.replay.state.quote;
  }, [ag.replay.state.quote]);
  React.useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    []
  );

  const emit = React.useCallback((event: proto.AgUiEvent) => {
    setAg((cur) => {
      const replay = proto.reduceAgUiEvent(cur.replay, event);
      const refusal =
        replay.blocked.length > cur.replay.blocked.length
          ? (replay.blocked.at(-1)?.reason ?? null)
          : null;
      const seq = cur.seq + 1;
      return {
        ...cur,
        replay,
        seq,
        wire: [...cur.wire.slice(-59), { event, id: seq, refusal }],
      };
    });
  }, []);

  React.useEffect(() => {
    let prevPending = eng.countTrackedDiffs(editor);
    let prevQuote = eng.readDocQuote(editor);
    return editor.subscribe(() => {
      const pending = eng.countTrackedDiffs(editor);
      if (prevPending > 0 && pending === 0) {
        setBaseline(eng.baselineFromDoc(editor));
      }
      prevPending = pending;
      const next = eng.readDocQuote(editor);
      const cur = quoteRef.current;
      if (!sameQuote(prevQuote, next) && !sameQuote(cur, next)) {
        const delta = QUOTE_KEYS.flatMap((k) =>
          cur[k] !== next[k]
            ? [{ op: 'replace' as const, path: `/quote/${k}`, value: next[k] }]
            : []
        );
        if (delta.length > 0) emit({ delta, type: 'STATE_DELTA' });
      }
      prevQuote = next;
    });
  }, [editor, emit]);

  const compiled = React.useMemo(
    () => proto.compileA2UiSurfaceToLiveBlockSpec(ag.replay.surface),
    [ag.replay.surface]
  );
  const docHasLiveBlock = useEditorSelector(
    editor,
    (c) => Boolean(c.read.nodes.byId(eng.MORPH_LIVE_BLOCK_ID)),
    { dependsOn: 'structure' }
  );
  const summary = useEditorSelector(
    editor,
    (c) =>
      eng.detectSpatialEdits(
        c,
        baseline,
        ag.replay.state.quote,
        eng.readDocQuote(c)
      ),
    {
      dependsOn: [
        'document',
        'authored',
        { id: eng.MORPH_LIVE_BLOCK_ID, recordSet: liveBlockDocStateSet.name },
      ],
      equalityFn: sameSummary,
    }
  );
  const canPromote = useEditorSelector(
    editor,
    (c) => eng.planPromotion(c, PROMOTE_ITEM) !== null,
    { dependsOn: 'document' }
  );
  const arrowRoutes = useEditorSelector(
    editor,
    (c) => eng.computeMorphArrowRoutes(c),
    { dependsOn: 'document', equalityFn: sameRoutes }
  );
  const frameCounts = useEditorSelector(
    editor,
    (c) => eng.countCardsByFrame(c),
    {
      dependsOn: 'document',
      equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    }
  );
  const laneByShapeId = useEditorSelector(
    editor,
    (c) => eng.readLaneByShapeId(c),
    {
      dependsOn: 'document',
      equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    }
  );
  const movedShapeIds = React.useMemo(
    () => new Set(summary.moves.map((m) => eng.shapeIdForItem(m.itemId))),
    [summary.moves]
  );
  const specItemById = useEditorSelector(
    editor,
    (c) =>
      Object.fromEntries(
        eng
          .readSpecModel(c)
          .items.map((it) => [it.id, { laneId: it.laneId, title: it.title }])
      ) as Record<string, { laneId: eng.MorphLaneId; title: string }>,
    {
      dependsOn: ['document', 'authored'],
      equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    }
  );
  const pendingDocSummary = useEditorSelector(
    editor,
    (c) => eng.readPendingDocSummary(c),
    {
      dependsOn: ['document', 'authored'],
      equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    }
  );
  const pendingItemIds = React.useMemo(
    () => new Set(pendingDocSummary.pendingItemIds),
    [pendingDocSummary.pendingItemIds]
  );
  const laneCounts = React.useMemo(() => {
    const counts: Record<eng.MorphLaneId, number> = {
      'lane-harden': 0,
      'lane-next': 0,
      'lane-ship': 0,
    };
    for (const item of Object.values(specItemById)) {
      counts[item.laneId] += 1;
    }
    return counts;
  }, [specItemById]);
  const foldCount =
    summary.totalCount +
    (compiled.spec && ag.replay.finished && !docHasLiveBlock ? 1 : 0);

  const streamA2Ui = () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    const events = proto.createLaunchReadinessAgUiStream({
      quote: ag.replay.state.quote,
    });
    setAg((cur) => ({
      ...cur,
      replay: { ...cur.replay, finished: false, surface: null },
      started: true,
    }));
    const step = (i: number) => {
      if (i >= events.length) {
        timerRef.current = null;
        return;
      }
      emit(events[i]);
      timerRef.current = window.setTimeout(() => step(i + 1), 140);
    };
    step(0);
  };

  const onDelta = React.useCallback(
    (delta: readonly proto.JsonPatchOperation[]) =>
      emit({ delta, type: 'STATE_DELTA' }),
    [emit]
  );
  const fold = React.useCallback(() => {
    const q = ag.replay.state.quote;
    const live = eng.detectSpatialEdits(
      editor,
      baseline,
      q,
      eng.readDocQuote(editor)
    );
    const needEmbed = Boolean(
      compiled.spec &&
      ag.replay.finished &&
      !editor.read.nodes.byId(eng.MORPH_LIVE_BLOCK_ID)
    );
    eng.foldSpatialEditsIntoDoc(
      editor,
      baseline,
      live,
      needEmbed || live.quoteDelta ? compiled.spec : null,
      q
    );
    setBaseline(eng.captureBaseline(editor));
    setMode('doc');
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const diffEl =
          document.querySelector(
            '[data-slot="doc-canvas-morph"] span[data-editor-authored-kind]'
          ) ??
          document.querySelector(
            '[data-slot="doc-canvas-morph"] [data-editor-authored-kind]'
          );
        const target =
          diffEl?.closest('[data-editor-node="element"]') ?? diffEl;
        target?.scrollIntoView({ behavior: 'instant', block: 'end' });
      });
    });
  }, [
    ag.replay.finished,
    ag.replay.state.quote,
    baseline,
    compiled.spec,
    editor,
  ]);
  const morph = () => {
    const dirty =
      summary.moves.length > 0 ||
      summary.textEdits.length > 0 ||
      summary.addedNotes.length > 0;
    if (eng.countTrackedDiffs(editor) === 0 && !dirty) {
      setBaseline(eng.projectDocToBoard(editor));
    }
    setMode('board');
  };
  const promote = React.useCallback(() => {
    eng.promoteItemToShipNow(editor, PROMOTE_ITEM);
  }, [editor]);
  const ctx = React.useMemo(
    () => ({
      arrowRoutes,
      canPromote,
      frameCounts,
      laneByShapeId,
      laneCounts,
      mode,
      movedShapeIds,
      onPromote: promote,
      pendingItemIds,
      specItemById,
    }),
    [
      arrowRoutes,
      canPromote,
      frameCounts,
      laneByShapeId,
      laneCounts,
      mode,
      movedShapeIds,
      pendingItemIds,
      promote,
      specItemById,
    ]
  );

  const hasPendingDiffs = useEditorSelector(
    editor,
    (c) => eng.countTrackedDiffs(c) > 0,
    { dependsOn: ['document', 'authored'] }
  );
  const surfacePanelOpen = ag.started && (mode === 'board' || !docHasLiveBlock);

  return (
    <MorphContext.Provider value={ctx}>
      <EditorRoot editor={editor}>
        <style>{MORPH_KEYFRAMES}</style>
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 backdrop-blur-xs sm:grid sm:grid-cols-[1fr_auto_1fr] sm:px-4">
          <span className="hidden min-w-0 items-center gap-1.5 truncate text-sm font-medium text-muted-foreground sm:inline-flex">
            <FileTextIcon className="size-4 shrink-0" />
            <span className="truncate">Checkout v2 Launch Spec</span>
          </span>
          <div className="flex min-w-0 items-center justify-center">
            {mode === 'doc' ? (
              <Pill
                className={cn(
                  HEADER_CTA_CLS,
                  PRESS,
                  hasPendingDiffs &&
                    'bg-background hover:border-foreground/25 hover:bg-background'
                )}
                variant={hasPendingDiffs ? 'outline' : 'default'}
                onClick={morph}
              >
                <LayoutDashboardIcon className="size-3.5" />
                <span>Morph to Board</span>
              </Pill>
            ) : foldCount === 0 ? (
              <Pill
                className={cn(
                  HEADER_CTA_CLS,
                  PRESS,
                  'bg-background hover:border-foreground/25 hover:bg-background'
                )}
                variant="outline"
                onClick={() => setMode('doc')}
              >
                <FileTextIcon className="size-3.5" />
                <span>Back to Doc</span>
              </Pill>
            ) : (
              <FoldBtn count={foldCount} onClick={fold} />
            )}
          </div>
          <div className="flex shrink-0 items-center justify-end gap-1">
            <Pill
              aria-pressed={surfacePanelOpen}
              className={cn(
                'hover:border-transparent',
                surfacePanelOpen &&
                  'border-transparent bg-accent text-accent-foreground'
              )}
              variant="outline"
              onClick={streamA2Ui}
            >
              <PlateAiIcon className="size-3.5" />
              <span className="sm:hidden">A2UI</span>
              <span className="hidden sm:inline">Stream A2UI</span>
            </Pill>
            <DocCanvasMorphWireDrawer
              entries={ag.wire}
              onPolicyCheck={() => emit(proto.createBlockedPolicyProbeEvent())}
            />
            <Pill
              aria-label="Start over"
              className="size-7 px-0 text-muted-foreground"
              variant="ghost"
              onClick={onStartOver}
            >
              <RotateCcwIcon className="size-3.5" />
            </Pill>
          </div>
        </header>
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <EditorFrame className="flex min-h-0 flex-1 flex-col">
            <EditorContainer
              className={cn(
                'min-h-0 flex-1 bg-background',
                mode === 'doc'
                  ? 'overflow-y-auto overscroll-contain'
                  : 'overflow-hidden'
              )}
            >
              <Editor
                aria-label="Checkout v2 Launch Spec"
                className={cn(
                  TRACKED_COLORS,
                  PENDING_LIVE_BLOCK_CLS,
                  mode === 'doc' ? DOC_CLS : BOARD_EDITOR_CLS
                )}
                variant="none"
              />
            </EditorContainer>
            {mode === 'doc' && <ReviewBar />}
          </EditorFrame>
          {surfacePanelOpen && (
            <DocCanvasMorphSurfacePanel
              blocked={compiled.blockedComponents}
              live={ag.replay.finished}
              spec={compiled.spec}
              state={ag.replay.state}
              onDelta={onDelta}
            />
          )}
        </div>
      </EditorRoot>
    </MorphContext.Provider>
  );
}

/** Doc-to-board morph over one Plate document, with an AG-UI streamed A2UI quote surface. */
export function DocCanvasMorphWorkbench() {
  const [session, setSession] = React.useState(0);
  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden bg-background"
      data-slot="doc-canvas-morph"
    >
      <UserDirectoryProvider initialUsers={DEMO_USERS}>
        <DocCanvasMorphSession
          key={session}
          onStartOver={() => setSession((c) => c + 1)}
        />
      </UserDirectoryProvider>
    </div>
  );
}

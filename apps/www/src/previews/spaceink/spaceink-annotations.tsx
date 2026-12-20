'use client';

import { cn } from 'cn';
import { ArrowLeftToLineIcon, EraserIcon, Trash2Icon } from 'lucide-react';
import type { ElementNode } from 'platejs';
import {
  EditorElement,
  type EditorElementProps,
  type RenderNodeWrapperProps,
  useEditor,
} from 'platejs/react';
import * as React from 'react';

import {
  type BaseSpaceInkPocketPlugin,
  computeMarginStage,
  computePocketAutoGrow,
  HANDWRITING_FONT,
  INITIAL_MARGIN_NOTES,
  type MarginNote,
  type MarginStage,
  type PocketPoint,
  type PocketStroke,
  removeSpaceInkPocket,
  type SpaceInkPocketElementNode,
  strokePointsToPath,
  updateSpaceInkPocket,
} from './spaceink-model';

export type SpaceInkContextValue = Readonly<{
  activeColor: string;
  activePocketId: string | null;
  availableMarginPx: number;
  cleanReading: boolean;
  pocketIndexById: ReadonlyMap<string, number>;
  setActivePocketId: (id: string | null) => void;
}>;

export const SpaceInkContext = React.createContext<SpaceInkContextValue>({
  activeColor: '#c2410c',
  activePocketId: null,
  availableMarginPx: 240,
  cleanReading: false,
  pocketIndexById: new Map(),
  setActivePocketId: () => undefined,
});

const STAGE_LABEL: Record<MarginStage, string> = {
  'allocated-row': 'Inline row',
  'bare-margin': 'Margin',
  'crossing-pill': 'Crossing pill',
};
const MINI_BTN =
  'inline-flex size-5 items-center justify-center rounded-full hover:bg-stone-200/80 dark:hover:bg-zinc-800';
const STROKE_W = 2.4;

const toLocalPoint = (e: React.PointerEvent<SVGSVGElement>): PocketPoint => {
  const r = e.currentTarget.getBoundingClientRect();
  return [Math.max(4, e.clientX - r.left), Math.max(4, e.clientY - r.top)];
};

const renderPaths = (strokes: readonly PocketStroke[], scale = 1) =>
  strokes.map((s) => (
    <path
      d={strokePointsToPath(s.points)}
      fill="none"
      key={s.id}
      stroke={s.color}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={s.width * scale}
    />
  ));

export function SpaceInkPocketElement(
  props: EditorElementProps<typeof BaseSpaceInkPocketPlugin>
) {
  const editor = useEditor();
  const ctx = React.useContext(SpaceInkContext);
  const node = props.element as SpaceInkPocketElementNode;
  const [draft, setDraft] = React.useState<readonly PocketPoint[]>([]);
  const draftRef = React.useRef<PocketPoint[]>([]);
  const latestRef = React.useRef({ color: ctx.activeColor, editor, node });
  const cleanupRef = React.useRef<(() => void) | null>(null);
  const drawing = draft.length > 0;
  const index = ctx.pocketIndexById.get(node.pocketId) ?? 1;
  const active = ctx.activePocketId === node.pocketId;

  React.useEffect(() => {
    latestRef.current = { color: ctx.activeColor, editor, node };
  }, [ctx.activeColor, editor, node]);

  const commitDraft = React.useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    const pts = draftRef.current;
    if (pts.length === 0) return;
    draftRef.current = [];
    setDraft([]);
    const cur = latestRef.current;
    const strokes: PocketStroke[] = [
      ...cur.node.strokes,
      {
        color: cur.color,
        id: `st-${Date.now()}`,
        points: pts,
        width: STROKE_W,
      },
    ];
    updateSpaceInkPocket(cur.editor, cur.node.pocketId, {
      ...computePocketAutoGrow(cur.node, strokes),
      strokes,
    });
  }, []);

  React.useEffect(() => () => cleanupRef.current?.(), []);

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toLocalPoint(e);
    draftRef.current = [pt];
    setDraft([pt]);
    ctx.setActivePocketId(node.pocketId);
    const onGlobalUp = () => commitDraft();
    window.addEventListener('pointerup', onGlobalUp, true);
    window.addEventListener('pointercancel', onGlobalUp, true);
    cleanupRef.current?.();
    cleanupRef.current = () => {
      window.removeEventListener('pointerup', onGlobalUp, true);
      window.removeEventListener('pointercancel', onGlobalUp, true);
    };
  };
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const prev = draftRef.current.at(-1);
    if (!prev) return;
    if (e.pointerType === 'mouse' && (e.buttons & 1) === 0) {
      commitDraft();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const pt = toLocalPoint(e);
    if (Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) < 2.2) return;
    const pts = [...draftRef.current, pt];
    draftRef.current = pts;
    setDraft(pts);
    const grown = computePocketAutoGrow(node, [
      ...node.strokes,
      { color: ctx.activeColor, id: 'draft', points: pts, width: STROKE_W },
    ]);
    if (grown.width > node.width + 12 || grown.height > node.height + 12) {
      updateSpaceInkPocket(editor, node.pocketId, grown);
    }
  };
  const onUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (draftRef.current.length === 0) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    commitDraft();
  };

  const attrs = {
    ...props.attributes,
    contentEditable: false,
    'data-pocket-id': node.pocketId,
    'data-pocket-layout': node.layout,
    'data-pocket-state': ctx.cleanReading ? 'rail' : 'inline',
  };

  if (ctx.cleanReading) {
    return (
      <EditorElement
        {...props}
        as="span"
        attributes={attrs}
        className="mx-0.5 inline-flex align-baseline select-none"
      >
        <button
          aria-label={`Highlight pocket ${index} in margin rail`}
          className={cn(
            'inline-flex h-5 min-w-5 items-center justify-center rounded-full border px-1 text-xs font-semibold tabular-nums transition-colors',
            active
              ? 'border-amber-600/60 bg-amber-500/20 text-amber-900 dark:text-amber-200'
              : 'border-stone-400/50 bg-stone-200/70 text-stone-700 hover:border-amber-600/50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
          )}
          data-ink-ui=""
          data-slot="spaceink-rail-marker"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            ctx.setActivePocketId(active ? null : node.pocketId);
          }}
          type="button"
        >
          {index}
        </button>
        <span className="sr-only">{props.children}</span>
      </EditorElement>
    );
  }

  const isWords = node.layout === 'between-words';
  const isLines = node.layout === 'between-lines';
  const isWrapped = node.layout === 'wrapped';
  const style: React.CSSProperties = isLines
    ? { height: node.height, width: '100%' }
    : isWrapped
      ? {
          float: 'right',
          height: node.height,
          maxWidth: 'min(100%, 276px)',
          width: `min(${node.width}px, 56%)`,
        }
      : { height: node.height, maxWidth: '100%', width: node.width };

  return (
    <EditorElement
      {...props}
      as="span"
      attributes={attrs}
      className={cn(
        'group/pocket relative select-none transition-[width,height,background-color,border-color] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]',
        isWrapped && 'mt-1 mb-2 ml-3.5 inline-block sm:ml-4',
        isLines && 'my-2.5 block w-full',
        isWords && 'mx-1.5 inline-flex align-middle'
      )}
      style={style}
    >
      <span
        className={cn(
          'relative block size-full overflow-hidden rounded-xl border border-dashed transition-colors',
          active || drawing
            ? 'border-amber-600/55 bg-[#F4EFE4]/85 dark:border-amber-400/50 dark:bg-amber-950/20'
            : 'border-stone-300/90 bg-[#F6F2E9]/70 hover:border-stone-400 dark:border-zinc-700/80 dark:bg-zinc-800/45'
        )}
        data-ink-ui=""
        data-slot="spaceink-pocket-canvas"
      >
        <svg
          aria-label={`Draw inside ${node.label} pocket`}
          className="size-full cursor-crosshair touch-none"
          onPointerCancel={onUp}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          role="img"
        >
          {renderPaths(
            draft.length > 0
              ? [
                  ...node.strokes,
                  {
                    color: ctx.activeColor,
                    id: 'draft',
                    points: draft,
                    width: STROKE_W,
                  },
                ]
              : node.strokes
          )}
        </svg>
        {node.strokes.length === 0 && !drawing && (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs font-medium text-stone-400 dark:text-zinc-500">
            {isWords ? 'Draw' : 'Draw · grows to fit'}
          </span>
        )}
        <span
          className={cn(
            'pointer-events-auto absolute top-1 right-1 flex items-center gap-0.5 rounded-full border border-stone-200/90 bg-[#FCFBF8]/95 p-0.5 text-stone-600 opacity-0 shadow-xs transition-opacity duration-150 group-hover/pocket:opacity-100 focus-within:opacity-100 dark:border-zinc-700 dark:bg-zinc-900/95 dark:text-zinc-300',
            active && 'opacity-100'
          )}
          data-ink-ui=""
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            aria-label="Clear pocket ink"
            className={MINI_BTN}
            onClick={() =>
              updateSpaceInkPocket(editor, node.pocketId, { strokes: [] })
            }
            type="button"
          >
            <EraserIcon className="size-3" />
          </button>
          <button
            aria-label="Remove pocket"
            className={cn(
              MINI_BTN,
              'hover:bg-red-100 hover:text-red-700 dark:hover:bg-red-950/60'
            )}
            onClick={() => removeSpaceInkPocket(editor, node.pocketId)}
            type="button"
          >
            <Trash2Icon className="size-3" />
          </button>
        </span>
        {!isWords && (
          <span className="pointer-events-none absolute bottom-1 left-2 text-xs font-medium text-stone-400/90 tabular-nums dark:text-zinc-500">
            {index} · {node.label}
          </span>
        )}
      </span>
      <span className="sr-only">{props.children}</span>
    </EditorElement>
  );
}

function MarginNoteItem({
  availableMarginPx,
  note,
  stage,
}: {
  availableMarginPx: number;
  note: MarginNote;
  stage: MarginStage;
}) {
  const isBare = stage === 'bare-margin';
  const isRow = stage === 'allocated-row';
  const width =
    isRow || note.shortLabel
      ? undefined
      : isBare
        ? Math.max(88, Math.min(availableMarginPx - 28, note.naturalWidth))
        : 168;
  const style: React.CSSProperties = isRow
    ? {}
    : isBare
      ? { left: 'calc(100% + 26px)', top: 2, width }
      : note.shortLabel
        ? {
            right:
              availableMarginPx >= 44
                ? -Math.min(36, availableMarginPx - 6)
                : -4,
            top: -10,
          }
        : {
            right: -Math.max(12, Math.min(96, availableMarginPx - 8)),
            top: 2,
            width,
          };

  return (
    <div
      className={cn(
        'pointer-events-auto select-none transition-[transform,opacity,background-color,border-color] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]',
        isRow
          ? 'mt-2 mb-3 flex items-center gap-2.5 rounded-xl border border-stone-300/75 bg-[#F5F1E8]/85 px-3.5 py-2 dark:border-zinc-700/80 dark:bg-zinc-800/60'
          : isBare
            ? 'absolute z-20 bg-transparent px-1 py-0.5'
            : 'absolute z-20 rounded-xl border border-stone-900/12 bg-[#FCFBF8]/84 px-2.5 py-1.5 shadow-[0_6px_22px_-10px_rgba(24,24,27,0.22)] backdrop-blur-md dark:border-white/12 dark:bg-zinc-900/86'
      )}
      contentEditable={false}
      data-ink-ui=""
      data-margin-note-id={note.id}
      data-margin-short={String(note.shortLabel)}
      data-margin-stage={stage}
      style={style}
      title={`${note.text} (${STAGE_LABEL[stage]})`}
    >
      {isRow && (
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: note.color }}
        />
      )}
      <span
        className={cn(
          'block leading-[1.25] font-medium',
          isRow && 'min-w-0 flex-1'
        )}
        style={{
          color: note.color,
          fontFamily: HANDWRITING_FONT,
          fontSize: note.shortLabel ? '22px' : '19px',
        }}
      >
        {note.text}
      </span>
      {isRow && (
        <span className="shrink-0 rounded-full bg-stone-200/70 px-2 py-0.5 text-xs font-medium text-stone-600 dark:bg-zinc-700/70 dark:text-zinc-300">
          {STAGE_LABEL[stage]}
        </span>
      )}
    </div>
  );
}

export function SpaceInkBlockSlot({
  children,
  element,
}: RenderNodeWrapperProps) {
  const ctx = React.useContext(SpaceInkContext);
  const blockId = (element as ElementNode & { id?: string }).id;
  const notes = blockId
    ? INITIAL_MARGIN_NOTES.filter((n) => n.anchorBlockId === blockId)
    : [];
  if (notes.length === 0) return <>{children}</>;
  return (
    <div className="relative" data-spaceink-block={blockId}>
      {children}
      {!ctx.cleanReading &&
        notes.map((note) => (
          <MarginNoteItem
            availableMarginPx={ctx.availableMarginPx}
            key={note.id}
            note={note}
            stage={computeMarginStage(note, ctx.availableMarginPx)}
          />
        ))}
    </div>
  );
}

export function CleanReadingMarginRail({
  activePocketId,
  compact,
  onRestoreInline,
  onSelectPocket,
  pockets,
}: {
  activePocketId: string | null;
  compact: boolean;
  onRestoreInline: () => void;
  onSelectPocket: (id: string) => void;
  pockets: readonly SpaceInkPocketElementNode[];
}) {
  if (pockets.length === 0) return null;
  return (
    <aside
      aria-label="Margin rail pockets"
      className={cn(
        'flex flex-col gap-2.5',
        compact
          ? 'border-t border-stone-200/80 bg-[#F7F4EC]/75 px-4 pt-4 pb-24 dark:border-zinc-800 dark:bg-zinc-900/75'
          : 'w-56 shrink-0 border-l border-stone-200/80 bg-[#F7F4EC]/70 px-3.5 py-5 dark:border-zinc-800 dark:bg-zinc-900/60'
      )}
      data-ink-ui=""
      data-slot="spaceink-margin-rail"
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold tracking-wide text-stone-600 uppercase dark:text-zinc-400">
          Margin rail ({pockets.length})
        </span>
        <button
          className="inline-flex items-center gap-1 rounded-full bg-stone-900/6 px-2 py-0.5 font-medium text-stone-700 hover:bg-stone-900/12 dark:bg-white/10 dark:text-zinc-200"
          onClick={onRestoreInline}
          type="button"
        >
          <ArrowLeftToLineIcon className="size-3" />
          Restore
        </button>
      </div>
      {pockets.map((pocket, i) => (
        <button
          className={cn(
            'flex flex-col gap-1.5 rounded-xl border p-2.5 text-left transition-colors',
            activePocketId === pocket.pocketId
              ? 'border-amber-600/60 bg-amber-50/75 dark:border-amber-400/50 dark:bg-amber-950/30'
              : 'border-stone-200/90 bg-[#FCFBF8] hover:border-stone-300 dark:border-zinc-800 dark:bg-zinc-900'
          )}
          data-rail-pocket-id={pocket.pocketId}
          key={pocket.pocketId}
          onClick={() => onSelectPocket(pocket.pocketId)}
          type="button"
        >
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-stone-800 dark:text-zinc-200">
            <span>
              {i + 1}. {pocket.label}
            </span>
            <span className="font-normal text-stone-400 dark:text-zinc-500">
              {pocket.layout === 'wrapped'
                ? 'Wrap'
                : pocket.layout === 'between-lines'
                  ? 'Lines'
                  : 'Words'}
            </span>
          </div>
          <svg
            aria-hidden="true"
            className="h-14 w-full rounded-lg bg-[#F6F2E9]/70 dark:bg-zinc-800/50"
            preserveAspectRatio="xMidYMid meet"
            viewBox={`0 0 ${Math.max(120, pocket.width)} ${Math.max(44, pocket.height)}`}
          >
            {renderPaths(pocket.strokes, 1.1)}
          </svg>
        </button>
      ))}
    </aside>
  );
}

'use client';

import { EraserIcon, Trash2Icon } from 'lucide-react';
import {
  type InkPoint,
  type InkStroke,
  strokeToSvgPath,
} from 'platejs/labs/ink';
import {
  EditorElement,
  type EditorElementProps,
  useEditor,
} from 'platejs/react';
import * as React from 'react';

import * as M from './spaceink-model';
import { Btn, SpaceInkContext } from './spaceink-ui';

const LAYOUT_CLASS = {
  'between-lines': 'clear-both my-2.5 block max-w-full min-w-full',
  'between-words': 'mx-1.5 inline-flex max-w-full align-middle',
  wrapped: 'float-right clear-right mt-1 mb-2 ml-3.5 max-w-[56%] sm:ml-4',
} as const;

const pointIn = (e: React.PointerEvent): InkPoint => {
  const { left, top } = e.currentTarget.getBoundingClientRect();
  return { x: Math.max(4, e.clientX - left), y: Math.max(4, e.clientY - top) };
};

const drawStrokes = (strokes: readonly InkStroke[]) =>
  strokes.map((s) => (
    <path
      className="fill-none [stroke-linecap:round] [stroke-linejoin:round]"
      d={strokeToSvgPath(s.points)}
      key={s.id}
      stroke={s.color}
      strokeWidth={s.width}
    />
  ));

function PocketCanvas({ node }: { node: M.SpaceInkPocketElementNode }) {
  const editor = useEditor();
  const { freshId, pockets } = React.useContext(SpaceInkContext);
  const live = React.useRef<InkStroke | null>(null);
  const [draft, setDraft] = React.useState<InkStroke | null>(null);
  const { label } = M.POCKETS[node.layout];
  const number = pockets.findIndex((p) => p.pocketId === node.pocketId) + 1;
  const strokes = draft ? [...node.strokes, draft] : node.strokes;
  const isEmpty = strokes.length === 0;
  const isFresh = isEmpty && freshId === node.pocketId;
  const update = (patch: Partial<M.SpaceInkPocketElementNode>) =>
    M.updateSpaceInkPocket(editor, node.pocketId, patch);
  const draw = (stroke: InkStroke | null) => {
    live.current = stroke;
    setDraft(stroke);
  };
  const commit = () => {
    if (!live.current) return;
    const next = [...node.strokes, live.current];
    draw(null);
    update({ ...M.computePocketAutoGrow(node, next), strokes: next });
  };
  return (
    <span
      className="relative block size-full overflow-hidden rounded-xl border border-dashed border-stone-300/90 bg-[#F6F2E9]/70 transition-colors duration-200 data-[state=drawing]:border-amber-600/55 data-[state=drawing]:bg-[#F4EFE4]/85 data-[state=fresh]:border-amber-600 data-[state=fresh]:bg-amber-500/15 dark:border-zinc-700/80 dark:bg-zinc-800/45 dark:data-[state=drawing]:bg-amber-950/20"
      data-slot="spaceink-pocket-canvas"
      data-state={draft ? 'drawing' : isFresh ? 'fresh' : 'idle'}
    >
      <svg
        aria-label={`Draw in ${label}`}
        className="size-full cursor-crosshair touch-none"
        onPointerCancel={commit}
        onPointerDown={(e) => {
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          const { color, size } = M.PEN_BRUSH;
          const id = `st-${Date.now()}`;
          draw({ color, id, points: [pointIn(e)], width: size });
        }}
        onPointerMove={(e) => {
          const stroke = live.current;
          const last = stroke?.points.at(-1);
          if (!stroke || !last) return;
          e.stopPropagation();
          const point = pointIn(e);
          if (Math.hypot(point.x - last.x, point.y - last.y) < 2.2) return;
          const next = { ...stroke, points: [...stroke.points, point] };
          draw(next);
          const size = M.computePocketAutoGrow(node, [...node.strokes, next]);
          if (size.width > node.width + 12 || size.height > node.height + 12) {
            update(size);
          }
        }}
        onPointerUp={commit}
        role="img"
      >
        {drawStrokes(strokes)}
      </svg>
      {isEmpty && (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs font-medium text-stone-700 dark:text-zinc-300">
          Draw
        </span>
      )}
      <span className="pointer-events-none absolute top-1 right-1 flex gap-0.5 rounded-full border bg-card/95 p-0.5 opacity-0 group-focus-within/pocket:pointer-events-auto group-focus-within/pocket:opacity-100 group-hover/pocket:pointer-events-auto group-hover/pocket:opacity-100">
        <Btn aria-label="Clear pocket" onClick={() => update({ strokes: [] })}>
          <EraserIcon />
        </Btn>
        <Btn
          aria-label="Remove pocket"
          onClick={() => M.removeSpaceInkPocket(editor, node.pocketId)}
        >
          <Trash2Icon />
        </Btn>
      </span>
      {node.layout !== 'between-words' && (
        <span className="pointer-events-none absolute bottom-1 left-2 text-xs text-(--quiet) tabular-nums">
          {number} · {label}
        </span>
      )}
    </span>
  );
}

export function SpaceInkPocketElement(
  props: EditorElementProps<typeof M.BaseSpaceInkPocketPlugin>
) {
  const { clean, pockets } = React.useContext(SpaceInkContext);
  const node = props.element;
  if (!M.isSpaceInkPocket(node)) return null;
  const { height, layout, pocketId, width } = node;
  return (
    <EditorElement
      {...props}
      as="span"
      attributes={{
        ...props.attributes,
        contentEditable: false,
        'data-ink-ui': '',
        'data-pocket-id': pocketId,
        'data-pocket-layout': layout,
        'data-pocket-state': clean ? 'rail' : 'inline',
      }}
      className={`group/pocket relative select-none ${clean ? 'mx-1 inline-flex align-baseline data-[pocket-layout=wrapped]:mr-0' : LAYOUT_CLASS[layout]}`}
      style={clean ? undefined : { height, width }}
    >
      {clean ? (
        <span
          className="inline-flex h-5 min-w-5 items-center justify-center rounded-full border bg-muted px-1 text-xs font-semibold tabular-nums"
          data-slot="spaceink-rail-marker"
        >
          {pockets.findIndex((p) => p.pocketId === pocketId) + 1}
        </span>
      ) : (
        <PocketCanvas node={node} />
      )}
      <span className="sr-only">{props.children}</span>
    </EditorElement>
  );
}

const cropTo = (strokes: readonly InkStroke[]) => {
  const { bottom, left, right, top } = M.inkExtent(strokes);
  const width = Math.max(80, right - left + 28);
  const height = Math.max(36, bottom - top + 28);
  return `${left - 14} ${top - 14} ${width} ${height}`;
};

export function MarginRail() {
  const { pockets } = React.useContext(SpaceInkContext);
  return (
    <aside
      aria-label="Margin rail"
      className="flex shrink-0 flex-col gap-2.5 bg-[#F7F4EC] group-data-[rail=below]/stage:border-t group-data-[rail=below]/stage:px-4 group-data-[rail=below]/stage:pt-4 group-data-[rail=below]/stage:pb-28 group-data-[rail=side]/stage:w-60 group-data-[rail=side]/stage:overflow-y-auto group-data-[rail=side]/stage:border-l group-data-[rail=side]/stage:px-3 group-data-[rail=side]/stage:py-5 dark:bg-zinc-950/25"
      data-ink-ui=""
      data-slot="spaceink-margin-rail"
    >
      <span className="text-xs font-semibold text-(--quiet) uppercase">
        Margin rail ({pockets.length + M.INITIAL_MARGIN_NOTES.length})
      </span>
      {pockets.map(({ layout, pocketId, strokes }, i) => (
        <div
          className="flex shrink-0 flex-col gap-1.5 rounded-xl border bg-(--paper) p-2.5 text-xs font-medium"
          data-rail-pocket-id={pocketId}
          key={pocketId}
        >
          {i + 1}. {M.POCKETS[layout].label}
          <svg
            aria-hidden="true"
            className="h-14 w-full rounded-lg bg-[#F6F2E9]/70 *:stroke-2 *:[vector-effect:non-scaling-stroke] dark:bg-zinc-800/50"
            viewBox={strokes.length > 0 ? cropTo(strokes) : undefined}
          >
            {drawStrokes(strokes)}
          </svg>
        </div>
      ))}
      <ul className="flex shrink-0 flex-col gap-2.5 rounded-xl border bg-(--paper) p-2.5">
        {M.INITIAL_MARGIN_NOTES.map(({ color, excerpt, id, text }) => (
          <li className="flex flex-col gap-0.5" key={id}>
            <q className="text-xs leading-snug text-(--quiet)">{excerpt}</q>
            <span
              className="flex items-start gap-2 text-[17px] leading-tight font-medium before:mt-2 before:size-1.5 before:shrink-0 before:rounded-full before:bg-current"
              style={{ color, fontFamily: M.HANDWRITING_FONT }}
            >
              {text}
            </span>
          </li>
        ))}
      </ul>
    </aside>
  );
}

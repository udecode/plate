import * as React from 'react';

import { inkMark } from '..';
import { select } from '../../core';
import { blurEditor, mountedOf } from '../../dom';
import { type SlotProps, useEditor, useEditorReadOnly } from '../../react';
import { registerInkLayout } from '../inkImageRendererPort.internal';
import { clamp, type InkXY, unionOf } from '../lib/inkGeometry.internal';
import { isInkHighlighter } from '../lib/inkPen.internal';
import type { InkBox, InkTool, InkViewState } from '../types';
import { moveMarks } from './inkAnchor.internal';
import {
  createInkLaser,
  type InkStage,
  RULER_HEIGHT,
  RULER_WIDTH,
} from './inkGestures.internal';
import {
  createInkCursor,
  createInkKeys,
  createInkRouter,
  takesKeys,
} from './inkInput.internal';
import {
  activeHosts,
  addInkStyles,
  freezeEditable,
  type InkHost,
  layoutOf,
  listen,
  startDrag,
} from './inkPage.internal';
import {
  createInkPainter,
  createInkPlacer,
  placedBounds,
  svgElement,
} from './inkPaint.internal';
import { createInkPresence } from './inkPresence.internal';
import { createInkReplay } from './inkReplay.internal';
import {
  inkSetRuler,
  inkSetTool,
  inkStateOf,
  toolOf,
  useInkState,
} from './inkState.internal';

const nameOf = (tool: InkTool | null) => {
  if (!tool) return '';
  let name = tool.type === 'lasso' ? 'lasso' : 'laser pointer';
  if (tool.type === 'draw') {
    name = isInkHighlighter(tool.brush) ? 'highlighter' : 'pen';
  } else if (tool.type === 'erase') {
    name = tool.only === 'highlighter' ? 'highlighter eraser' : 'eraser';
  }
  return `Ink ${name} active`;
};
const mountInk = (host: InkHost) => {
  const { editor, layer, mounted } = host;
  const { host: editable } = mounted;
  const page = layer.ownerDocument;
  const store = inkStateOf(editor);
  const listeners = new Set<() => void>();
  addInkStyles(layer);
  const [highlights, strokes] = ['data-ink-highlights', 'data-ink-strokes'].map(
    (name) => svgElement(layer, 'svg', { 'aria-hidden': true, [name]: '' })
  );
  const announcer = page.createElement('div');
  announcer.setAttribute('data-ink-announcer', '');
  announcer.setAttribute('role', 'status');
  announcer.setAttribute('aria-live', 'polite');
  announcer.setAttribute('aria-atomic', 'true');
  layer.append(announcer);
  const painter = createInkPainter(
    svgElement(highlights, 'g'),
    svgElement(strokes, 'g')
  );
  const presence = createInkPresence(
    editor,
    svgElement(strokes, 'g', { 'data-ink-remote-live': '' })
  );
  const placer = createInkPlacer(
    host,
    (items) => {
      replay.stop();
      painter.paint(items);
      for (const tell of listeners) tell();
    },
    () => router.check()
  );
  const replay = createInkReplay(editor, painter, placer.placed);
  const stage: InkStage = {
    announce: (message) => {
      announcer.textContent = message;
    },
    host,
    painter,
    placer,
    presence,
    previews: {
      highlight: svgElement(highlights, 'path', {
        'data-ink-highlight-stroke': '',
      }),
      stroke: svgElement(strokes, 'path', { 'data-ink-stroke': '' }),
    },
  };
  const laser = createInkLaser(
    svgElement(strokes, 'g', { 'data-ink-laser-layer': '' }),
    presence
  );
  const ring = svgElement(strokes, 'circle', {
    'data-ink-eraser-ring': '',
    display: 'none',
    fill: 'rgba(255,255,255,.35)',
    stroke: 'currentColor',
    'stroke-dasharray': '3 2',
    'stroke-width': 1.5,
  });
  const cursor = createInkCursor(layer);
  const router = createInkRouter(stage, cursor, ring, laser);
  let tool: InkTool | null = null;
  const readTool = () => {
    const last = tool;
    tool = toolOf(editor);
    if (tool === last) return;
    freezeEditable(editable, tool !== null);
    cursor.show(tool);
    stage.announce(nameOf(tool));
    if (tool && !last) {
      activeHosts.set(page, host);
      blurEditor(editor);
      editor.update((tx) => select(tx, null), { save: false });
    }
    if (
      tool?.type === 'lasso' &&
      last?.type !== 'lasso' &&
      !(page.activeElement && takesKeys(page.activeElement, editable))
    ) {
      layer.focus({ preventScroll: true });
    }
  };
  const follow = (
    state: Readonly<InkViewState>,
    last?: Readonly<InkViewState>
  ) => {
    const { digitizedMode, picked } = state;
    const isNew = (...keys: ReadonlyArray<keyof InkViewState>) =>
      keys.some((key) => state[key] !== last?.[key]);
    const isFiltered = isNew('hidden', 'digitizedMode', 'hiddenAuthors');
    if (isFiltered || isNew('tool', 'fingerDraws')) {
      router.cancel();
      replay.stop();
      readTool();
    }
    if (isFiltered) placer.schedule();
    if (isNew('printInk')) {
      for (const svg of [highlights, strokes]) {
        if (state.printInk) svg.setAttribute('data-page-print', '');
        else svg.removeAttribute('data-page-print');
      }
    }
    if (isNew('picked', 'digitizedMode')) {
      painter.setLook({ isDim: digitizedMode === 'dim', picked });
    }
    if (isNew('picked') && picked.length > 0) {
      stage.announce(
        picked.length === 1
          ? `Selected 1 ink mark by ${inkMark(editor, picked[0])?.author}`
          : `Selected ${picked.length} ink marks`
      );
    }
  };
  const stops = [
    registerInkLayout(editor, (id) => layoutOf(host, id)),
    store.subscribe(follow),
    editor.onConfigure(() => {
      if (editor.readOnly) inkSetTool(editor, null);
      readTool();
    }),
    listen(
      page,
      { keydown: createInkKeys(stage, router.cancel) },
      { capture: true }
    ),
  ];
  follow(store.get());
  return {
    destroy: () => {
      if (activeHosts.get(page) === host) activeHosts.delete(page);
      for (const stop of stops) stop();
      router.destroy();
      replay.destroy();
      placer.destroy();
      presence.destroy();
      cursor.show(null);
      freezeEditable(editable, false);
      for (const each of [highlights, strokes, announcer]) each.remove();
    },
    host,
    painter,
    placer,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
type InkSurface = ReturnType<typeof mountInk>;
const SNAPS = [0, 15, 30, 45, 90, 135, 180];
const snapAngle = (angle: number, isStepped: boolean) => {
  if (isStepped) return Math.round(angle / 15) * 15;
  const snap = SNAPS.find((each) => Math.abs(Math.abs(angle) - each) <= 3.5);
  return snap === undefined ? Math.round(angle) : Math.sign(angle) * snap;
};
const ticks = (step: number, length: number) =>
  Array.from(
    { length: RULER_WIDTH / step - 1 },
    (_, index) =>
      `M${(index + 1) * step} 0v${length}m0 ${RULER_HEIGHT - 2 * length}v${length}`
  ).join('');
function InkRuler({ editor, layer }: Pick<InkHost, 'editor' | 'layer'>) {
  const { angle, x, y } = useInkState(editor).ruler;
  const ref = React.useRef<HTMLDivElement>(null);
  const degrees = Math.round(angle);
  React.useEffect(
    () =>
      listen(
        ref.current,
        {
          wheel: (event) => {
            event.stopPropagation();
            // native-override: the wheel turns the ruler and does not scroll the page
            event.preventDefault();
            inkSetRuler(editor, {
              angle:
                inkStateOf(editor).get('ruler').angle +
                Math.sign(event.deltaY) * (event.shiftKey ? 15 : 5),
            });
          },
        },
        { passive: false }
      ),
    [editor]
  );
  return (
    <div
      aria-label={`Ink ruler at ${degrees} degrees`}
      data-ink-ruler=""
      onPointerDown={(event) =>
        startDrag(event, layer, (at, _event, start) =>
          inkSetRuler(editor, {
            x: Math.round(x + at[0] - start[0]),
            y: Math.round(y + at[1] - start[1]),
          })
        )
      }
      ref={ref}
      style={{
        height: RULER_HEIGHT,
        left: x - RULER_WIDTH / 2,
        top: y - RULER_HEIGHT / 2,
        transform: `rotate(${angle}deg)`,
        width: RULER_WIDTH,
      }}
    >
      <svg aria-hidden height={RULER_HEIGHT} width={RULER_WIDTH}>
        <path d={ticks(10, 5) + ticks(50, 10)} stroke="rgba(15,23,42,.32)" />
      </svg>
      <button
        aria-label="Hide ruler"
        data-ink-ruler-close=""
        onClick={() => inkSetRuler(editor, { visible: false })}
        onPointerDown={(event) => event.stopPropagation()}
        title="Hide ruler"
        type="button"
      >
        ×
      </button>
      <span data-ink-ruler-angle="">{degrees}°</span>
      <button
        aria-label="Rotate ruler"
        data-ink-ruler-rotate=""
        onPointerDown={(event) =>
          startDrag(event, layer, (at, { shiftKey }) =>
            inkSetRuler(editor, {
              angle: snapAngle(
                (Math.atan2(at[1] - y, at[0] - x) * 180) / Math.PI,
                shiftKey
              ),
            })
          )
        }
        title="Drag to rotate ruler (Shift for 15° steps)"
        type="button"
      >
        ↻
      </button>
    </div>
  );
}
const HANDLES = [
  ['nw', -1, -1, 'nwse-resize'],
  ['n', 0, -1, 'ns-resize'],
  ['ne', 1, -1, 'nesw-resize'],
  ['e', 1, 0, 'ew-resize'],
  ['se', 1, 1, 'nwse-resize'],
  ['s', 0, 1, 'ns-resize'],
  ['sw', -1, 1, 'nesw-resize'],
  ['w', -1, 0, 'ew-resize'],
] as const;
const MIN_SIZE = 12;
const PADDING = 4;
type Down = React.PointerEvent<HTMLElement>;
type Step = Readonly<{
  angle: number;
  box: InkBox;
  move: (at: InkXY) => InkXY;
}>;
function InkSelectionBox({ surface }: Readonly<{ surface: InkSurface }>) {
  const { host, painter, placer, subscribe } = surface;
  const { picked } = useInkState(host.editor);
  const placed = React.useSyncExternalStore(subscribe, placer.placed);
  const [preview, setPreview] = React.useState<
    (Step & Readonly<{ picked: readonly string[] }>) | null
  >(null);
  const items = placed.filter(({ mark }) => picked.includes(mark.id));
  const bounds = unionOf(items.map(placedBounds));
  if (!bounds) return null;
  const own: InkBox = {
    height: Math.max(MIN_SIZE, bounds.height),
    left: Math.min(bounds.left, bounds.left + (bounds.width - MIN_SIZE) / 2),
    top: Math.min(bounds.top, bounds.top + (bounds.height - MIN_SIZE) / 2),
    width: Math.max(MIN_SIZE, bounds.width),
  };
  const { angle, box } =
    preview?.picked === picked ? preview : { angle: 0, box: own };
  const drag = (
    event: Down,
    stepTo: (at: InkXY, isEven: boolean, start: InkXY) => Step
  ) => {
    let last: Step | null = null;
    startDrag(
      event,
      host.layer,
      (at, { shiftKey }, start) => {
        last = stepTo(at, shiftKey, start);
        setPreview({ ...last, picked });
      },
      (isCommit) => {
        setPreview(null);
        if (!isCommit || !last) return;
        moveMarks(host, items, last.move, painter.flash);
        placer.now();
      }
    );
  };
  const resize = (
    event: Down,
    [, towardsX, towardsY]: (typeof HANDLES)[number]
  ) => {
    // The side or the corner across from the handle stays where it is.
    const fixedX = own.left + ((1 - towardsX) / 2) * own.width;
    const fixedY = own.top + ((1 - towardsY) / 2) * own.height;
    drag(event, ([x, y], isEven) => {
      const wide = clamp(((x - fixedX) * towardsX) / own.width, 0.25, 4);
      const high = clamp(((y - fixedY) * towardsY) / own.height, 0.25, 4);
      const isBoth = isEven && towardsX !== 0 && towardsY !== 0;
      const byX = isBoth ? (wide + high) / 2 : towardsX ? wide : 1;
      const byY = isBoth ? byX : towardsY ? high : 1;
      const move = ([fromX, fromY]: InkXY): InkXY => [
        fixedX + (fromX - fixedX) * byX,
        fixedY + (fromY - fixedY) * byY,
      ];
      const [left, top] = move([own.left, own.top]);
      const [height, width] = [own.height * byY, own.width * byX];
      return { angle: 0, box: { height, left, top, width }, move };
    });
  };
  const rotate = (event: Down) => {
    const [middleX, middleY] = [
      own.left + own.width / 2,
      own.top + own.height / 2,
    ];
    const angleOf = ([x, y]: InkXY) => Math.atan2(y - middleY, x - middleX);
    drag(event, (at, isEven, start) => {
      const raw = ((angleOf(at) - angleOf(start)) * 180) / Math.PI;
      const degrees = isEven ? Math.round(raw / 15) * 15 : Math.round(raw);
      const radians = (degrees * Math.PI) / 180;
      const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
      const move = ([x, y]: InkXY): InkXY => [
        middleX + (x - middleX) * cos - (y - middleY) * sin,
        middleY + (x - middleX) * sin + (y - middleY) * cos,
      ];
      return { angle: degrees, box: own, move };
    });
  };
  return (
    <div
      data-ink-selection-box=""
      style={{
        height: box.height + 2 * PADDING,
        left: box.left - PADDING,
        top: box.top - PADDING,
        transform: angle ? `rotate(${angle}deg)` : undefined,
        width: box.width + 2 * PADDING,
      }}
    >
      <div
        aria-label="Rotate selected ink"
        aria-valuemax={180}
        aria-valuemin={-180}
        aria-valuenow={angle}
        data-ink-rotate-handle=""
        onPointerDown={rotate}
        role="slider"
        title="Rotate selected ink (Shift for 15° snap)"
      />
      {angle !== 0 && <div data-ink-angle-pill="">{angle}°</div>}
      {HANDLES.map((handle) => {
        const [id, x, y, cursor] = handle;
        const size = x ? box.width / own.width : box.height / own.height;
        return (
          <div
            aria-label={`Resize selected ink (${id})`}
            aria-valuemax={400}
            aria-valuemin={25}
            aria-valuenow={Math.round(size * 100)}
            data-ink-resize-handle={id}
            key={id}
            onPointerDown={(event) => resize(event, handle)}
            role="slider"
            style={{
              cursor,
              left: `${50 * (x + 1)}%`,
              top: `${50 * (y + 1)}%`,
            }}
          />
        );
      })}
    </div>
  );
}
/** Props for the ink overlay wrapper component. */
export type InkContentProps = Partial<SlotProps> & {
  readonly children?: React.ReactNode;
  readonly className?: string;
  readonly style?: React.CSSProperties;
};

/**
 * The slot's content, then a layer with the ink of its Editable, drawn over it
 * and its margins. Pass the slot's props on, as in
 * `slotView('wrapRoot', (props) => <InkContent {...props} />)`.
 */
export function InkContent({
  children,
  className,
  mounted,
  style,
}: InkContentProps) {
  const editor = useEditor();
  const isReadOnly = useEditorReadOnly();
  const { fingerDraws, hidden, printInk, ruler, tool } = useInkState(editor);
  const [surface, setSurface] = React.useState<InkSurface | null>(null);
  const activeTool = hidden || isReadOnly ? null : tool;
  const mount = React.useCallback(
    (layer: HTMLElement | null) => {
      const view = mounted ?? mountedOf(editor);
      if (!layer || !view) return undefined;
      const next = mountInk({ editor, layer, mounted: view });
      setSurface(next);
      return () => {
        next.destroy();
        setSurface(null);
      };
    },
    [editor, mounted]
  );
  return (
    <>
      {children}
      <div
        className={className}
        data-ink-layer=""
        data-ink-print={printInk ? undefined : 'hide'}
        data-ink-tool={activeTool?.type}
        ref={mount}
        style={{
          ...style,
          cursor: activeTool ? 'var(--ink-cursor, crosshair)' : undefined,
          inset: 0,
          outline: 'none',
          pointerEvents: activeTool ? 'auto' : 'none',
          position: 'absolute',
          touchAction: fingerDraws ? 'none' : 'pan-x pan-y',
        }}
        tabIndex={-1}
      >
        <div data-ink-capture="" />
        {surface && activeTool && ruler.visible && (
          <InkRuler {...surface.host} />
        )}
        {surface && activeTool?.type === 'lasso' && (
          <InkSelectionBox surface={surface} />
        )}
      </div>
    </>
  );
}

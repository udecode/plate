import { inkAdd, inkCanRemoveMark, inkRemove } from '..';
import { historyOf } from '../../core';
import { roundPixel } from '../lib/inkCodec.internal';
import {
  boundsOf,
  clamp,
  densify,
  distance,
  distanceToSegment,
  type InkXY,
  lerp,
  mapSamples,
  pathLength,
} from '../lib/inkGeometry.internal';
import { isInkHighlighter } from '../lib/inkPen.internal';
import { findBlock } from '../lib/inkStore.internal';
import type { InkLine, InkRulerState, InkSample, InkTool } from '../types';
import {
  createInkAnchorer,
  eraseParts,
  type InkAnchorEntry,
  type InkAnchorer,
  moveMarks,
} from './inkAnchor.internal';
import {
  blockBox,
  frameOf,
  type InkFrame,
  type InkHost,
  type InkMeasured,
  type InkPageBlock,
  pointIn,
} from './inkPage.internal';
import {
  drawStroke,
  type InkPainter,
  type InkPlaced,
  type InkPlacer,
  isLassoed,
  isSameBox,
  markAt,
  setAttributes,
  svgElement,
  touches,
} from './inkPaint.internal';
import type { InkPresence } from './inkPresence.internal';
import { inkSetPicked, inkStateOf } from './inkState.internal';

const AXIS_SLOPE = Math.tan((8 * Math.PI) / 180);

/** Puts the end of an almost level or upright line on the axis of its start. */
const onAxis = ([x, y]: InkXY, [toX, toY]: InkXY): InkXY => {
  const [dx, dy] = [Math.abs(toX - x), Math.abs(toY - y)];
  return [
    roundPixel(dy > dx && dx <= dy * AXIS_SLOPE ? x : toX),
    roundPixel(dx >= dy && dy <= dx * AXIS_SLOPE ? y : toY),
  ];
};

/** Samples along some corners, at an even speed from the first to the last sample. */
const along = (
  corners: readonly InkXY[],
  first: InkSample,
  last: InkSample
): InkSample[] => {
  const total = pathLength(corners) || 1;
  const drawn = corners.map(([x, y], index): InkSample => {
    const t = pathLength(corners.slice(0, index + 1)) / total;
    return [x, y, lerp(first[2], last[2], t), lerp(first[3], last[3], t)];
  });
  return densify(drawn, 12);
};
const straightLine = (first: InkSample, last: InkSample) =>
  along([first, onAxis(first, last)], first, last);
const isStraight = (samples: readonly InkSample[]) => {
  const [first] = samples;
  const last = samples.at(-1) ?? first;
  const chord = distance(first, last);
  const slack = clamp(chord * 0.12, 3, 12);
  return (
    samples.length > 2 &&
    chord >= 28 &&
    chord / pathLength(samples) >= 0.88 &&
    samples.every((sample) => distanceToSegment(sample, first, last) <= slack)
  );
};

/** The corners of the rectangle or the ellipse that a closed stroke was meant as. */
const closedShape = (
  samples: readonly InkSample[]
): readonly InkXY[] | null => {
  const { bottom, height, left, right, top, width } = boundsOf([samples]);
  const [longest, shortest] = [
    Math.max(width, height),
    Math.min(width, height),
  ];
  const [first] = samples;
  const open = distance(first, samples.at(-1) ?? first);
  if (samples.length < 8 || longest < 24 || shortest < 12) return null;
  if (open > Math.max(26, longest * 0.38)) return null;
  const [centerX, centerY] = [left + width / 2, top + height / 2];
  const slack = Math.max(10, shortest * 0.18);
  const sides = samples.map(([x, y]) =>
    [x - left, right - x, y - top, bottom - y].map((away) => away <= slack)
  );
  /** How far the stroke is from the ellipse inside its bounds, as a part of the radius. */
  const bends = samples.map(([x, y]) => {
    const across = (x - centerX) / (width / 2);
    return Math.abs(Math.hypot(across, (y - centerY) / (height / 2)) - 1);
  });
  const bend = bends.reduce((sum, each) => sum + each, 0) / samples.length;
  const isAtSides =
    sides.filter((near) => near.includes(true)).length >=
      0.8 * samples.length &&
    [0, 1, 2, 3].every((side) => sides.some((near) => near[side]));
  if (bend > 0.13 && isAtSides) {
    return [
      [left, top],
      [right, top],
      [right, bottom],
      [left, bottom],
      [left, top],
    ];
  }
  if (bend > 0.24) return null;
  const isCircle = (longest - shortest) / longest < 0.16;
  const [radiusX, radiusY] = isCircle
    ? [(width + height) / 4, (width + height) / 4]
    : [width / 2, height / 2];
  const count = Math.round(clamp((Math.PI * (radiusX + radiusY)) / 10, 24, 72));
  const start = Math.atan2(
    (first[1] - centerY) / radiusY,
    (first[0] - centerX) / radiusX
  );
  return Array.from({ length: count + 1 }, (_, index) => {
    const angle = start + (index / count) * 2 * Math.PI;
    return [
      centerX + Math.cos(angle) * radiusX,
      centerY + Math.sin(angle) * radiusY,
    ];
  });
};
const arrow = (samples: readonly InkSample[]): readonly InkXY[] | null => {
  const [first] = samples;
  const last = samples.at(-1) ?? first;
  const reaches = samples.map((sample) => distance(first, sample));
  const reach = Math.max(...reaches);
  const at = reaches.indexOf(reach);
  const tip = samples[at];
  const back = distance(tip, last);
  // The head turns back towards the start.
  const turn =
    (first[0] - tip[0]) * (last[0] - tip[0]) +
    (first[1] - tip[1]) * (last[1] - tip[1]);
  const isHead =
    at <= samples.length - 3 &&
    back >= 8 &&
    back <= reach * 0.45 &&
    turn >= 0.35 * reach * back;
  if (!isHead || !isStraight(samples.slice(0, at + 1))) return null;
  const end = onAxis(first, tip);
  const angle = Math.atan2(end[1] - first[1], end[0] - first[0]);
  const length = clamp(reach * 0.22, 10, 22);
  const barb = (by: number): InkXY => [
    end[0] - Math.cos(angle + by) * length,
    end[1] - Math.sin(angle + by) * length,
  ];
  return [first, end, barb(-0.49), end, barb(0.49)];
};

/** What a stroke becomes when the pen rests at its end: a line, a rectangle, an ellipse or an arrow. */
const snapHeld = (
  samples: readonly InkSample[]
): Readonly<{ kind: 'line' | 'shape'; samples: InkSample[] }> | null => {
  const [first] = samples;
  const last = samples.at(-1) ?? first;
  if (samples.length < 3) return null;
  if (isStraight(samples)) {
    return { kind: 'line', samples: straightLine(first, last) };
  }
  const corners = closedShape(samples) ?? arrow(samples);
  if (!corners) return null;
  const pressure =
    samples.reduce((sum, sample) => sum + sample[2], 0) / samples.length;
  const [from, to] = [first, last].map(([x, y, , time]): InkSample => [
    x,
    y,
    pressure,
    time,
  ]);
  return { kind: 'shape', samples: along(corners, from, to) };
};

/** Puts a level highlighter stroke on the middle of the line of text it goes over. */
const snapHighlighter = (
  samples: readonly InkSample[],
  { box, lines }: InkMeasured
): readonly InkSample[] => {
  const { height, top, width } = boundsOf([samples]);
  const middleOf = (line: InkLine) => box.top + line.top + 0.52 * line.height;
  const over = lines.find(
    (line) =>
      height <= 0.45 * line.height &&
      Math.abs(middleOf(line) - top - height / 2) <= 0.45 * line.height
  );
  return over && samples.length > 2 && width >= 18
    ? mapSamples(samples, ([x]) => [x, middleOf(over)])
    : samples;
};
export const RULER_WIDTH = 440;
export const RULER_HEIGHT = 44;
const RULER_REACH = 18;

/** Where a point is from the middle of a ruler, along it and across it. */
const onRuler = ([x, y]: InkXY, { angle, ...ruler }: InkRulerState) => {
  const radians = (angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  const [dx, dy] = [x - ruler.x, y - ruler.y];
  return { across: dy * cos - dx * sin, along: dx * cos + dy * sin, cos, sin };
};

/** The edge of a ruler that a pen goes down at: -1 for the top one, 1 for the bottom one, or null when both are too far. */
const rulerEdgeAt = (at: InkXY, ruler: InkRulerState): number | null => {
  const { across, along: far } = onRuler(at, ruler);
  return ruler.visible &&
    Math.abs(far) <= RULER_WIDTH / 2 + RULER_REACH &&
    Math.abs(Math.abs(across) - RULER_HEIGHT / 2) <= RULER_REACH
    ? Math.sign(across)
    : null;
};
const alongRuler = (at: InkXY, ruler: InkRulerState, edge: number): InkXY => {
  const { along: far, cos, sin } = onRuler(at, ruler);
  const across = (edge * RULER_HEIGHT) / 2;
  return [
    ruler.x + far * cos - across * sin,
    ruler.y + far * sin + across * cos,
  ];
};

/** What the tools of one view work with. Strokes and loops show in `previews` while the pen is down. */
export type InkStage = Readonly<{
  announce: (message: string) => void;
  host: InkHost;
  painter: InkPainter;
  placer: InkPlacer;
  presence: InkPresence;
  previews: Readonly<{ highlight: SVGPathElement; stroke: SVGPathElement }>;
}>;

/** What a tool does from the press of a pointer until it goes up. `check` runs after anything that can move the page. */
export type InkGesture = Readonly<{
  cancel: () => void;
  check?: () => void;
  end: (event: PointerEvent, frame: InkFrame) => void;
  move: (event: PointerEvent, frame: InkFrame) => void;
}>;
const samplesOf = (event: PointerEvent): readonly PointerEvent[] => {
  const all = event.getCoalescedEvents?.() ?? [];
  return all.length > 0 ? all : [event];
};
const HOLD_MS = 350;
const MAX_PREDICTED = 6;
const pressureOf = (
  { pointerType, pressure, tiltX, tiltY }: PointerEvent,
  at: InkXY,
  size: number,
  last?: InkSample
) => {
  if (pointerType === 'pen') {
    const tilt = clamp((Math.hypot(tiltX, tiltY) - 25) / 260, 0, 0.25);
    return clamp(pressure + tilt, 0, 1);
  }
  if (!last) return 0.5;
  // A fast mouse or finger draws a thinner line, as a pen that hardly presses.
  const speed = Math.min(1, distance(at, last) / size);
  return Math.min(1, last[2] + (1 - speed - last[2]) * speed * 0.275);
};

/** Where an element is on the page. Scrolling does not change it. */
const placeOnPage = (element: HTMLElement): InkXY => {
  let { left, top } = element.getBoundingClientRect();
  for (let at = element.parentElement; at; at = at.parentElement) {
    left += at.scrollLeft;
    top += at.scrollTop;
  }
  return [left, top];
};

/**
 * A part of a contact that becomes one mark. `entered` holds the blocks it went
 * over, as they were then, and `near` the closest one when it starts beside the text.
 */
type Piece = {
  readonly anchorer: InkAnchorer;
  readonly at: number;
  readonly entered: Map<string, InkAnchorEntry>;
  readonly media?: InkPageBlock;
  readonly near?: InkAnchorEntry | null;
  readonly place: InkXY;
  samples: InkSample[];
  snapped?: 'line' | 'shape' | 'shift';
  readonly start: number;
};

/**
 * Draws with a pen. A change of the page under the stroke ends the mark there,
 * tied to the page as it was, and the pen goes on with a new one.
 */
export const startStroke = (
  { host, painter, placer, presence, previews }: InkStage,
  { brush }: Extract<InkTool, { type: 'draw' }>,
  down: PointerEvent
): InkGesture => {
  const { editor, layer, mounted } = host;
  const radius = brush.size / 2;
  const isHighlighter = isInkHighlighter(brush);
  const path = isHighlighter ? previews.highlight : previews.stroke;
  let piece: Piece | null = null;
  let edge: number | null | undefined;
  let dropBefore = Number.NEGATIVE_INFINITY;
  let savedAt: number | undefined;
  let isCancelled = false;
  let restAt: InkXY | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const draw = (predicted: readonly InkSample[] = []) =>
    drawStroke(path, [...(piece?.samples ?? []), ...predicted], brush);
  const stopRest = () => {
    clearTimeout(timer);
    restAt = null;
  };
  /** Makes a line or a shape of the stroke when the pen stays where it is. */
  const waitForRest = (at: InkXY) => {
    const slack = down.pointerType === 'mouse' ? 2 : 6;
    if (restAt && distance(at, restAt) <= slack) return;
    stopRest();
    restAt = at;
    timer = setTimeout(() => {
      const held = piece && snapHeld(piece.samples);
      if (!piece || !held) return;
      piece.samples = held.samples;
      piece.snapped = held.kind;
      draw();
    }, HOLD_MS);
  };
  const seal = (isCommitting: boolean) => {
    const done = piece;
    stopRest();
    presence.end();
    piece = null;
    if (!done) return;
    const { anchorer, at, entered, media, snapped } = done;
    const [first, ...others] = entered.values();
    const isLevel =
      isHighlighter && first && others.length === 0 && !media && !snapped;
    const samples = isLevel
      ? snapHighlighter(done.samples, first.live)
      : done.samples;
    const anchored = anchorer.anchor(
      { at, brush, samples },
      { isDrawn: true, media }
    );
    const save = () => {
      if (isCancelled) return;
      // One contact is one step to undo.
      const isSameStep = historyOf(editor) && savedAt === editor.state.version;
      const result =
        anchored &&
        editor.updateResult(
          (tx) =>
            anchored.input.blocks.every(({ block }) => findBlock(tx, block)) &&
            inkAdd(tx, anchored.input),
          isSameStep ? { merge: true } : undefined
        );
      if (result?.status === 'committed') {
        savedAt = editor.state.version;
        placer.now();
        if (anchored?.isLoop) painter.flash(anchored.flash);
      }
      if (!piece) draw();
    };
    if (isCommitting) queueMicrotask(save);
    else save();
  };
  /** Seals the stroke when what it is on moved or changed. */
  const check = () => {
    if (!piece) return;
    const { entered, near, place } = piece;
    const frame = frameOf(layer);
    const isHere =
      placeOnPage(mounted.host).every(
        (value, axis) => Math.abs(value - place[axis]) <= 1
      ) &&
      [...entered.values(), ...(near ? [near] : [])].every(
        ({ block, live }) =>
          findBlock(editor, block.id)?.node === block.node &&
          isSameBox(blockBox(block, frame), live.box)
      );
    if (isHere) return;
    seal(true);
    // Events from before the change were aimed at the old page.
    dropBefore = performance.now();
  };
  const placeOf = (event: PointerEvent, frame: InkFrame): InkXY => {
    const { ruler } = inkStateOf(editor).get();
    const at = pointIn(frame, event);
    if (edge === undefined) edge = rulerEdgeAt(at, ruler);
    const [x, y] = edge && ruler.visible ? alongRuler(at, ruler, edge) : at;
    return [roundPixel(x), roundPixel(y)];
  };
  const begin = (at: InkXY, start: number): Piece => {
    const anchorer = createInkAnchorer(host);
    const media = anchorer.mediaAt(at);
    const held = media && anchorer.enter(media);
    const isBeside = !media && anchorer.under([at], radius).length === 0;
    const [closest] = isBeside ? anchorer.nearTo(boundsOf([[at]], radius)) : [];
    return {
      anchorer,
      at: Date.now(),
      entered: new Map(held ? [[held.block.id, held]] : []),
      media,
      near: closest && anchorer.enter(closest.block),
      place: placeOnPage(mounted.host),
      samples: [],
      start,
    };
  };
  const sampleOf = (
    event: PointerEvent,
    at: InkXY,
    { start }: Piece,
    last?: InkSample
  ) => {
    const time = Math.max(last?.[3] ?? 0, event.timeStamp - start);
    return [
      at[0],
      at[1],
      pressureOf(event, at, brush.size, last),
      time,
    ] as const;
  };
  const take = (event: PointerEvent, frame: InkFrame) => {
    if (event.timeStamp < dropBefore) return;
    const at = placeOf(event, frame);
    piece ??= begin(at, event.timeStamp);
    const open = piece;
    const { anchorer, entered, media, samples } = open;
    const last = samples.at(-1);
    if (last && last[0] === at[0] && last[1] === at[1]) return;
    const under = media ? [] : anchorer.under(last ? [last, at] : [at], radius);
    for (const { block } of under) {
      const entry = entered.has(block.id) ? null : anchorer.enter(block);
      if (entry) entered.set(block.id, entry);
    }
    if (open.snapped === 'shape') return;
    const sample = sampleOf(event, at, open, last);
    if (last && (event.shiftKey || open.snapped === 'line')) {
      stopRest();
      open.snapped ??= 'shift';
      open.samples = straightLine(samples[0], sample);
      return;
    }
    open.snapped = undefined;
    samples.push(sample);
    presence.draw(at, brush);
    waitForRest(at);
  };
  take(down, frameOf(layer));
  draw();
  return {
    cancel: () => {
      isCancelled = true;
      piece = null;
      stopRest();
      presence.end();
      draw();
    },
    check: () => {
      piece?.anchorer.forget();
      check();
    },
    end: () => seal(false),
    move: (event, frame) => {
      check();
      for (const each of samplesOf(event)) take(each, frame);
      const predicted: InkSample[] = [];
      const all = event.getPredictedEvents?.() ?? [];
      for (const each of all.slice(0, MAX_PREDICTED)) {
        if (!piece || piece.snapped) break;
        const last = predicted.at(-1) ?? piece.samples.at(-1);
        predicted.push(sampleOf(each, placeOf(each, frame), piece, last));
      }
      draw(predicted);
    },
  };
};

/** How far a pointer goes before it is a drag and not a tap. */
const TAP_REACH = 4;

/** The picked marks that can move or go. */
export const pickedOf = ({ editor }: InkHost, items: readonly InkPlaced[]) => {
  const picked = inkStateOf(editor).get('picked');
  return items.filter(
    ({ digitized, mark: { id } }) =>
      !digitized && picked.includes(id) && inkCanRemoveMark(editor, id)
  );
};

/** Erases what the pointer goes over, once it goes up. Marks fade until then. */
export const startErase = (
  { host, painter, placer }: InkStage,
  tool: InkTool,
  down: PointerEvent,
  frame: InkFrame,
  ring: SVGCircleElement | null
): InkGesture => {
  const eraser = tool.type === 'erase' ? tool : null;
  const radius = (eraser?.size ?? 16) / 2;
  const path: InkXY[] = [];
  const erasing = new Set<string>();
  const rub = (at: InkXY) => {
    const from = path.at(-1) ?? at;
    const hits = placer
      .placed()
      .filter(
        ({ digitized, mark: { brush, id } }) =>
          !digitized &&
          !erasing.has(id) &&
          (eraser?.only !== 'highlighter' || isInkHighlighter(brush)) &&
          inkCanRemoveMark(host.editor, id)
      )
      .filter((item) => touches(item, from, at, radius));
    path.push(at);
    for (const { mark } of hits) erasing.add(mark.id);
    if (hits.length > 0) painter.setLook({ erasing });
    if (ring) {
      setAttributes(ring, { cx: at[0], cy: at[1], display: null, r: radius });
    }
  };
  const cancel = () => {
    painter.setLook({ erasing: new Set() });
    ring?.setAttribute('display', 'none');
  };
  rub(pointIn(frame, down));
  return {
    cancel,
    end: (event, at) => {
      rub(pointIn(at, event));
      const items = placer.placed().filter(({ mark }) => erasing.has(mark.id));
      if (eraser?.mode === 'partial') eraseParts(host, items, path, radius);
      else if (items.length > 0) inkRemove(host.editor, [...erasing]);
      placer.now();
      cancel();
    },
    move: (event, at) => {
      for (const each of samplesOf(event)) rub(pointIn(at, each));
    },
  };
};

/** Moves picked marks with the pointer. All of them find a place where they are dropped, or none moves. */
const startDragging = (
  { host, painter, placer }: InkStage,
  items: readonly InkPlaced[],
  start: InkXY
): InkGesture => {
  const ids = new Set(items.map(({ mark }) => mark.id));
  let isMoved = false;
  const cancel = () => painter.setLook({ drag: null });
  const move = (event: PointerEvent, frame: InkFrame) => {
    const at = pointIn(frame, event);
    const [dx, dy] = [at[0] - start[0], at[1] - start[1]];
    isMoved ||= distance(start, at) >= TAP_REACH;
    if (isMoved) painter.setLook({ drag: { dx, dy, ids } });
    return ([x, y]: InkXY): InkXY => [x + dx, y + dy];
  };
  return {
    cancel,
    end: (event, frame) => {
      const shift = move(event, frame);
      const now = placer.placed().filter(({ mark }) => ids.has(mark.id));
      if (isMoved) moveMarks(host, now, shift, painter.flash, true);
      placer.now();
      cancel();
    },
    move,
  };
};

/** Picks the marks inside a loop or under a tap, or drags those that are picked already. */
export const startLasso = (
  stage: InkStage,
  down: PointerEvent,
  frame: InkFrame
): InkGesture => {
  const { host, placer, previews } = stage;
  const { editor } = host;
  const start = pointIn(frame, down);
  const held = pickedOf(host, placer.placed());
  if (markAt(held, start, 10)) return startDragging(stage, held, start);
  const loop: InkXY[] = [];
  const show = (d: string | null) =>
    setAttributes(previews.stroke, {
      d,
      fill: 'none',
      opacity: 1,
      stroke: d && 'currentColor',
      'stroke-dasharray': d && '4 4',
    });
  const add = (event: PointerEvent, at: InkFrame) => {
    loop.push(pointIn(at, event));
    show(`M${loop.map((point) => point.join(' ')).join('L')}Z`);
  };
  add(down, frame);
  return {
    cancel: () => show(null),
    end: (event, at) => {
      add(event, at);
      show(null);
      const items = placer.placed();
      const isTap = loop.every((point) => distance(point, start) < TAP_REACH);
      const hit = isTap && markAt(items, start, 8);
      const inLoop = hit || isTap ? [] : items;
      const hits = hit ? [hit] : inLoop.filter((item) => isLassoed(item, loop));
      const ids = new Set(hits.map(({ mark }) => mark.id));
      if (isTap && event.shiftKey) {
        // Shift adds a mark to the picked ones, or takes it out.
        for (const id of inkStateOf(editor).get('picked')) {
          if (!ids.delete(id)) ids.add(id);
        }
      }
      inkSetPicked(editor, [...ids]);
    },
    move: (event, at) => {
      for (const each of samplesOf(event)) add(each, at);
    },
  };
};
const LASER_MS = 1200;

/** Draws a trail that fades, and saves nothing. */
export const createInkLaser = (group: SVGGElement, presence: InkPresence) => {
  const [glow, core] = [
    { 'data-ink-laser-glow': '', 'stroke-width': 10 },
    { 'data-ink-laser-core': '', 'stroke-width': 3.5 },
  ].map((own) =>
    svgElement(group, 'path', {
      ...own,
      fill: 'none',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    })
  );
  const tip = svgElement(group, 'circle', {
    'data-ink-laser-tip': '',
    display: 'none',
    fill: '#fff',
    r: 4.5,
    'stroke-width': 2.5,
  });
  let stroke = '';
  let frameId = 0;
  let trail: Array<Readonly<{ at: InkXY; time: number }>> = [];
  const show = () => {
    const now = performance.now();
    trail = trail.filter(({ time }) => now - time < LASER_MS);
    const last = trail.at(-1);
    const light = last ? 1 - (now - last.time) / LASER_MS : 0;
    // A line without a length is not drawn.
    const d = last && `M${trail.map(({ at }) => at.join(' ')).join('L')}h0.1`;
    setAttributes(glow, { d, stroke, 'stroke-opacity': 0.32 * light });
    setAttributes(core, { d, stroke, 'stroke-opacity': 0.95 * light });
    setAttributes(tip, {
      cx: last?.at[0],
      cy: last?.at[1],
      display: last ? null : 'none',
      opacity: light,
      stroke,
    });
    cancelAnimationFrame(frameId);
    if (last && group.isConnected) frameId = requestAnimationFrame(show);
  };
  return (
    { color = '#ef4444' }: Extract<InkTool, { type: 'laser' }>,
    down: PointerEvent,
    frame: InkFrame
  ): InkGesture => {
    const move = (event: PointerEvent, within: InkFrame) => {
      const at = pointIn(within, event);
      const last = trail.at(-1);
      if (last && distance(at, last.at) < 1.5) return;
      trail.push({ at, time: performance.now() });
      presence.point(at, stroke);
      show();
    };
    trail = [];
    stroke = color;
    move(down, frame);
    return {
      cancel: () => {
        trail = [];
        presence.end();
        show();
      },
      end: presence.end,
      move,
    };
  };
};

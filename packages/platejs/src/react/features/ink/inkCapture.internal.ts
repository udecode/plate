import {
  type NodeKey,
  PathApi,
  readShownPreview,
  scheduleAfterCommitNotification,
  subscribeSharedEditorViewState,
} from '../../../facade';
import {
  BaseInkPlugin,
  type InkBrush,
  type InkMarkInput,
  type InkRun,
  type InkSample,
  type InkTool,
} from '../../../features/ink/lib';
import {
  roundPixel,
  roundSample,
} from '../../../features/ink/lib/inkCodec.internal';
import {
  footprintEnters,
  gapAround,
  inkTouchedWords,
  inkWords,
} from '../../../features/ink/lib/inkMatch.internal';
import { type Editor, HistoryPlugin } from '../../core';
import {
  dispatchInkPassthrough,
  focusInkView,
  inkDraws,
  inkPressure,
  inkSamplesOf,
  isStylusEraser,
  isStylusTouch,
  markActiveInkView,
} from './inkInput.internal';
import {
  type InkLayerOrigin,
  type InkMeasuredBlock,
  type InkTextBlock,
  type InkVoidBlock,
  inkBoxOf,
  inkLayerOriginOf,
  inkPointIn,
  inkTextBlocks,
  inkVoidBlocks,
  inkVoidBoxOf,
  inkWordBoxes,
  measureInkBlock,
  sameInkBox,
  sameInkLayout,
} from './inkMeasure.internal';
import { inkOutline } from './inkPaint.internal';
import { type InkLayoutChange, keepsLayouts } from './inkWatch.internal';

type Point = readonly [x: number, y: number];

type Entered = Readonly<{
  block: InkTextBlock;
  direction: InkMarkInput['direction'];
  live: InkMeasuredBlock;
}>;

type EnteredVoid = Readonly<{
  block: InkVoidBlock;
  box: ReturnType<typeof inkBoxOf>;
  direction: InkMarkInput['direction'];
}>;

type Epoch = {
  readonly at: number;
  readonly blocks: Entered[];
  note: Entered | undefined;
  readonly samples: InkSample[];
  snapped: 'hold' | 'shift' | false;
  readonly start: number;
  readonly voidBlock?: EnteredVoid;
};

const HOLD_SNAP_MS = 350;
const HOLD_SNAP_RADIUS = 6;
const HOLD_SNAP_MIN_LENGTH = 28;
const HOLD_SNAP_MIN_STRAIGHTNESS = 0.88;
const AXIS_SNAP_SLOPE = Math.tan((8 * Math.PI) / 180);
const STRAIGHT_STEP_PX = 12;

const snapAxisEndpoint = (start: Point, end: Point): Point => {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];

  if (
    Math.abs(dx) >= Math.abs(dy) &&
    Math.abs(dy) <= Math.abs(dx) * AXIS_SNAP_SLOPE
  ) {
    return [roundPixel(end[0]), roundPixel(start[1])];
  }
  if (
    Math.abs(dy) > Math.abs(dx) &&
    Math.abs(dx) <= Math.abs(dy) * AXIS_SNAP_SLOPE
  ) {
    return [roundPixel(start[0]), roundPixel(end[1])];
  }

  return [roundPixel(end[0]), roundPixel(end[1])];
};

const canStraightenStroke = (samples: readonly InkSample[]): boolean => {
  if (samples.length < 3) return false;

  const first = samples[0];
  const last = samples.at(-1);

  if (!last) return false;
  const dx = last[0] - first[0];
  const dy = last[1] - first[1];
  const chord = Math.hypot(dx, dy);

  if (chord < HOLD_SNAP_MIN_LENGTH) return false;

  let pathLength = 0;
  let maxDeviation = 0;

  for (let i = 1; i < samples.length; i += 1) {
    const prev = samples[i - 1];
    const curr = samples[i];

    pathLength += Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
    const cross = Math.abs(
      dx * (curr[1] - first[1]) - dy * (curr[0] - first[0])
    );
    const deviation = cross / chord;

    if (deviation > maxDeviation) maxDeviation = deviation;
  }

  if (pathLength === 0 || chord / pathLength < HOLD_SNAP_MIN_STRAIGHTNESS) {
    return false;
  }

  return maxDeviation <= Math.max(12, chord * 0.14);
};

const buildStraightSamples = (
  start: InkSample,
  endPoint: Point,
  endPressure: number,
  endTime: number
): InkSample[] => {
  const dist = Math.hypot(endPoint[0] - start[0], endPoint[1] - start[1]);
  const steps = Math.max(2, Math.ceil(dist / STRAIGHT_STEP_PX));
  const safeEndTime = Math.max(start[3], endTime);
  const next: InkSample[] = [];

  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const prevTime = next.at(-1)?.[3] ?? start[3];
    const rawTime = start[3] + (safeEndTime - start[3]) * t;

    next.push(
      roundSample([
        start[0] + (endPoint[0] - start[0]) * t,
        start[1] + (endPoint[1] - start[1]) * t,
        start[2] + (endPressure - start[2]) * t,
        Math.max(prevTime, rawTime),
      ])
    );
  }

  return next;
};

const heldBy = (epoch: Epoch) =>
  epoch.blocks.length > 0 || !epoch.note ? epoch.blocks : [epoch.note];

const lineStart = (live: InkMeasuredBlock, index: number) =>
  index === 0 ? 0 : live.lines[index - 1].end;

const UNDERLINE_MAX_HEIGHT = 16;
const UNDERLINE_MAX_UPWARD_REACH = 22;

const underlineFallbackRuns = (
  live: InkMeasuredBlock,
  points: readonly Point[],
  radius: number
): InkRun[] => {
  if (points.length === 0 || live.lines.length === 0) return [];

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const boundsWidth = maxX - minX;
  const boundsHeight = maxY - minY;

  if (boundsHeight >= UNDERLINE_MAX_HEIGHT || boundsWidth <= boundsHeight * 2) {
    return [];
  }

  let bestIndex = -1;
  let bestBottom = Number.NEGATIVE_INFINITY;

  for (const [index, line] of live.lines.entries()) {
    const lineTop = live.box.top + line.top;
    const lineBottom = lineTop + line.height;
    const gap = Math.max(0, minY - lineBottom);
    const maxReach = Math.min(UNDERLINE_MAX_UPWARD_REACH, line.height);

    if (lineTop < minY && gap <= maxReach && lineBottom > bestBottom) {
      bestBottom = lineBottom;
      bestIndex = index;
    }
  }

  if (bestIndex === -1) return [];

  const targetLine = live.lines[bestIndex];
  const targetStart = lineStart(live, bestIndex);
  const targetMidY = live.box.top + targetLine.top + targetLine.height / 2;
  const shifted: Point[] = points.map(([x]) => [x, targetMidY]);

  return (inkTouchedWords(live, shifted, radius) ?? []).flatMap(
    ([start, end]) => {
      const from = Math.max(start, targetStart);
      const to = Math.min(end, targetLine.end);
      const box = from < to ? live.measure(from, to) : undefined;

      return box
        ? [{ end: to, left: box.left, start: from, width: box.width }]
        : [];
    }
  );
};

const runsOf = (
  live: InkMeasuredBlock,
  points: readonly Point[],
  radius: number
): InkRun[] => {
  const runs = (inkTouchedWords(live, points, radius) ?? []).flatMap(
    ([start, end]) =>
      live.lines.flatMap((line, index) => {
        const from = Math.max(start, lineStart(live, index));
        const to = Math.min(end, line.end);
        const box = from < to ? live.measure(from, to) : undefined;

        return box
          ? [{ end: to, left: box.left, start: from, width: box.width }]
          : [];
      })
  );

  if (runs.length > 0) return runs;

  const underlineRuns = underlineFallbackRuns(live, points, radius);

  if (underlineRuns.length > 0) return underlineRuns;

  const index = live.lines.findIndex((line) =>
    footprintEnters(points, radius, {
      ...line,
      left: live.box.left + line.left,
      top: live.box.top + line.top,
    })
  );

  if (index === -1) return [];

  const middle =
    points.reduce((sum, [x]) => sum + x, 0) / points.length - live.box.left;
  let offset = lineStart(live, index);

  for (const { offset: after, word } of placesOnLine(live, index)) {
    if (word && word.left + word.width / 2 < middle) offset = after;
  }

  const place = placeAt(live, offset);

  return place
    ? [{ end: offset, left: place.left, start: offset, width: place.width }]
    : [];
};

const placesOnLine = (live: InkMeasuredBlock, index: number) => {
  const start = lineStart(live, index);
  const { end } = live.lines[index];

  return [
    { offset: start, word: undefined },
    ...inkWords(live.text)
      .filter(([from]) => from >= start && from < end)
      .map(([from, to]) => ({
        offset: Math.min(to, end),
        word: live.measure(from, Math.min(to, end)),
      })),
  ];
};

const placeAt = (live: InkMeasuredBlock, offset: number) =>
  live.measure(...gapAround(live.text, offset)) ?? live.measure(offset, offset);

const readSealBoxes = (live: InkMeasuredBlock) => {
  inkWordBoxes(live);
  for (const index of live.lines.keys()) {
    for (const { offset } of placesOnLine(live, index)) placeAt(live, offset);
  }
};

const marginOf = (
  live: InkMeasuredBlock,
  points: readonly Point[],
  radius: number
) => {
  const xs = points.map(([x]) => x);
  const left = Math.min(...xs) - radius;
  const right = Math.max(...xs) + radius;
  const edge = live.box.left + live.box.width;

  if (right <= live.box.left) {
    return { reach: live.box.left - left, side: 'left' as const };
  }
  if (left >= edge) return { reach: right - edge, side: 'right' as const };

  return undefined;
};

const hasStylusTouch = (event: TouchEvent) =>
  Array.from(event.changedTouches).some(isStylusTouch) ||
  Array.from(event.touches).some(isStylusTouch);

export const attachInkCapture = ({
  editor,
  fingerDraws = () => false,
  highlightPreview,
  holdPreviewUntilPaint = false,
  layer,
  onPenDown,
  preview,
  tool,
  view,
}: Readonly<{
  editor: Editor;
  fingerDraws?: () => boolean;
  highlightPreview?: SVGPathElement;
  holdPreviewUntilPaint?: boolean;
  layer: HTMLElement;
  onPenDown?: () => void;
  preview: SVGPathElement;
  tool: () => InkTool | null;
  view: Editor;
}>) => {
  let contact: Readonly<{
    brush: InkBrush;
    pointerId: number;
    pointerType: string;
    tool: InkTool;
  }> | null = null;
  let epoch: Epoch | null = null;
  let blocks: Array<
    Readonly<{ block: InkTextBlock; box: ReturnType<typeof inkBoxOf> }>
  > | null = null;
  let voidTargets: Array<
    Readonly<{
      block: InkVoidBlock;
      box: ReturnType<typeof inkBoxOf> | undefined;
      outer: ReturnType<typeof inkBoxOf>;
    }>
  > | null = null;
  let changedSinceCut = new Map<NodeKey, number>();
  let dropBefore = Number.NEGATIVE_INFINITY;
  let savedAt: number | undefined;
  let dwellTimer: ReturnType<typeof setTimeout> | null = null;
  let dwellPoint: Point | null = null;
  let pendingPreview = false;
  let pendingMarkId: string | null = null;

  const clearDwell = () => {
    if (dwellTimer !== null) {
      clearTimeout(dwellTimer);
      dwellTimer = null;
    }
    dwellPoint = null;
  };

  const scheduleDwell = (point: Point) => {
    if (
      dwellPoint &&
      Math.hypot(point[0] - dwellPoint[0], point[1] - dwellPoint[1]) <=
        HOLD_SNAP_RADIUS
    ) {
      return;
    }
    clearDwell();
    dwellPoint = point;
    dwellTimer = setTimeout(() => {
      dwellTimer = null;
      if (!contact || !epoch || epoch.snapped) return;
      if (!canStraightenStroke(epoch.samples)) return;

      const first = epoch.samples[0];
      const last = epoch.samples.at(-1);

      if (!last) return;
      const snappedEnd = snapAxisEndpoint(
        [first[0], first[1]],
        [last[0], last[1]]
      );

      epoch.samples.splice(
        0,
        epoch.samples.length,
        ...buildStraightSamples(first, snappedEnd, last[2], last[3])
      );
      epoch.snapped = 'hold';
      draw();
    }, HOLD_SNAP_MS);
  };

  const originOf = (): InkLayerOrigin | null => inkLayerOriginOf(layer);

  const blocksAt = (origin: InkLayerOrigin) => {
    blocks ??= inkTextBlocks(view).map((block) => ({
      block,
      box: inkBoxOf(block.element, origin),
    }));

    return blocks;
  };

  const voidTargetsAt = (origin: InkLayerOrigin) => {
    voidTargets ??= inkVoidBlocks(view).map((block) => ({
      block,
      box: inkVoidBoxOf(block.element, origin),
      outer: inkBoxOf(block.element, origin),
    }));

    return voidTargets;
  };

  const pointInBox = ([x, y]: Point, box: ReturnType<typeof inkBoxOf>) =>
    x >= box.left &&
    x <= box.left + box.width &&
    y >= box.top &&
    y <= box.top + box.height;

  const voidTargetAt = (point: Point, origin: InkLayerOrigin) => {
    const targets = voidTargetsAt(origin);
    const visual = targets.find(
      (target) => target.box !== undefined && pointInBox(point, target.box)
    );

    if (visual?.box) {
      return {
        hit: {
          block: visual.block,
          box: visual.box,
          direction:
            getComputedStyle(visual.block.element).direction === 'rtl'
              ? ('rtl' as const)
              : ('ltr' as const),
        },
        kind: 'void' as const,
      };
    }
    if (targets.some((target) => pointInBox(point, target.outer))) {
      return { kind: 'outside-void-box' as const };
    }

    return undefined;
  };

  const enter = (
    block: InkTextBlock,
    origin: InkLayerOrigin
  ): Entered | undefined => {
    const live = measureInkBlock(block.element, block.text, origin);

    if (live) readSealBoxes(live);

    return (
      live && {
        block,
        direction:
          getComputedStyle(block.element).direction === 'rtl' ? 'rtl' : 'ltr',
        live,
      }
    );
  };

  const clearPreview = () => {
    pendingPreview = false;
    pendingMarkId = null;
    preview.setAttribute('d', '');
    highlightPreview?.setAttribute('d', '');
  };

  const draw = () => {
    if (!contact || !epoch) {
      if (!pendingPreview) clearPreview();

      return;
    }

    pendingPreview = false;
    pendingMarkId = null;

    const activePreview =
      contact.brush.opacity < 1 && highlightPreview
        ? highlightPreview
        : preview;
    const inactivePreview =
      activePreview === preview ? highlightPreview : preview;

    inactivePreview?.setAttribute('d', '');
    activePreview.setAttribute('fill', contact.brush.color);
    activePreview.setAttribute('opacity', String(contact.brush.opacity));
    activePreview.setAttribute(
      'd',
      inkOutline(epoch.samples, contact.brush, { last: false })
    );
  };

  const nearestTo = (
    [, y]: Point,
    origin: InkLayerOrigin
  ): Entered | undefined => {
    const [nearest] = blocksAt(origin)
      .map((candidate) => ({
        ...candidate,
        distance: Math.max(
          candidate.box.top - y,
          y - candidate.box.top - candidate.box.height,
          0
        ),
      }))
      .sort((a, b) => a.distance - b.distance);

    return nearest && enter(nearest.block, origin);
  };

  const inputOf = (done: Epoch, brush: InkBrush): InkMarkInput | undefined => {
    if (done.voidBlock) {
      const { block, box, direction } = done.voidBlock;

      return {
        at: done.at,
        blocks: [
          {
            block: block.id,
            height: box.height,
            left: box.left,
            lines: [],
            runs: [],
            text: '',
            top: box.top,
            width: box.width,
          },
        ],
        brush,
        direction,
        samples: done.samples,
      };
    }

    const points = done.samples.map(([x, y]): Point => [x, y]);
    const radius = brush.size / 2;
    const entered = heldBy(done);
    const [first] = entered;

    if (!first) return undefined;

    const margin =
      done.blocks.length === 0
        ? marginOf(first.live, points, radius)
        : undefined;

    return {
      at: done.at,
      blocks: entered.map(({ block, live }) => ({
        block: block.id,
        height: live.box.height,
        left: live.box.left,
        lines: live.lines,
        runs: margin ? [] : runsOf(live, points, radius),
        text: live.text,
        top: live.box.top,
        voids: block.voids,
        width: live.box.width,
      })),
      brush,
      direction: first.direction,
      ...(margin ? { margin } : {}),
      samples: done.samples,
    };
  };

  const seal = (): boolean => {
    clearDwell();
    const done = epoch;

    epoch = null;
    if (!done) return false;

    if (
      done.snapped &&
      !done.voidBlock &&
      contact &&
      done.samples.length >= 2
    ) {
      const origin = originOf();
      const radius = contact.brush.size / 2;
      const points = done.samples.map(([x, y]): Point => [x, y]);

      if (origin) {
        for (const { block, box } of blocksAt(origin)) {
          if (
            !done.blocks.some((entered) => entered.block.key === block.key) &&
            footprintEnters(points, radius, box)
          ) {
            const entered = enter(block, origin);

            if (entered) done.blocks.push(entered);
          }
        }
        if (done.blocks.length === 0 && !done.note) {
          done.note = nearestTo(points[0], origin);
        }
      }
    }

    const input = contact && inputOf(done, contact.brush);

    if (!contact || !input) return false;

    const by = contact.tool;

    scheduleAfterCommitNotification(editor, () => {
      let addedId: string | null = null;

      try {
        if (tool() !== by) return;

        const tracked = editor.plugin(HistoryPlugin).installed;
        const joins = tracked && savedAt === editor.read.history().revision;

        editor.update((tx) => {
          if (!input.blocks.every((block) => tx.nodes.byId(block.block))) {
            return;
          }
          if (joins) tx.history.merge();
          addedId = tx.plugin(BaseInkPlugin).add(input) ?? null;
        });
        if (addedId !== null) {
          savedAt = tracked ? editor.read.history().revision : undefined;
          if (pendingPreview) pendingMarkId = addedId;
        }
      } finally {
        if (addedId === null && pendingPreview) {
          clearPreview();
        }
      }
    });

    return true;
  };

  const cutAt = (time: number) => {
    dropBefore = Math.max(dropBefore, time);
    changedSinceCut = new Map(
      [...changedSinceCut].filter(([, at]) => at > dropBefore)
    );
  };

  const sealOnChange = () => {
    if (!contact) return;
    if (tool() !== contact.tool) {
      cancel();

      return;
    }
    seal();
    cutAt(performance.now());
    clearPreview();
  };

  const heldMoved = (
    open: Epoch,
    origin: InkLayerOrigin,
    change: InkLayoutChange
  ) => {
    if (open.voidBlock) {
      const now = inkVoidBoxOf(open.voidBlock.block.element, origin);

      return !now || !sameInkBox(open.voidBlock.box, now);
    }

    return heldBy(open).some(({ block, live }) =>
      keepsLayouts(change)
        ? !sameInkBox(live.box, inkBoxOf(block.element, origin))
        : !sameInkLayout(
            live,
            measureInkBlock(block.element, block.text, origin)
          )
    );
  };

  const changedAt = (block: Pick<InkTextBlock, 'path'>) =>
    block.path.flatMap((_, at) => {
      const key = view.key(block.path.slice(0, at + 1));
      const time = key === null ? undefined : changedSinceCut.get(key);

      return time === undefined ? [] : [time];
    });

  const take = (
    event: PointerEvent,
    origin: InkLayerOrigin,
    initialVoid?: EnteredVoid
  ) => {
    if (!contact || event.timeStamp < dropBefore) return;

    const [rawX, rawY] = inkPointIn(event.clientX, event.clientY, origin);
    const point: Point = [roundPixel(rawX), roundPixel(rawY)];
    const [previous] = epoch?.samples.slice(-1) ?? [];
    const { brush } = contact;
    const radius = brush.size / 2;

    if (previous && previous[0] === point[0] && previous[1] === point[1]) {
      return;
    }

    const activeVoid = epoch?.voidBlock ?? initialVoid;

    if (activeVoid) {
      const open = epoch ?? {
        at: Date.now(),
        blocks: [],
        note: undefined,
        samples: [],
        snapped: false as const,
        start: event.timeStamp,
        voidBlock: activeVoid,
      };
      const [last] = open.samples.slice(-1);
      const nextPressure = inkPressure(
        event,
        last && {
          distance: Math.hypot(point[0] - last[0], point[1] - last[1]),
          pressure: last[2],
        },
        brush.size
      );
      const nextTime = Math.max(last?.[3] ?? 0, event.timeStamp - open.start);

      epoch = open;
      if (
        open.samples.length > 0 &&
        (event.shiftKey || open.snapped === 'hold')
      ) {
        clearDwell();
        if (event.shiftKey && open.snapped !== 'hold') open.snapped = 'shift';

        const first = open.samples[0];
        const snappedEnd = snapAxisEndpoint([first[0], first[1]], point);

        open.samples.splice(
          0,
          open.samples.length,
          ...buildStraightSamples(first, snappedEnd, nextPressure, nextTime)
        );

        return;
      }
      if (open.snapped === 'shift' && !event.shiftKey) {
        open.snapped = false;
      }
      open.samples.push(
        roundSample([point[0], point[1], nextPressure, nextTime])
      );
      if (!open.snapped) scheduleDwell(point);

      return;
    }

    const entering = (segment: readonly Point[]) =>
      blocksAt(origin).filter(
        ({ block, box }) =>
          !epoch?.blocks.some((entered) => entered.block.key === block.key) &&
          footprintEnters(segment, radius, box)
      );

    const changes = entering(
      previous ? [[previous[0], previous[1]], point] : [point]
    ).flatMap(({ block }) => changedAt(block));

    if (changes.length > 0) {
      seal();
      if (!holdOrEnd(event)) return;
      cutAt(Math.max(...changes));
      if (event.timeStamp < dropBefore) return;
    }

    const open = epoch ?? {
      at: Date.now(),
      blocks: [],
      note: undefined,
      samples: [],
      snapped: false as const,
      start: event.timeStamp,
    };
    const [last] = open.samples.slice(-1);
    const segment: Point[] = last ? [[last[0], last[1]], point] : [point];

    epoch = open;
    for (const { block } of entering(segment)) {
      const entered = enter(block, origin);

      if (entered) open.blocks.push(entered);
    }
    if (open.samples.length === 0 && open.blocks.length === 0) {
      open.note = nearestTo(point, origin);
    }

    const nextPressure = inkPressure(
      event,
      last && {
        distance: Math.hypot(point[0] - last[0], point[1] - last[1]),
        pressure: last[2],
      },
      brush.size
    );
    const nextTime = Math.max(last?.[3] ?? 0, event.timeStamp - open.start);

    if (
      open.samples.length > 0 &&
      (event.shiftKey || open.snapped === 'hold')
    ) {
      clearDwell();
      if (event.shiftKey && open.snapped !== 'hold') open.snapped = 'shift';

      const first = open.samples[0];
      const snappedEnd = snapAxisEndpoint([first[0], first[1]], point);

      open.samples.splice(
        0,
        open.samples.length,
        ...buildStraightSamples(first, snappedEnd, nextPressure, nextTime)
      );

      return;
    }
    if (open.snapped === 'shift' && !event.shiftKey) {
      open.snapped = false;
    }
    open.samples.push(
      roundSample([point[0], point[1], nextPressure, nextTime])
    );
    if (!open.snapped) scheduleDwell(point);
  };

  const cancel = () => {
    clearDwell();
    epoch = null;
    contact = null;
    changedSinceCut = new Map();
    clearPreview();
  };

  const onTouch = (event: TouchEvent) => {
    if (event.defaultPrevented || !event.cancelable || !tool()) return;
    if (fingerDraws() || hasStylusTouch(event)) {
      // native-override: block touch scroll and selection callouts during active stylus or finger-draw ink input
      event.preventDefault();
    }
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'pen') {
      if (contact?.pointerType === 'touch') cancel();
      onPenDown?.();
    }
    if (event.defaultPrevented) return;

    const current = tool();

    if (current?.type !== 'draw') return;

    if (!inkDraws(event, contact !== null, fingerDraws())) return;

    if (
      contact === null &&
      event.button === 0 &&
      !isStylusEraser(event) &&
      dispatchInkPassthrough(event, layer)
    ) {
      return;
    }

    const origin = originOf();

    if (!origin) return;

    voidTargets = null;
    const voidHit = voidTargetAt(
      inkPointIn(event.clientX, event.clientY, origin),
      origin
    );

    if (voidHit?.kind === 'outside-void-box') return;

    // native-override: keep active draw strokes from starting browser text selection, drags, or caret focus in the editable
    event.preventDefault();
    markActiveInkView(layer.ownerDocument, view);
    clearPreview();
    contact = {
      brush: current.brush,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      tool: current,
    };
    savedAt = undefined;
    changedSinceCut = new Map();
    dropBefore = Number.NEGATIVE_INFINITY;
    try {
      layer.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic or ended pointers cannot be captured.
    }
    take(event, origin, voidHit?.hit);
    draw();
  };
  const holdOrEnd = (event: PointerEvent) => {
    if (event.pointerId !== contact?.pointerId) return false;
    if (tool() === contact.tool) return true;
    cancel();

    return false;
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!holdOrEnd(event)) return;

    const origin = originOf();

    if (!origin) return;
    if (epoch && heldMoved(epoch, origin, 'boxes')) {
      blocks = null;
      voidTargets = null;
      sealOnChange();
    }
    for (const sample of inkSamplesOf(event)) {
      if (!holdOrEnd(event)) return;
      const sampleOrigin = originOf();

      if (!sampleOrigin) return;
      take(sample, sampleOrigin);
    }
    draw();
  };
  const finishContact = (event: PointerEvent, focusOnMouse: boolean) => {
    if (!holdOrEnd(event)) return;
    let sealed = false;

    if (holdPreviewUntilPaint) {
      pendingPreview = true;
      pendingMarkId = null;
    }
    try {
      sealed = seal();
    } finally {
      contact = null;
      if (!holdPreviewUntilPaint || !sealed) {
        clearPreview();
      }
    }
    if (focusOnMouse && event.pointerType === 'mouse') {
      focusInkView(view, layer);
    }
  };
  const onPointerUp = (event: PointerEvent) => {
    finishContact(event, true);
  };
  const onLostPointerCapture = (event: PointerEvent) => {
    finishContact(event, false);
  };
  const onPointerCancel = (event: PointerEvent) => {
    if (event.pointerId === contact?.pointerId) cancel();
  };

  const unsubscribe = view.subscribeCommit(({ changed }) => {
    blocks = null;
    voidTargets = null;
    if (!contact) return;
    if (tool() !== contact.tool || readShownPreview(view) !== undefined) {
      cancel();

      return;
    }

    const paths = changed.paths(view.read.view.root());

    if (paths.length === 0) return;
    const heldBlocks: ReadonlyArray<Readonly<{ key: NodeKey }>> =
      epoch?.voidBlock
        ? [epoch.voidBlock.block]
        : epoch
          ? heldBy(epoch).map(({ block }) => block)
          : [];

    if (
      heldBlocks.some((block) => {
        const path = view.read.nodes.get(block.key)?.[1];

        return !path || paths.some((at) => PathApi.compare(at, path) <= 0);
      })
    ) {
      sealOnChange();

      return;
    }

    const time = performance.now();

    for (const path of paths) {
      for (let at = 1; at <= path.length; at++) {
        const key = view.key(path.slice(0, at));

        if (key) changedSinceCut.set(key, time);
      }
    }
  });
  const unsubscribeView = subscribeSharedEditorViewState(
    view,
    'authored',
    () => {
      blocks = null;
      voidTargets = null;
      if (contact && readShownPreview(view) !== undefined) cancel();
    }
  );
  layer.addEventListener('touchstart', onTouch, { passive: false });
  layer.addEventListener('touchmove', onTouch, { passive: false });
  layer.addEventListener('pointerdown', onPointerDown);
  layer.addEventListener('pointermove', onPointerMove);
  layer.addEventListener('pointerup', onPointerUp);
  layer.addEventListener('pointercancel', onPointerCancel);
  layer.addEventListener('lostpointercapture', onLostPointerCapture);

  return {
    cancel,
    cancelTouch: () => {
      if (contact?.pointerType === 'touch') cancel();
    },
    detach: () => {
      cancel();
      unsubscribe();
      unsubscribeView();
      layer.removeEventListener('touchstart', onTouch);
      layer.removeEventListener('touchmove', onTouch);
      layer.removeEventListener('pointerdown', onPointerDown);
      layer.removeEventListener('pointermove', onPointerMove);
      layer.removeEventListener('pointerup', onPointerUp);
      layer.removeEventListener('pointercancel', onPointerCancel);
      layer.removeEventListener('lostpointercapture', onLostPointerCapture);
    },
    layoutChanged: (change: InkLayoutChange) => {
      blocks = null;
      voidTargets = null;
      if (!epoch) {
        sealOnChange();

        return;
      }

      const origin = originOf();

      if (!origin || heldMoved(epoch, origin, change)) sealOnChange();
    },
    onPainted: () => {
      if (pendingPreview && pendingMarkId !== null) {
        clearPreview();
      }
    },
  };
};

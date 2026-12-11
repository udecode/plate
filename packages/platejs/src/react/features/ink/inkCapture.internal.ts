import {
  type NodeKey,
  PathApi,
  readShownPreview,
  scheduleAfterCommitNotification,
  subscribeSharedEditorViewState,
} from '../../../facade';
import {
  BaseInkPlugin,
  type InkBox,
  type InkBrush,
  type InkRulerState,
  type InkSample,
  type InkTool,
} from '../../../features/ink/lib';
import {
  effectiveInkBrushOpacity,
  isInkHighlighter,
} from '../../../features/ink/lib/inkBrushStyle.internal';
import {
  roundPixel,
  roundSample,
} from '../../../features/ink/lib/inkCodec.internal';
import { footprintEnters } from '../../../features/ink/lib/inkMatch.internal';
import { type Editor, HistoryPlugin } from '../../core';
import {
  type EnteredTextBlock,
  type EnteredVoidBlock,
  type InkPoint2D,
  buildAnchoredCapture,
  pointInBox,
  readSealBoxes,
} from './inkAnchorCapture.internal';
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
  inkBoxOf,
  inkLayerOriginOf,
  inkPointIn,
  inkTextBlocks,
  inkVoidBlocks,
  inkVoidBoxOf,
  measureInkBlock,
  sameInkBox,
  sameInkLayout,
  type InkLayerOrigin,
  type InkTextBlock,
  type InkVoidBlock,
} from './inkMeasure.internal';
import { inkOutline } from './inkPaint.internal';
import {
  projectPointToInkRulerEdge,
  snapPointToInkRuler,
} from './InkRuler.internal';
import {
  clipCandidateBox,
  type InkElementBoxes,
} from './inkScrollClip.internal';
import {
  buildStraightSamples,
  HOLD_SNAP_MS,
  HOLD_SNAP_RADIUS,
  snapAxisEndpoint,
  snapHeldStroke,
  snapHighlighterSamples,
} from './inkShapes.internal';
import { type InkLayoutChange, keepsLayouts } from './inkWatch.internal';

type Point = InkPoint2D;
type Entered = EnteredTextBlock;
type EnteredVoid = EnteredVoidBlock;

type Epoch = {
  readonly at: number;
  readonly blocks: Entered[];
  note: Entered | undefined;
  readonly samples: InkSample[];
  snapped: 'hold' | 'shift' | false;
  readonly start: number;
  readonly voidBlock?: EnteredVoid;
};

const heldBy = (epoch: Epoch) =>
  epoch.blocks.length > 0 || !epoch.note ? epoch.blocks : [epoch.note];

const hasStylusTouch = (event: TouchEvent) =>
  Array.from(event.changedTouches).some(isStylusTouch) ||
  Array.from(event.touches).some(isStylusTouch);

export const attachInkCapture = ({
  editor,
  fingerDraws = () => false,
  highlightPreview,
  holdPreviewUntilPaint = false,
  layer,
  onAnchorFlash,
  onPenDown,
  onStrokeEnd,
  onStrokePoint,
  preview,
  ruler,
  tool,
  view,
}: Readonly<{
  editor: Editor;
  fingerDraws?: () => boolean;
  highlightPreview?: SVGPathElement;
  holdPreviewUntilPaint?: boolean;
  layer: HTMLElement;
  onAnchorFlash?: (rects: readonly InkBox[]) => void;
  onPenDown?: () => void;
  onStrokeEnd?: () => void;
  onStrokePoint?: (x: number, y: number, brush: InkBrush) => void;
  preview: SVGPathElement;
  ruler?: () => InkRulerState;
  tool: () => InkTool | null;
  view: Editor;
}>) => {
  let contact: {
    brush: InkBrush;
    pointerId: number;
    pointerType: string;
    rulerEdge?: -1 | 1 | null;
    tool: InkTool;
  } | null = null;
  let epoch: Epoch | null = null;
  let blocks: Array<
    Readonly<{ block: InkTextBlock; box: ReturnType<typeof inkBoxOf> }>
  > | null = null;
  let voidTargets: Array<
    Readonly<{
      block: InkVoidBlock;
      box: ReturnType<typeof inkBoxOf> | undefined;
      hitBox: ReturnType<typeof inkBoxOf> | undefined;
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
  let predictedSamples: InkSample[] = [];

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

      const snapped = snapHeldStroke(epoch.samples);

      if (!snapped) return;

      epoch.samples.splice(0, epoch.samples.length, ...snapped);
      epoch.snapped = 'hold';
      draw();
    }, HOLD_SNAP_MS);
  };

  const originOf = (): InkLayerOrigin | null => inkLayerOriginOf(layer);
  const editableOf = (): HTMLElement | null => {
    const rootKey = view.key([]);
    const node = rootKey ? view.api.dom.resolveDOMNode(rootKey) : null;

    return node instanceof HTMLElement ? node : null;
  };

  const blocksAt = (origin: InkLayerOrigin) => {
    if (!blocks) {
      const editable = editableOf();
      const clipCache = new Map<Element, InkElementBoxes>();

      blocks = inkTextBlocks(view).flatMap((block) => {
        const box = clipCandidateBox(
          block.element,
          inkBoxOf(block.element, origin),
          origin,
          editable,
          clipCache
        );

        return box ? [{ block, box }] : [];
      });
    }

    return blocks;
  };

  const voidTargetsAt = (origin: InkLayerOrigin) => {
    if (!voidTargets) {
      const editable = editableOf();
      const clipCache = new Map<Element, InkElementBoxes>();

      voidTargets = inkVoidBlocks(view).flatMap((block) => {
        const rawOuter = inkBoxOf(block.element, origin);
        const outer = clipCandidateBox(
          block.element,
          rawOuter,
          origin,
          editable,
          clipCache
        );

        if (!outer) return [];

        const rawBox = inkVoidBoxOf(block.element, origin);
        const hitBox =
          rawBox &&
          (clipCandidateBox(
            block.element,
            rawBox,
            origin,
            editable,
            clipCache
          ) ??
            undefined);

        return [{ block, box: rawBox, hitBox, outer }];
      });
    }

    return voidTargets;
  };

  const voidTargetAt = (point: Point, origin: InkLayerOrigin) => {
    const targets = voidTargetsAt(origin);
    const visual = targets.find(
      (target) =>
        target.hitBox !== undefined &&
        target.box !== undefined &&
        pointInBox(point, target.hitBox)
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
    const outer = targets.find((target) => pointInBox(point, target.outer));

    if (!outer) return undefined;
    if (outer.hitBox === undefined || outer.box === undefined) {
      return { kind: 'outside-void-box' as const };
    }
    if (blocksAt(origin).length === 0) {
      return {
        hit: {
          block: outer.block,
          box: outer.box,
          direction:
            getComputedStyle(outer.block.element).direction === 'rtl'
              ? ('rtl' as const)
              : ('ltr' as const),
        },
        kind: 'void' as const,
      };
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
    predictedSamples = [];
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
      isInkHighlighter(contact.brush) && highlightPreview
        ? highlightPreview
        : preview;
    const inactivePreview =
      activePreview === preview ? highlightPreview : preview;
    const previewSamples =
      predictedSamples.length > 0 && !epoch.snapped
        ? [...epoch.samples, ...predictedSamples]
        : epoch.samples;

    inactivePreview?.setAttribute('d', '');
    activePreview.setAttribute('fill', contact.brush.color);
    activePreview.setAttribute(
      'opacity',
      String(effectiveInkBrushOpacity(contact.brush))
    );
    activePreview.setAttribute(
      'd',
      inkOutline(previewSamples, contact.brush, { last: false })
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

  const anchorOf = (done: Epoch, brush: InkBrush) => {
    const origin = originOf();

    return buildAnchoredCapture({
      allowMargin: done.blocks.length === 0,
      at: done.at,
      blocksAtOrigin: () => (origin ? blocksAt(origin) : []),
      brush,
      enterBlock: (block) => (origin ? enter(block, origin) : undefined),
      entered: heldBy(done),
      samples: done.samples,
      voidBlock: done.voidBlock,
    });
  };

  const seal = (): boolean => {
    clearDwell();
    onStrokeEnd?.();
    const done = epoch;

    epoch = null;
    if (!done) return false;

    if (
      contact &&
      contact.brush.opacity < 1 &&
      !done.snapped &&
      !done.voidBlock &&
      done.blocks.length === 1
    ) {
      const snapped = snapHighlighterSamples(
        done.samples,
        done.blocks[0].live.lines,
        done.blocks[0].live.box.top
      );

      if (snapped) {
        done.samples.splice(0, done.samples.length, ...snapped);
      }
    }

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
        done.blocks.splice(
          0,
          done.blocks.length,
          ...done.blocks.filter(({ live }) =>
            footprintEnters(points, radius, live.box)
          )
        );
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

    const anchored = contact && anchorOf(done, contact.brush);

    if (!contact || !anchored) return false;

    const { flashRects, input, isEnclosure } = anchored;
    const by = contact.tool;

    scheduleAfterCommitNotification(editor, () => {
      let addedId: string | null = null;

      try {
        if (detached || tool() !== by) return;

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
          if (isEnclosure && flashRects.length > 0) {
            onAnchorFlash?.(flashRects);
          }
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

  let detached = false;

  const appendSample = (
    open: Epoch,
    event: PointerEvent,
    point: Point,
    brush: InkBrush
  ) => {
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
    onStrokePoint?.(point[0], point[1], brush);
    if (!open.snapped) scheduleDwell(point);
  };

  const take = (
    event: PointerEvent,
    origin: InkLayerOrigin,
    initialVoid?: EnteredVoid
  ) => {
    if (!contact || event.timeStamp < dropBefore) return;

    const [rawX, rawY] = inkPointIn(event.clientX, event.clientY, origin);
    const rulerState = ruler?.();
    let snappedX = rawX;
    let snappedY = rawY;

    if (rulerState?.visible) {
      if (contact.rulerEdge === undefined && !epoch) {
        const hit = snapPointToInkRuler(rawX, rawY, rulerState);

        contact.rulerEdge = hit ? hit.edge : null;
        if (hit) {
          [snappedX, snappedY] = hit.point;
        }
      } else if (contact.rulerEdge === -1 || contact.rulerEdge === 1) {
        [snappedX, snappedY] = projectPointToInkRulerEdge(
          rawX,
          rawY,
          rulerState,
          contact.rulerEdge
        );
      }
    }
    const point: Point = [roundPixel(snappedX), roundPixel(snappedY)];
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

      epoch = open;
      appendSample(open, event, point, brush);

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

    appendSample(open, event, point, brush);
  };

  const cancel = () => {
    clearDwell();
    onStrokeEnd?.();
    epoch = null;
    contact = null;
    changedSinceCut = new Map();
    clearPreview();
  };

  const onTouch = (event: TouchEvent) => {
    if (event.defaultPrevented || !event.cancelable || !tool()) return;
    const stylus = hasStylusTouch(event);

    // Let 2+ finger non-stylus gestures pass through for native pinch-zoom and pan.
    if (!stylus && event.touches.length >= 2) return;
    if (fingerDraws() || stylus) {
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

    if (voidHit?.kind === 'outside-void-box') {
      // native-override: block pen or finger-draw scrolling over unloaded zero-size media placeholders
      event.preventDefault();

      return;
    }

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

    predictedSamples = [];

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
    if (contact && epoch && !epoch.snapped) {
      const predicted = event.getPredictedEvents?.() ?? [];

      if (predicted.length > 0) {
        const predOrigin = originOf();

        if (predOrigin) {
          const rulerState = ruler?.();
          const base = epoch.samples.at(-1);
          let prevX = base?.[0];
          let prevY = base?.[1];
          let prevP = base?.[2] ?? 0.5;
          let prevT = base?.[3] ?? 0;

          for (const candidate of predicted.slice(0, 6)) {
            let [px, py] = inkPointIn(
              candidate.clientX,
              candidate.clientY,
              predOrigin
            );

            if (
              rulerState?.visible &&
              (contact.rulerEdge === -1 || contact.rulerEdge === 1)
            ) {
              [px, py] = projectPointToInkRulerEdge(
                px,
                py,
                rulerState,
                contact.rulerEdge
              );
            }
            const rx = roundPixel(px);
            const ry = roundPixel(py);

            if (prevX === rx && prevY === ry) continue;

            const dist =
              prevX === undefined || prevY === undefined
                ? 0
                : Math.hypot(rx - prevX, ry - prevY);
            const nextP = inkPressure(
              candidate,
              prevX === undefined
                ? undefined
                : { distance: dist, pressure: prevP },
              contact.brush.size
            );
            const nextT = Math.max(prevT, candidate.timeStamp - epoch.start);

            predictedSamples.push(roundSample([rx, ry, nextP, nextT]));
            prevX = rx;
            prevY = ry;
            prevP = nextP;
            prevT = nextT;
          }
        }
      }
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
      detached = true;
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

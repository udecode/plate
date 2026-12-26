import {
  type Commit,
  type Editor,
  hasPlugin,
  type NodeKey,
  nodesById,
  nodesGet,
  type Path,
  pathCompare,
  pathIsAncestor,
} from '../../../core';
import {
  inkAdd,
  type InkBox,
  type InkBrush,
  type InkRulerState,
  type InkSample,
  type InkTool,
} from '../../../features/ink';
import {
  effectiveInkBrushOpacity,
  isInkHighlighter,
} from '../../../features/ink/lib/inkBrushStyle.internal';
import {
  readShownPreview,
  roundPixel,
  roundSample,
} from '../../../features/ink/lib/inkCodec.internal';
import { footprintEnters } from '../../../features/ink/lib/inkMatch.internal';
import { HistoryPlugin } from '../../../history';
import {
  type EnteredTextBlock,
  type EnteredVoidBlock,
  type InkPoint2D,
  buildAnchoredCapture,
  pointInBox,
  readSealBoxes,
} from './inkAnchorCapture.internal';
import {
  editableOf,
  focusInkView,
  inkDraws,
  inkPressure,
  inkSamplesOf,
  markActiveInkView,
  trySetPointerCapture,
} from './inkInput.internal';
import { subscribeInkViewState } from './inkLayerHost.internal';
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

const readCommitPaths = (commit: Commit, root?: string): readonly Path[] => {
  const out: Path[] = [];

  for (const step of commit.steps ?? []) {
    if ((('root' in step && step.root) || 'main') !== (root || 'main')) {
      continue;
    }
    if (
      step.kind === 'spliceText' ||
      step.kind === 'spliceChildren' ||
      step.kind === 'splitNode' ||
      step.kind === 'joinNodes' ||
      step.kind === 'setProps' ||
      step.kind === 'setLeafMarks'
    ) {
      out.push(step.path);
    } else if (step.kind === 'moveNode') {
      out.push(step.from, step.to);
    }
  }

  return out;
};

type Epoch = {
  readonly at: number;
  readonly blocks: EnteredTextBlock[];
  readonly editablePos?: Readonly<{ left: number; top: number }>;
  note: EnteredTextBlock | undefined;
  readonly samples: InkSample[];
  snapped: 'hold-line' | 'hold-shape' | 'shift' | false;
  readonly start: number;
  readonly voidBlock?: EnteredVoidBlock;
};

type InkCaptureOptions = Readonly<{
  editor: Editor;
  fingerDraws?: () => boolean;
  highlightPreview?: SVGPathElement;
  holdPreviewUntilPaint?: boolean;
  layer: HTMLElement;
  onAnchorFlash?: (rects: readonly InkBox[]) => void;
  onStrokeEnd?: () => void;
  onStrokePoint?: (x: number, y: number, brush: InkBrush) => void;
  preview: SVGPathElement;
  ruler?: () => InkRulerState;
  tool: () => InkTool | null;
  view: Editor;
}>;

const heldBy = (epoch: Epoch) =>
  epoch.blocks.length > 0 || !epoch.note ? epoch.blocks : [epoch.note];

const dirOf = (el: Element): 'ltr' | 'rtl' =>
  getComputedStyle(el).direction === 'rtl' ? 'rtl' : 'ltr';

export const createInkCaptureController = ({
  editor,
  fingerDraws = () => false,
  highlightPreview,
  holdPreviewUntilPaint = false,
  layer,
  onAnchorFlash,
  onStrokeEnd,
  onStrokePoint,
  preview,
  ruler,
  tool,
  view,
}: InkCaptureOptions) => {
  let contact: {
    brush: InkBrush;
    pointerId: number;
    pointerType: string;
    rulerEdge?: -1 | 1 | null;
    tool: InkTool;
  } | null = null;
  let epoch: Epoch | null = null;
  let blocks: Array<Readonly<{ block: InkTextBlock; box: InkBox }>> | null =
    null;
  let voidTargets: Array<
    Readonly<{
      block: InkVoidBlock;
      box: InkBox | undefined;
      hitBox: InkBox | undefined;
      outer: InkBox;
    }>
  > | null = null;
  let changedSinceCut = new Map<NodeKey, number>();
  let dropBefore = Number.NEGATIVE_INFINITY;
  let savedAt: number | undefined;
  let dwellTimer: ReturnType<typeof setTimeout> | null = null;
  let dwellPoint: InkPoint2D | null = null;
  let pendingPreview = false;
  let pendingMarkId: string | null = null;
  let predictedSamples: InkSample[] = [];
  let detached = false;

  const clearDwell = () => {
    if (dwellTimer !== null) clearTimeout(dwellTimer);
    dwellTimer = null;
    dwellPoint = null;
  };

  const scheduleDwell = (point: InkPoint2D) => {
    const radius = contact?.pointerType === 'mouse' ? 2 : HOLD_SNAP_RADIUS;

    if (
      dwellPoint &&
      Math.hypot(point[0] - dwellPoint[0], point[1] - dwellPoint[1]) <= radius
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
      epoch.samples.splice(0, epoch.samples.length, ...snapped.samples);
      epoch.snapped = snapped.kind === 'line' ? 'hold-line' : 'hold-shape';
      draw();
    }, HOLD_SNAP_MS);
  };

  const originOf = () => inkLayerOriginOf(layer);

  const editablePagePos = ():
    | Readonly<{ left: number; top: number }>
    | undefined => {
    const editable = editableOf(view);

    if (!editable) return undefined;
    const rect = editable.getBoundingClientRect();
    const win = editable.ownerDocument.defaultView;
    let scrollLeft = win?.scrollX ?? 0;
    let scrollTop = win?.scrollY ?? 0;
    let cur = editable.parentElement;

    while (
      cur &&
      cur !== editable.ownerDocument.documentElement &&
      cur !== editable.ownerDocument.body
    ) {
      scrollLeft += cur.scrollLeft;
      scrollTop += cur.scrollTop;
      cur = cur.parentElement;
    }

    return { left: rect.left + scrollLeft, top: rect.top + scrollTop };
  };

  const blocksAt = (origin: InkLayerOrigin) => {
    if (!blocks) {
      const editable = editableOf(view);
      const cache = new Map<Element, InkElementBoxes>();

      blocks = inkTextBlocks(view).flatMap((block) => {
        const box = clipCandidateBox(
          block.element,
          inkBoxOf(block.element, origin),
          origin,
          editable,
          cache
        );

        return box ? [{ block, box }] : [];
      });
    }

    return blocks;
  };

  const voidTargetsAt = (origin: InkLayerOrigin) => {
    if (!voidTargets) {
      const editable = editableOf(view);
      const cache = new Map<Element, InkElementBoxes>();

      voidTargets = inkVoidBlocks(view).flatMap((block) => {
        const outer = clipCandidateBox(
          block.element,
          inkBoxOf(block.element, origin),
          origin,
          editable,
          cache
        );

        if (!outer) return [];
        const rawBox = inkVoidBoxOf(block.element, origin);
        const hitBox = rawBox
          ? (clipCandidateBox(block.element, rawBox, origin, editable, cache) ??
            undefined)
          : undefined;

        return [{ block, box: rawBox, hitBox, outer }];
      });
    }

    return voidTargets;
  };

  const voidTargetAt = (point: InkPoint2D, origin: InkLayerOrigin) => {
    const targets = voidTargetsAt(origin);
    const visual = targets.find(
      (t) => t.hitBox && t.box && pointInBox(point, t.hitBox)
    );

    if (visual?.box) {
      return {
        hit: {
          block: visual.block,
          box: visual.box,
          direction: dirOf(visual.block.element),
        },
        kind: 'void' as const,
      };
    }
    const outer = targets.find((t) => pointInBox(point, t.outer));

    if (!outer) return undefined;
    if (!outer.hitBox || !outer.box) {
      return { kind: 'outside-void-box' as const };
    }

    return undefined;
  };

  const enter = (
    block: InkTextBlock,
    origin: InkLayerOrigin
  ): EnteredTextBlock | undefined => {
    const live = measureInkBlock(block.element, block.text, origin);

    if (live) readSealBoxes(live);

    return live && { block, direction: dirOf(block.element), live };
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
    const active =
      isInkHighlighter(contact.brush) && highlightPreview
        ? highlightPreview
        : preview;
    const inactive = active === preview ? highlightPreview : preview;
    const samples =
      predictedSamples.length > 0 && !epoch.snapped
        ? [...epoch.samples, ...predictedSamples]
        : epoch.samples;

    inactive?.setAttribute('d', '');
    active.setAttribute('fill', contact.brush.color);
    active.setAttribute(
      'opacity',
      String(effectiveInkBrushOpacity(contact.brush))
    );
    active.setAttribute(
      'd',
      inkOutline(samples, contact.brush, { last: false })
    );
  };

  const nearestTo = ([, y]: InkPoint2D, origin: InkLayerOrigin) => {
    let best: InkTextBlock | undefined;
    let bestDist = Infinity;

    for (const { block, box } of blocksAt(origin)) {
      const dist = Math.max(box.top - y, y - box.top - box.height, 0);

      if (dist < bestDist) {
        bestDist = dist;
        best = block;
      }
    }

    return best && enter(best, origin);
  };

  const seal = (duringCommit = false): boolean => {
    clearDwell();
    onStrokeEnd?.();
    const done = epoch;

    epoch = null;
    if (!done || !contact) return false;
    if (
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

      if (snapped) done.samples.splice(0, done.samples.length, ...snapped);
    }

    const origin = originOf();

    if (done.snapped && !done.voidBlock && done.samples.length >= 2 && origin) {
      const radius = contact.brush.size / 2;
      const points = done.samples.map(([x, y]): InkPoint2D => [x, y]);

      done.blocks.splice(
        0,
        done.blocks.length,
        ...done.blocks.filter(({ live }) =>
          footprintEnters(points, radius, live.box)
        )
      );
      for (const { block, box } of blocksAt(origin)) {
        if (
          !done.blocks.some((e) => e.block.key === block.key) &&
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

    const anchored = buildAnchoredCapture({
      allowMargin: done.blocks.length === 0,
      at: done.at,
      blocksAtOrigin: () => (origin ? blocksAt(origin) : []),
      brush: contact.brush,
      enterBlock: (block) => (origin ? enter(block, origin) : undefined),
      entered: heldBy(done),
      samples: done.samples,
      voidBlock: done.voidBlock,
    });

    if (!anchored) return false;
    const { flashRects, input, isEnclosure } = anchored;
    const by = contact.tool;

    const save = () => {
      let addedId: string | null = null;

      try {
        if (detached || tool() !== by) return;
        const tracked = hasPlugin(editor, HistoryPlugin);
        const joins = tracked && savedAt === editor.state.version;

        editor.update(joins ? { merge: true } : {}, (tx) => {
          if (
            !input.blocks.every((block) =>
              nodesById(tx, block.block, view.state.root)
            )
          ) {
            return;
          }
          addedId = inkAdd(tx, input) ?? null;
        });
        if (addedId !== null) {
          savedAt = tracked ? editor.state.version : undefined;
          if (pendingPreview) pendingMarkId = addedId;
          if (isEnclosure && flashRects.length > 0) onAnchorFlash?.(flashRects);
        }
      } finally {
        if (addedId === null && pendingPreview) clearPreview();
      }
    };
    if (duringCommit) queueMicrotask(save);
    else save();

    return true;
  };

  const cutAt = (time: number) => {
    dropBefore = Math.max(dropBefore, time);
    changedSinceCut = new Map(
      [...changedSinceCut].filter(([, at]) => at > dropBefore)
    );
  };

  const cancel = () => {
    clearDwell();
    onStrokeEnd?.();
    epoch = null;
    contact = null;
    changedSinceCut = new Map();
    clearPreview();
  };

  const sealOnChange = (duringCommit = false) => {
    if (!contact) return;
    if (tool() !== contact.tool) {
      cancel();

      return;
    }
    seal(duringCommit);
    cutAt(performance.now());
    clearPreview();
  };

  const heldMoved = (
    open: Epoch,
    origin: InkLayerOrigin,
    change: InkLayoutChange
  ) => {
    if (open.editablePos) {
      const nowPos = editablePagePos();
      if (
        nowPos &&
        (Math.abs(nowPos.top - open.editablePos.top) > 1 ||
          Math.abs(nowPos.left - open.editablePos.left) > 1)
      ) {
        return true;
      }
    }

    return open.voidBlock
      ? (() => {
          const now = inkVoidBoxOf(open.voidBlock.block.element, origin);

          return !now || !sameInkBox(open.voidBlock.box, now);
        })()
      : heldBy(open).some(({ block, live }) =>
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

  const holdOrEnd = (event: PointerEvent) => {
    if (event.pointerId !== contact?.pointerId) return false;
    if (tool() === contact.tool) return true;
    cancel();

    return false;
  };

  const appendSample = (
    open: Epoch,
    event: PointerEvent,
    point: InkPoint2D,
    brush: InkBrush
  ) => {
    const last = open.samples.at(-1);
    const nextP = inkPressure(
      event,
      last && {
        distance: Math.hypot(point[0] - last[0], point[1] - last[1]),
        pressure: last[2],
      },
      brush.size
    );
    const nextT = Math.max(last?.[3] ?? 0, event.timeStamp - open.start);

    if (open.snapped === 'hold-shape') return;

    if (
      open.samples.length > 0 &&
      (event.shiftKey || open.snapped === 'hold-line')
    ) {
      clearDwell();
      if (event.shiftKey && open.snapped !== 'hold-line') {
        open.snapped = 'shift';
      }
      const first = open.samples[0];

      open.samples.splice(
        0,
        open.samples.length,
        ...buildStraightSamples(
          first,
          snapAxisEndpoint([first[0], first[1]], point),
          nextP,
          nextT
        )
      );

      return;
    }
    if (open.snapped === 'shift' && !event.shiftKey) open.snapped = false;
    open.samples.push(roundSample([point[0], point[1], nextP, nextT]));
    onStrokePoint?.(point[0], point[1], brush);
    if (!open.snapped) scheduleDwell(point);
  };

  const projectPoint = (
    clientX: number,
    clientY: number,
    origin: InkLayerOrigin,
    pickEdge: boolean
  ): InkPoint2D => {
    let [x, y] = inkPointIn(clientX, clientY, origin);
    const r = ruler?.();

    if (r?.visible && contact) {
      if (pickEdge && contact.rulerEdge === undefined && !epoch) {
        const hit = snapPointToInkRuler(x, y, r);

        contact.rulerEdge = hit ? hit.edge : null;
        if (hit) [x, y] = hit.point;
      } else if (contact.rulerEdge === -1 || contact.rulerEdge === 1) {
        [x, y] = projectPointToInkRulerEdge(x, y, r, contact.rulerEdge);
      }
    }

    return [roundPixel(x), roundPixel(y)];
  };

  const take = (
    event: PointerEvent,
    origin: InkLayerOrigin,
    initialVoid?: EnteredVoidBlock
  ) => {
    if (!contact || event.timeStamp < dropBefore) return;
    const point = projectPoint(event.clientX, event.clientY, origin, true);
    const previous = epoch?.samples.at(-1);

    if (previous && previous[0] === point[0] && previous[1] === point[1]) {
      return;
    }

    const { brush } = contact;
    const activeVoid = epoch?.voidBlock ?? initialVoid;

    if (activeVoid) {
      epoch ??= {
        at: Date.now(),
        blocks: [],
        editablePos: editablePagePos(),
        note: undefined,
        samples: [],
        snapped: false,
        start: event.timeStamp,
        voidBlock: activeVoid,
      };
      appendSample(epoch, event, point, brush);

      return;
    }

    const radius = brush.size / 2;
    const entering = (seg: readonly InkPoint2D[]) =>
      blocksAt(origin).filter(
        ({ block, box }) =>
          !epoch?.blocks.some((e) => e.block.key === block.key) &&
          footprintEnters(seg, radius, box)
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

    if (!epoch) {
      epoch = {
        at: Date.now(),
        blocks: [],
        editablePos: editablePagePos(),
        note: undefined,
        samples: [],
        snapped: false,
        start: event.timeStamp,
      };
    }
    const open = epoch;
    const last = open.samples.at(-1);

    for (const { block } of entering(
      last ? [[last[0], last[1]], point] : [point]
    )) {
      const entered = enter(block, origin);

      if (entered) open.blocks.push(entered);
    }
    if (open.samples.length === 0 && open.blocks.length === 0) {
      open.note = nearestTo(point, origin);
    }
    appendSample(open, event, point, brush);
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
      if (!holdPreviewUntilPaint || !sealed) clearPreview();
    }
    if (focusOnMouse && event.pointerType === 'mouse') {
      focusInkView(view, layer);
    }
  };

  const unsubscribe = view.subscribeCommit((commit) => {
    blocks = null;
    voidTargets = null;
    if (!contact) return;
    if (tool() !== contact.tool || readShownPreview(view) !== undefined) {
      cancel();

      return;
    }
    const paths = readCommitPaths(commit, view.state.root);

    if (paths.length === 0) return;
    const heldBlocks: ReadonlyArray<Readonly<{ key: NodeKey }>> =
      epoch?.voidBlock
        ? [epoch.voidBlock.block]
        : epoch
          ? heldBy(epoch).map(({ block }) => block)
          : [];

    if (
      heldBlocks.some((block) => {
        const path = nodesGet(view, block.key)?.[1];

        return (
          !path ||
          paths.some(
            (at) => pathIsAncestor(path, at) || pathCompare(at, path) <= 0
          )
        );
      })
    ) {
      sealOnChange(true);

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
  const unsubscribeView = subscribeInkViewState(view, () => {
    blocks = null;
    voidTargets = null;
    if (contact && readShownPreview(view) !== undefined) cancel();
  });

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
    },
    hasContact: () => contact !== null,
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
    onLostPointerCapture: (event: PointerEvent) => finishContact(event, false),
    onPainted: () => {
      if (pendingPreview && pendingMarkId !== null) clearPreview();
    },
    onPointerCancel: (event: PointerEvent) => {
      if (event.pointerId === contact?.pointerId) cancel();
    },
    onPointerDown: (event: PointerEvent): boolean => {
      if (event.button === 2) return false;
      const current = tool();

      if (
        current?.type !== 'draw' ||
        !inkDraws(event, contact !== null, fingerDraws())
      ) {
        return false;
      }
      const origin = originOf();

      if (!origin) return false;
      voidTargets = null;
      const voidHit = voidTargetAt(
        inkPointIn(event.clientX, event.clientY, origin),
        origin
      );

      if (voidHit?.kind === 'outside-void-box') {
        // native-override: block pen or finger-draw scrolling over unloaded zero-size media placeholders
        event.preventDefault();

        return true;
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
      trySetPointerCapture(layer, event.pointerId);
      take(event, origin, voidHit?.hit);
      draw();

      return true;
    },
    onPointerMove: (event: PointerEvent) => {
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
        take(sample, origin);
      }
      if (contact && epoch && !epoch.snapped) {
        let prev = epoch.samples.at(-1);

        for (const cand of (event.getPredictedEvents?.() ?? []).slice(0, 6)) {
          const [rx, ry] = projectPoint(
            cand.clientX,
            cand.clientY,
            origin,
            false
          );

          if (prev && prev[0] === rx && prev[1] === ry) continue;
          const next = roundSample([
            rx,
            ry,
            inkPressure(
              cand,
              prev && {
                distance: Math.hypot(rx - prev[0], ry - prev[1]),
                pressure: prev[2],
              },
              contact.brush.size
            ),
            Math.max(prev?.[3] ?? 0, cand.timeStamp - epoch.start),
          ]);

          predictedSamples.push(next);
          prev = next;
        }
      }
      draw();
    },
    onPointerUp: (event: PointerEvent) => finishContact(event, true),
  };
};

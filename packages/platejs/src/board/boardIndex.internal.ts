import type {
  BoardFrameEntry,
  BoardMemberEntry,
  BoardPlace,
  BoardShapeEntry,
  BoardSize,
} from '.';
import type { ElementNode, NodeKey } from '../core';
import { type AABB, aabbFromRect, createSpatialTree } from '../spatial';
import {
  ARROW_SIDES,
  type BoardArrowEnd,
  type BoardArrowEnds,
  type BoardArrowTarget,
  boardArrowTargetOf,
  isBoundArrowEnd,
  resolveBoardArrow,
} from './boardArrow.internal';
import { paintKeyOf, paintOrder } from './boardCopy.internal';
import {
  type BoardLentHeight,
  type BoardNoteHeightStamp,
  boardNoteStampMatches,
  isAutoSizeBoardText,
  measuredBoardSize,
} from './boardHeights.internal';
import {
  BOARD_STROKE_MAX_REACH,
  boardStrokePath,
  type BoardStrokePath,
  type BoardStrokePoints,
  boardStrokePointsOf,
  boardStrokeWidthOf,
} from './boardStroke.internal';
import type { BoardStyleSize } from './boardStyle.internal';
import type { BoardTypes } from './boardTypes.internal';
import {
  type BoardBox,
  sameBox,
  segmentBounds,
  spanOf,
} from './lib/boardBounds.internal';
import { along, INK_SLOP_PX, reaches } from './lib/boardHit.internal';
import { createBoardListeners } from './lib/boardListeners.internal';

export type BoardShapeLayout = Readonly<{
  box: BoardBox;
  takesText: boolean;
  id: string;
  keepsRatio: boolean;
  /** A stroke's stored points, which a press must reach to hit it. */
  ink?: BoardStrokePoints;
  key: NodeKey;
  kind: BoardMemberEntry['kind'];
  rank: number;
  strokeWidth?: BoardStyleSize;
}>;

export type BoardShapeGrow = 'both' | 'height' | 'none';

export type BoardShapePlacement = Readonly<{
  box: BoardBox;
  grow: BoardShapeGrow;
  id: string;
  key: NodeKey;
  kind: BoardMemberEntry['kind'];
  rank: number;
}>;

const NO_BOX: BoardBox = { height: 0, width: 0, x: 0, y: 0 };

/** Where an arrow draws: its two ends in board coordinates and the path between them. */
export type BoardArrowPath = BoardArrowEnds & Readonly<{ path: string }>;

type ArrowEnds = Readonly<{ end: BoardArrowEnd; start: BoardArrowEnd }>;

type ArrowRecord = ArrowEnds &
  Readonly<{ bound: readonly string[]; drawn: BoardArrowPath }>;

type BoardIndexTreeEvent = Readonly<{
  count?: number;
  key?: NodeKey;
  op: 'insert' | 'load' | 'remove' | 'search' | 'update';
  syncId?: number;
}>;

export type BoardIndexTreeObserver = (event: BoardIndexTreeEvent) => void;

let nextTreeSyncId = 1;

const allocateSyncId = (): number => {
  const id = nextTreeSyncId;

  nextTreeSyncId += 1;

  return id;
};

const sameEnd = (a: BoardArrowEnd, b: BoardArrowEnd) =>
  a.x === b.x &&
  a.y === b.y &&
  (isBoundArrowEnd(a)
    ? isBoundArrowEnd(b) &&
      a.shape === b.shape &&
      a.anchor[0] === b.anchor[0] &&
      a.anchor[1] === b.anchor[1]
    : !isBoundArrowEnd(b));

const sameArrowDrawing = (
  a: BoardArrowPath | undefined,
  b: BoardArrowPath | undefined
) =>
  a === b ||
  (!!a &&
    !!b &&
    a.path === b.path &&
    a.start.x === b.start.x &&
    a.start.y === b.start.y &&
    a.end.x === b.end.x &&
    a.end.y === b.end.y);

const sameTarget = (a: BoardArrowTarget, b: BoardArrowTarget) =>
  a.outline === b.outline &&
  sameBox({ ...a.place, ...a.size }, { ...b.place, ...b.size });

const memberTarget = (
  entry: BoardFrameEntry | BoardShapeEntry,
  size: BoardSize
) =>
  boardArrowTargetOf({
    geo: entry.node.geo,
    place: entry.place,
    size,
  });

const drawArrow = (
  ends: ArrowEnds,
  targetOf: (id: string) => BoardArrowTarget | undefined
): BoardArrowPath => {
  const { end, start } = resolveBoardArrow(ends, targetOf);

  return { end, path: `M${start.x} ${start.y}L${end.x} ${end.y}`, start };
};

const sameInk = (a: BoardStrokePoints, b: BoardStrokePoints) =>
  a === b || (a.length === b.length && a.every((value, at) => value === b[at]));

// An unchanged member keeps its layout object, so its line in board
// coordinates is computed once, not on every press or eraser move.
/**
 * The board's derived geometry, rebuilt from its members when its root
 * changes: each member's layout and paint rank, the spatial index the window
 * and hit tests read, frame membership, and where each arrow draws, with the
 * preview a gesture shows in place of the stored drawing.
 */
export const createBoardIndex = ({
  children: childrenOf,
  getTreeObservers,
  takesText: takesTextIn,
  isEmpty,
  keepsRatio: keepsRatioIn,
  members: membersRead,
  nodeOf,
  previewCleared,
  types,
}: Readonly<{
  /** The board root's top-level blocks, whose identity changes with them. */
  children: () => readonly unknown[];
  getTreeObservers?: () => ReadonlySet<BoardIndexTreeObserver> | undefined;
  takesText: (node: BoardMemberEntry['node']) => boolean;
  isEmpty: (block: ElementNode) => boolean;
  keepsRatio: (node: BoardMemberEntry['node']) => boolean;
  members: () => readonly BoardMemberEntry[];
  /** A member's current node, which a text commit changes without an update. */
  nodeOf: (key: NodeKey) => ElementNode | undefined;
  previewCleared: (ids: readonly string[]) => void;
  types: BoardTypes;
}>) => {
  const hasTreeObservers = (): boolean => {
    const observers = getTreeObservers?.();

    return observers !== undefined && observers.size > 0;
  };

  const emitTreeEvent = (event: BoardIndexTreeEvent): void => {
    const observers = getTreeObservers?.();

    if (!observers || observers.size === 0) return;
    for (const observer of observers) observer(event);
  };
  const tree = createSpatialTree<NodeKey>();
  let children: readonly unknown[] | null = null;
  let entries: readonly BoardMemberEntry[] = [];
  let layouts = new Map<NodeKey, BoardShapeLayout>();
  let byId = new Map<string, BoardShapeLayout>();
  let membersOf = new Map<string, readonly string[]>();
  let targets = new Map<string, BoardArrowTarget>();
  let arrows = new Map<NodeKey, ArrowRecord>();
  let arrowsTo = new Map<string, ReadonlySet<NodeKey>>();
  let previewed = new Map<NodeKey, BoardArrowPath>();
  let previewedBoxes = new Map<
    string,
    Readonly<{ drawn: BoardBox; placed: BoardBox }>
  >();
  const shownLayouts = new WeakMap<BoardShapeLayout, BoardShapeLayout>();
  let placements = new Map<string, BoardShapePlacement>();
  const previewPlacements = new WeakMap<BoardBox, BoardShapePlacement>();
  const arrowListeners = createBoardListeners<NodeKey>();
  const strokePaths = new WeakMap<
    BoardStrokePoints,
    Readonly<{ path: BoardStrokePath; strokeWidth: BoardStyleSize }>
  >();
  const measuredSizes = new Map<
    string,
    Readonly<{ height: number; width?: number }>
  >();
  const measuredStamps = new Map<string, BoardNoteHeightStamp>();
  const stamps = new Map<string, BoardNoteHeightStamp>();
  let shapeEntries = new Map<string, BoardFrameEntry | BoardShapeEntry>();
  let version = 0;

  const stampOf = (
    entry: BoardFrameEntry | BoardShapeEntry,
    node: ElementNode = nodeOf(entry.key) ?? entry.node
  ): BoardNoteHeightStamp => ({
    autoSize: node.autoSize,
    children: node.children,
    key: entry.key,
    sizeHeight: entry.size.height,
    sizeWidth: entry.size.width,
    textSize: node.textSize,
    type: node.type,
  });

  const stampMatches = (
    stamp: BoardNoteHeightStamp,
    entry: BoardFrameEntry | BoardShapeEntry,
    node: ElementNode = nodeOf(entry.key) ?? entry.node
  ) => boardNoteStampMatches(stamp, entry, node);

  const growOf = (
    node: ElementNode,
    noteType: string | undefined,
    textType: string | undefined
  ): BoardShapeGrow => {
    if (isAutoSizeBoardText(node, textType)) return 'both';
    if (
      (noteType !== undefined && node.type === noteType) ||
      (textType !== undefined && node.type === textType)
    ) {
      return 'height';
    }

    return 'none';
  };

  const laidOutSize = (entry: BoardFrameEntry | BoardShapeEntry) => {
    const measured = measuredSizes.get(entry.id);

    return measured
      ? measuredBoardSize(entry, measured, types.text())
      : entry.size;
  };

  const targetOf = (entry: BoardFrameEntry | BoardShapeEntry) =>
    memberTarget(entry, laidOutSize(entry));

  const relayout = (layout: BoardShapeLayout, box: BoardBox) => {
    const next = { ...layout, box };
    const bounds = aabbFromRect(box);

    layouts.set(layout.key, next);
    byId.set(layout.id, next);
    if (tree.update(layout.key, bounds) && hasTreeObservers()) {
      emitTreeEvent({ count: 1, key: layout.key, op: 'update' });
    }
  };

  const syncTree = (
    previousLayouts: ReadonlyMap<NodeKey, BoardShapeLayout>,
    nextLayouts: ReadonlyMap<NodeKey, BoardShapeLayout>
  ) => {
    const previousSize = tree.size;
    const removed: NodeKey[] = [];
    const updated: BoardShapeLayout[] = [];
    const inserted: BoardShapeLayout[] = [];

    if (previousSize && nextLayouts.size) {
      for (const key of previousLayouts.keys()) {
        if (!nextLayouts.has(key)) removed.push(key);
      }
      for (const layout of nextLayouts.values()) {
        const previous = previousLayouts.get(layout.key);

        if (!previous) inserted.push(layout);
        else if (!sameBox(previous.box, layout.box)) updated.push(layout);
      }
    }

    const changes = removed.length + updated.length + inserted.length;
    if (!changes && previousSize === nextLayouts.size) return;

    if (
      !previousSize ||
      !nextLayouts.size ||
      changes > Math.max(previousSize, nextLayouts.size) / 4
    ) {
      if (!nextLayouts.size) tree.clear();
      else {
        tree.load(
          Array.from(nextLayouts.values(), ({ box, key }) => ({
            bounds: aabbFromRect(box),
            id: key,
          }))
        );
      }

      if (hasTreeObservers()) {
        emitTreeEvent({
          count: nextLayouts.size,
          op: 'load',
          syncId: allocateSyncId(),
        });
      }

      return;
    }

    // Observers see one complete tree for the whole batch.
    const applied: BoardIndexTreeEvent[] | undefined = hasTreeObservers()
      ? []
      : undefined;

    for (const key of removed) {
      if (tree.remove(key)) applied?.push({ key, op: 'remove' });
    }
    for (const { key, box } of updated) {
      if (tree.update(key, aabbFromRect(box))) {
        applied?.push({ key, op: 'update' });
      }
    }
    for (const { key, box } of inserted) {
      tree.insert(key, aabbFromRect(box));
      applied?.push({ key, op: 'insert' });
    }
    if (applied?.length) {
      const syncId = allocateSyncId();
      for (const event of applied) {
        emitTreeEvent({ ...event, count: 1, syncId });
      }
    }
  };

  const searchTree = (bounds: AABB): readonly NodeKey[] => {
    const keys = tree.queryViewport(bounds);

    if (hasTreeObservers()) {
      emitTreeEvent({ count: keys.length, op: 'search' });
    }

    return keys;
  };

  const isStroke = (entry: BoardMemberEntry) =>
    entry.node.type === types.stroke();

  const inkOf = (entry: BoardMemberEntry) =>
    boardStrokePointsOf(entry, types.stroke());

  const sameMember = (entry: BoardMemberEntry, previous: BoardMemberEntry) => {
    if (
      entry.key !== previous.key ||
      entry.id !== previous.id ||
      entry.zIndex !== previous.zIndex
    ) {
      return false;
    }
    if (entry.kind === 'arrow') {
      return (
        previous.kind === 'arrow' &&
        sameEnd(entry.start, previous.start) &&
        sameEnd(entry.end, previous.end)
      );
    }

    const stamp = stamps.get(entry.id);

    if (stamp && !stampMatches(stamp, entry)) return false;

    const shown = targets.get(entry.id);
    const placement = placements.get(entry.id);

    return (
      entry.node.type === previous.node.type &&
      growOf(entry.node, types.note(), types.text()) ===
        growOf(previous.node, types.note(), types.text()) &&
      (!isStroke(entry) ||
        (entry.node.points === previous.node.points &&
          boardStrokeWidthOf(entry) === boardStrokeWidthOf(previous))) &&
      (entry.kind === 'frame' ||
        (previous.kind === 'shape' && previous.frame === entry.frame)) &&
      !!shown &&
      !!placement &&
      sameBox(placement.box, { ...entry.place, ...entry.size }) &&
      sameTarget(targetOf(entry), shown)
    );
  };

  const update = () => {
    const next = childrenOf();

    if (next === children) return;
    children = next;

    const read = membersRead();
    const same =
      read.length === entries.length &&
      read.every((entry, at) => sameMember(entry, entries[at]));

    entries = read;
    if (same) return;
    version += 1;

    const nextTargets = new Map<string, BoardArrowTarget>();
    const nextShapes = new Map<string, BoardFrameEntry | BoardShapeEntry>();
    const changed = new Set<string>();
    const noteType = types.note();
    const textType = types.text();

    for (const entry of read) {
      if (entry.kind === 'arrow') continue;

      nextShapes.set(entry.id, entry);
      if (growOf(entry.node, noteType, textType) === 'none') {
        measuredSizes.delete(entry.id);
        measuredStamps.delete(entry.id);
        stamps.delete(entry.id);
      } else {
        const measured = measuredStamps.get(entry.id);
        const stamp = stamps.get(entry.id);

        if (
          (measured && measured.key !== entry.key) ||
          (stamp && !stampMatches(stamp, entry))
        ) {
          measuredSizes.delete(entry.id);
          measuredStamps.delete(entry.id);
          stamps.delete(entry.id);
        } else if (
          measured &&
          (measured.autoSize !== false) !== (entry.node.autoSize !== false)
        ) {
          const currentSize = measuredSizes.get(entry.id);
          const sameContent =
            currentSize !== undefined &&
            measured.type === entry.node.type &&
            measured.textSize === entry.node.textSize &&
            measured.children === entry.node.children;
          const expectedWidth = isAutoSizeBoardText(entry.node, textType)
            ? measured.sizeWidth
            : Math.max(
                measured.sizeWidth,
                currentSize?.width ?? measured.sizeWidth
              );

          if (
            sameContent &&
            entry.size.width === expectedWidth &&
            (entry.size.height >= measured.sizeHeight ||
              currentSize.height > measured.sizeHeight)
          ) {
            measuredSizes.set(entry.id, { height: currentSize.height });
            measuredStamps.set(entry.id, stampOf(entry));
          } else {
            measuredSizes.delete(entry.id);
            measuredStamps.delete(entry.id);
            stamps.delete(entry.id);
          }
        }
      }

      const target = targetOf(entry);
      const previous = targets.get(entry.id);

      if (previous && sameTarget(previous, target)) {
        nextTargets.set(entry.id, previous);
      } else {
        nextTargets.set(entry.id, target);
        changed.add(entry.id);
      }
    }
    for (const id of targets.keys()) {
      if (!nextTargets.has(id)) changed.add(id);
    }
    for (const id of measuredSizes.keys()) {
      if (!nextTargets.has(id)) {
        measuredSizes.delete(id);
        measuredStamps.delete(id);
        stamps.delete(id);
      }
    }
    targets = nextTargets;
    shapeEntries = nextShapes;

    const redraw = new Set<NodeKey>();

    for (const id of changed) {
      for (const key of arrowsTo.get(id) ?? []) redraw.add(key);
    }

    const nextArrows = new Map<NodeKey, ArrowRecord>();
    const nextArrowsTo = new Map<string, Set<NodeKey>>();

    for (const entry of read) {
      if (entry.kind !== 'arrow') continue;

      const previous = arrows.get(entry.key);
      const record =
        previous &&
        !redraw.has(entry.key) &&
        sameEnd(previous.start, entry.start) &&
        sameEnd(previous.end, entry.end)
          ? previous
          : {
              bound: ARROW_SIDES.flatMap((side) => {
                const end = entry[side];

                return isBoundArrowEnd(end) ? [end.shape] : [];
              }),
              drawn: drawArrow(entry, (id) => targets.get(id)),
              end: entry.end,
              start: entry.start,
            };

      nextArrows.set(entry.key, record);
      for (const id of record.bound) {
        const keys = nextArrowsTo.get(id) ?? new Set();

        keys.add(entry.key);
        nextArrowsTo.set(id, keys);
      }
    }
    arrows = nextArrows;
    arrowsTo = nextArrowsTo;

    const frameType = types.frame();
    const ranks = new Map(
      read
        .map((member) => ({ key: paintKeyOf(member, frameType), member }))
        .sort((a, b) => paintOrder(a.key, b.key))
        .map(({ member }, at) => [member.key, at + 1])
    );
    const nextLayouts = new Map<NodeKey, BoardShapeLayout>();
    const nextById = new Map<string, BoardShapeLayout>();
    const nextMembers = new Map<string, string[]>();
    const nextPlacements = new Map<string, BoardShapePlacement>();

    for (const entry of read) {
      const arrow = arrows.get(entry.key);
      const box = arrow
        ? spanOf(arrow.drawn)
        : entry.kind === 'arrow'
          ? null
          : {
              ...entry.place,
              ...laidOutSize(entry),
            };
      const rank = ranks.get(entry.key) ?? 0;
      const previous = layouts.get(entry.key);
      const stored = inkOf(entry);
      // A write to a stroke copies its points, so equal points keep the
      // previous array, which the path cache holds.
      const ink =
        stored && previous?.ink && sameInk(previous.ink, stored)
          ? previous.ink
          : stored;
      const strokeWidth = ink ? boardStrokeWidthOf(entry) : undefined;
      const takesText = takesTextIn(entry.node);
      const keepsRatio = keepsRatioIn(entry.node);

      if (!box) continue;

      const placed =
        entry.kind === 'arrow'
          ? NO_BOX
          : {
              ...entry.place,
              height: entry.size.height,
              width: entry.size.width,
            };
      const grow =
        entry.kind === 'arrow'
          ? ('none' as const)
          : growOf(entry.node, noteType, textType);
      const placement = placements.get(entry.id);

      nextPlacements.set(
        entry.id,
        placement &&
          placement.grow === grow &&
          placement.id === entry.id &&
          placement.key === entry.key &&
          placement.kind === entry.kind &&
          placement.rank === rank &&
          sameBox(placement.box, placed)
          ? placement
          : {
              box: placed,
              grow,
              id: entry.id,
              key: entry.key,
              kind: entry.kind,
              rank,
            }
      );
      if (entry.kind === 'shape' && entry.frame !== undefined) {
        const members = nextMembers.get(entry.frame);

        if (members) members.push(entry.id);
        else nextMembers.set(entry.frame, [entry.id]);
      }
      const layout =
        previous &&
        previous.rank === rank &&
        previous.id === entry.id &&
        previous.kind === entry.kind &&
        previous.takesText === takesText &&
        previous.keepsRatio === keepsRatio &&
        previous.ink === ink &&
        previous.strokeWidth === strokeWidth &&
        sameBox(previous.box, box)
          ? previous
          : {
              box,
              takesText,
              id: entry.id,
              keepsRatio,
              ...(ink ? { ink, strokeWidth } : {}),
              key: entry.key,
              kind: entry.kind,
              rank,
            };
      nextLayouts.set(entry.key, layout);
      nextById.set(entry.id, layout);
    }
    const previousLayouts = layouts;

    layouts = nextLayouts;
    membersOf = nextMembers;
    placements = nextPlacements;
    byId = nextById;
    syncTree(previousLayouts, nextLayouts);
  };

  const measure = (
    measured: ReadonlyMap<
      string,
      Readonly<{ height: number; width?: number }> | null
    >
  ): Readonly<{
    moved: ReadonlySet<string>;
    redrawn: ReadonlySet<NodeKey>;
  }> => {
    const moved = new Set<string>();
    const redrawn = new Set<NodeKey>();

    for (const [id, nextSize] of measured) {
      const entry = shapeEntries.get(id);
      const layout = byId.get(id);

      if (nextSize === null) {
        measuredSizes.delete(id);
        measuredStamps.delete(id);
      } else {
        measuredSizes.set(id, nextSize);
        if (entry) measuredStamps.set(id, stampOf(entry));
      }
      stamps.delete(id);

      if (!entry || !layout) continue;

      const box = { ...layout.box, ...laidOutSize(entry) };

      if (sameBox(box, layout.box)) continue;
      targets.set(id, targetOf(entry));
      relayout(layout, box);
      moved.add(id);
    }
    if (moved.size === 0) return { moved, redrawn };

    const bound = new Set<NodeKey>();

    for (const id of moved) {
      for (const key of arrowsTo.get(id) ?? []) bound.add(key);
    }
    for (const key of bound) {
      const arrow = arrows.get(key);
      const layout = layouts.get(key);

      if (!arrow) continue;

      const drawn = drawArrow(arrow, (id) => targets.get(id));

      if (sameArrowDrawing(drawn, arrow.drawn)) continue;
      arrows.set(key, { ...arrow, drawn });
      redrawn.add(key);
      if (!layout) continue;

      const span = spanOf(drawn);

      if (sameBox(span, layout.box)) continue;
      relayout(layout, span);
      moved.add(layout.id);
    }
    version += 1;
    arrowListeners.notifyMany(redrawn);

    return { moved, redrawn };
  };

  const drawnTo = (end: BoardArrowEnd) =>
    isBoundArrowEnd(end) && targets.has(end.shape) ? end.shape : undefined;

  return {
    arrowPathOf: (key: NodeKey) => {
      if (!arrows.has(key)) update();

      return previewed.get(key) ?? arrows.get(key)?.drawn;
    },
    arrowsTo: (id: string) => arrowsTo.get(id),
    byId: (id: string) => byId.get(id),
    clearPreview: () => {
      const cleared = previewedBoxes.size > 0 ? [...previewedBoxes.keys()] : [];
      const changed: NodeKey[] = [];

      if (cleared.length > 0) previewedBoxes = new Map();
      if (previewed.size > 0) {
        for (const [key, drawn] of previewed) {
          if (!sameArrowDrawing(drawn, arrows.get(key)?.drawn)) {
            changed.push(key);
          }
        }
        previewed = new Map();
      }
      if (cleared.length > 0) previewCleared(cleared);
      if (changed.length > 0) arrowListeners.notifyMany(changed);
    },
    clearStamp: (id: string) => {
      stamps.delete(id);
    },
    confirmMountedHeights: (ids: Iterable<string>) => {
      for (const id of ids) {
        if (!measuredSizes.has(id) || previewedBoxes.has(id)) continue;

        const entry = shapeEntries.get(id);

        if (entry) measuredStamps.set(id, stampOf(entry));
      }
    },
    drawnTo,
    dropUnmountedHeights: (visible: (key: NodeKey) => boolean) => {
      if (stamps.size === 0) return false;
      for (const [id, stamp] of stamps) {
        if (visible(stamp.key)) continue;
        measuredSizes.delete(id);
        measuredStamps.delete(id);
      }
      stamps.clear();
      children = null;

      return true;
    },
    entries: () => entries,
    hasHeight: (id: string) => measuredSizes.has(id),
    hasHeights: () => measuredSizes.size > 0,
    hasUnmountedHeights: () => stamps.size > 0,
    isPreviewing: (id: string) => previewedBoxes.has(id),
    isStaleStamp: (id: string) => {
      const stamp = stamps.get(id);
      const entry = shapeEntries.get(id);

      return !!stamp && (!entry || !stampMatches(stamp, entry));
    },
    layout: (key: NodeKey) => layouts.get(key),
    layouts: () => layouts.values(),
    lentHeightOf: (id: string): BoardLentHeight | undefined => {
      const measured = measuredSizes.get(id);
      const stamp = stamps.get(id) ?? measuredStamps.get(id);

      return measured !== undefined && stamp
        ? {
            height: measured.height,
            stamp,
            ...(measured.width !== undefined ? { width: measured.width } : {}),
          }
        : undefined;
    },
    measure,

    placementOf: (id: string) => {
      const placement = placements.get(id);
      const box = previewedBoxes.get(id)?.placed;

      if (!placement || !box) return placement;

      const cached = previewPlacements.get(box);

      if (
        cached?.grow === placement.grow &&
        cached.id === placement.id &&
        cached.key === placement.key &&
        cached.kind === placement.kind &&
        cached.rank === placement.rank
      ) {
        return cached;
      }

      const shown = { ...placement, box };

      previewPlacements.set(box, shown);

      return shown;
    },
    /**
     * Show the arrows that `ids` carry or bind as if each shape `boxOf`
     * names sat at that box and each carried arrow's free ends moved by
     * `delta`, until the next preview or `clearPreview`.
     */
    previewArrows: (
      ids: readonly string[],
      boxOf: (id: string) => BoardBox | undefined,
      delta: BoardPlace
    ) => {
      const moving = new Set<NodeKey>();
      const reached = new Set<NodeKey>();

      for (const id of ids) {
        const layout = byId.get(id);

        if (layout?.kind === 'arrow') {
          moving.add(layout.key);
          reached.add(layout.key);
        }
        for (const key of arrowsTo.get(id) ?? []) reached.add(key);
      }

      const shift = (end: BoardArrowEnd) =>
        drawnTo(end) === undefined
          ? { x: end.x + delta.x, y: end.y + delta.y }
          : end;
      const next = new Map<NodeKey, BoardArrowPath>();
      const changed: NodeKey[] = [];

      for (const key of reached) {
        const arrow = arrows.get(key);

        if (!arrow) continue;

        const drawn = drawArrow(
          moving.has(key)
            ? { end: shift(arrow.end), start: shift(arrow.start) }
            : arrow,
          (id) => {
            const target = targets.get(id);
            const box = target && boxOf(id);

            return box
              ? {
                  ...target,
                  place: { x: box.x, y: box.y },
                  size: { height: box.height, width: box.width },
                }
              : target;
          }
        );
        const previous = previewed.get(key);
        const shown = previous ?? arrow.drawn;

        if (sameArrowDrawing(shown, drawn)) {
          next.set(key, shown);
          continue;
        }
        next.set(key, drawn);
        changed.push(key);
      }

      for (const [key, drawn] of previewed) {
        if (
          !next.has(key) &&
          !sameArrowDrawing(drawn, arrows.get(key)?.drawn)
        ) {
          changed.push(key);
        }
      }

      previewed = next;
      if (changed.length > 0) arrowListeners.notifyMany(changed);
    },
    previewShape: (id: string, placed: BoardBox, drawn: BoardBox = placed) => {
      previewedBoxes.set(id, { drawn, placed });
    },
    resolveArrow: (ends: ArrowEnds) =>
      resolveBoardArrow(ends, (id) => targets.get(id)),
    search: (box: BoardBox) => searchTree(aabbFromRect(box)),
    withFrameMembers: (ids: Iterable<string>) => {
      const result = new Set(ids);
      for (const id of result) {
        for (const member of membersOf.get(id) ?? []) result.add(member);
      }
      return result;
    },
    /**
     * The ids of the members the segment from board point `from` to `to`
     * passes over, or within `INK_SLOP_PX` screen pixels of at `zoom`: a
     * stroke near its line, an arrow near its drawn line, any other shape
     * inside or near its outline, and a geo shape with no fill or label only
     * near its outline. A frame is never among them.
     */
    shapesAlong: (from: BoardPlace, to: BoardPlace, zoom: number) => {
      // A stroke resized below twice its line's radius draws past its box,
      // by up to that radius.
      const reach = INK_SLOP_PX / zoom + BOARD_STROKE_MAX_REACH;
      const ids: string[] = [];

      for (const key of searchTree(segmentBounds(from, to, reach))) {
        const layout = layouts.get(key);

        if (
          layout &&
          along(layout, from, to, zoom, arrows, targets, nodeOf, types, isEmpty)
        ) {
          ids.push(layout.id);
        }
      }

      return ids;
    },
    /**
     * The frontmost member other than `except` that a press at `at` reaches:
     * no arrow, a frame only on its edge, and a stroke only on its line.
     */
    shapeAt: (at: BoardPlace, zoom: number, except?: string) => {
      // A press within the slop of a stroke's line can fall past its box.
      const slop = INK_SLOP_PX / zoom;
      let top: BoardShapeLayout | undefined;

      for (const key of searchTree(segmentBounds(at, at, slop))) {
        const layout = layouts.get(key);

        if (
          layout &&
          layout.id !== except &&
          (!top || layout.rank > top.rank) &&
          reaches(layout, at, zoom)
        ) {
          top = layout;
        }
      }

      return top;
    },
    shownLayout: (id: string) => {
      const layout = byId.get(id);
      const box = previewedBoxes.get(id)?.drawn;

      if (!layout || !box) return layout;

      const cached = shownLayouts.get(layout);

      if (cached?.box === box) return cached;

      const shown = { ...layout, box };

      shownLayouts.set(layout, shown);

      return shown;
    },
    snapTargets: (area: BoardBox, except: ReadonlySet<string>) => {
      const boxes: BoardBox[] = [];

      for (const key of searchTree(aabbFromRect(area))) {
        const layout = layouts.get(key);

        if (
          layout &&
          layout.kind !== 'arrow' &&
          !layout.ink &&
          !except.has(layout.id)
        ) {
          boxes.push(layout.box);
        }
      }

      return boxes;
    },
    stampHeight: (id: string) => {
      if (!measuredSizes.has(id)) return true;

      const entry = shapeEntries.get(id);
      const measured = measuredStamps.get(id);

      if (!entry || (measured && !stampMatches(measured, entry))) {
        return false;
      }
      stamps.set(id, measured ?? stampOf(entry));

      return true;
    },
    storedBoxOf: (id: string) => {
      const placement = placements.get(id);

      return placement && placement.kind !== 'arrow'
        ? placement.box
        : undefined;
    },
    /**
     * Where the stroke `key` draws its line within its box. The path is
     * computed once per points and size, so a write that keeps both, such as
     * a move, returns the same path.
     */
    strokePathOf: (key: NodeKey) => {
      if (!layouts.has(key)) update();

      const layout = layouts.get(key);
      const ink = layout?.ink;

      if (!layout || !ink) return undefined;

      const { height, width } = layout.box;
      const strokeWidth = layout.strokeWidth ?? 'm';
      const cached = strokePaths.get(ink);

      if (
        cached &&
        cached.strokeWidth === strokeWidth &&
        cached.path.height === height &&
        cached.path.width === width
      ) {
        return cached.path;
      }

      const next = boardStrokePath(ink, layout.box, strokeWidth);

      strokePaths.set(ink, { path: next, strokeWidth });

      return next;
    },
    subscribeArrow: arrowListeners.subscribe,
    update,
    version: () => version,
  };
};

export type BoardIndex = ReturnType<typeof createBoardIndex>;

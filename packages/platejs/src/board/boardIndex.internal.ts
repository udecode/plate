import type {
  BoardFrameEntry,
  BoardMemberEntry,
  BoardPlace,
  BoardShapeEntry,
} from '.';
import {
  type Doc,
  type Editor,
  type ElementNode,
  type NodeKey,
  isElementNode,
  nodeOf as readNode,
} from '../core';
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
import { collectNodeText } from './boardGeometry.internal';
import {
  type BoardLentHeight,
  type BoardNoteHeightStamp,
  boardNoteStampMatches,
  isAutoSizeBoardText,
  measuredBoardSize,
} from './boardHeights.internal';
import { boardMembersOf } from './boardMember.internal';
import {
  BOARD_STROKE_MAX_REACH,
  boardStrokePath,
  type BoardStrokePath,
  type BoardStrokePoints,
  boardStrokePointsOf,
  boardStrokeWidthOf,
} from './boardStroke.internal';
import type { BoardStyleSize } from './boardStyle.internal';
import { boardTypesOf } from './boardTypes.internal';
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

export const drawArrow = (
  ends: ArrowEnds,
  targetOf: (id: string) => BoardArrowTarget | undefined
): BoardArrowPath => {
  const { end, start } = resolveBoardArrow(ends, targetOf);

  return { end, path: `M${start.x} ${start.y}L${end.x} ${end.y}`, start };
};

const sameInk = (a: BoardStrokePoints, b: BoardStrokePoints) =>
  a === b || (a.length === b.length && a.every((value, at) => value === b[at]));

function previewOf<T extends { box: BoardBox }>() {
  const cache = new WeakMap<T, T>();
  return (base: T | undefined, box?: BoardBox) => {
    if (!base || !box) return base;
    const hit = cache.get(base);
    if (hit?.box === box) return hit;
    const shown = { ...base, box };
    cache.set(base, shown);
    return shown;
  };
}
export function createBoardIndex(
  editor: Editor,
  root: string,
  previewCleared: (ids: readonly string[]) => void
) {
  const types = boardTypesOf(editor);
  const nodeOf = (key: NodeKey) => {
    const node = readNode(editor, key);
    return isElementNode(node) ? node : undefined;
  };
  const tree = createSpatialTree<NodeKey>();
  let indexedDoc: Doc | undefined;
  let schemaId: string | undefined;
  let exists = false;
  let entries: readonly BoardMemberEntry[] = [];
  const positions = new Map<NodeKey, number>();
  const position = (key: NodeKey) => positions.get(key) ?? -1;
  const entryOf = (key: NodeKey) => entries[position(key)];
  const layouts = new Map<NodeKey, BoardShapeLayout>();
  const byId = new Map<string, BoardShapeLayout>();
  const membersOf = new Map<string, string[]>();
  const targets = new Map<string, BoardArrowTarget>();
  const arrows = new Map<NodeKey, BoardArrowPath>();
  const arrowsTo = new Map<string, Set<NodeKey>>();
  let previewed = new Map<NodeKey, BoardArrowPath>();
  const previewedBoxes = new Map<
    string,
    { drawn: BoardBox; placed: BoardBox }
  >();
  const showLayout = previewOf<BoardShapeLayout>();
  const placements = new Map<string, BoardShapePlacement>();
  const showPlacement = previewOf<BoardShapePlacement>();
  const arrowListeners = createBoardListeners<NodeKey>();
  const strokePaths = new WeakMap<
    BoardStrokePoints,
    Readonly<{ path: BoardStrokePath; strokeWidth: BoardStyleSize }>
  >();
  const heights = new Map<string, BoardLentHeight>();
  const unmounted = new Set<string>();
  type Shape = BoardShapeEntry | BoardFrameEntry;
  function shapeEntry(id: string) {
    const layout = byId.get(id);
    const entry = layout && entryOf(layout.key);
    return entry?.kind === 'arrow' ? undefined : entry;
  }
  const lookup = (id: string) => targets.get(id);
  function redraw(key: NodeKey, ends: ArrowEnds) {
    const path = drawArrow(ends, lookup);
    const last = arrows.get(key);
    if (last?.path === path.path) return last;
    arrows.set(key, path);
    return path;
  }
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

  const valid = (entry: Shape, stamp: BoardNoteHeightStamp) =>
    boardNoteStampMatches(stamp, entry, nodeOf(entry.key) ?? entry.node);

  const hits: NodeKey[] = [];
  const searchTree = (area: AABB) => tree.queryViewport(area, hits);
  const targetOf = (entry: Shape) => {
    const measured = heights.get(entry.id);
    return boardArrowTargetOf({
      place: entry.place,
      geo: entry.node.geo,
      size: measured
        ? measuredBoardSize(entry, measured, types.text())
        : entry.size,
    });
  };
  type Batch = Array<{ id: NodeKey; bounds: AABB }>;
  function store(layout: BoardShapeLayout, bulk?: Batch) {
    const { id, key, box } = layout;
    layouts.set(key, layout);
    byId.set(id, layout);
    const bounds = aabbFromRect(box);
    if (bulk) bulk.push({ id: key, bounds });
    else tree.update(key, bounds);
  }
  function affected(ids: Iterable<string>) {
    const bound = new Set<NodeKey>();
    for (const id of ids) {
      for (const key of arrowsTo.get(id) ?? []) bound.add(key);
    }
    return bound;
  }
  function forget(id: string) {
    heights.delete(id);
    unmounted.delete(id);
  }

  function syncHeight(entry: Shape) {
    const { id, key, node, size } = entry;
    const measured = heights.get(id);
    if (!measured) return;
    const { stamp } = measured;
    if (stamp.key !== key || (unmounted.has(id) && !valid(entry, stamp))) {
      forget(id);
    } else if ((stamp.autoSize !== false) !== (node.autoSize !== false)) {
      const width = isAutoSizeBoardText(node, types.text())
        ? stamp.sizeWidth
        : Math.max(stamp.sizeWidth, measured.width ?? 0);
      if (
        stamp.type === node.type &&
        stamp.textSize === node.textSize &&
        stamp.children === node.children &&
        size.width === width &&
        (size.height >= stamp.sizeHeight || measured.height > stamp.sizeHeight)
      ) {
        heights.set(id, { height: measured.height, stamp: stampOf(entry) });
      } else forget(id);
    }
  }

  function update() {
    const { doc, schema } = editor.state;
    const before = indexedDoc;
    if (before === doc && schemaId === schema.id) return;
    indexedDoc = doc;
    const present = doc.roots().includes(root);
    if (
      before &&
      exists === present &&
      schemaId === schema.id &&
      (!present || !doc.splices(before, root).length)
    ) {
      return;
    }
    exists = present;
    schemaId = schema.id;
    const frameType = types.frame();
    const imageType = types.image();
    const strokeType = types.stroke();
    const textType = types.text();
    const noteType = types.note();
    entries = present
      ? boardMembersOf(editor, types.links()).membersIn(root)
      : [];
    version += 1;
    targets.clear();
    arrowsTo.clear();
    membersOf.clear();
    byId.clear();
    positions.clear();

    const order = entries
      .map((entry, at) => {
        const { id, key } = entry;
        positions.set(key, at);
        if (entry.kind === 'arrow') {
          for (const side of ARROW_SIDES) {
            const end = entry[side];
            if (!isBoundArrowEnd(end)) continue;
            const keys = arrowsTo.get(end.shape) ?? new Set<NodeKey>();
            keys.add(key);
            arrowsTo.set(end.shape, keys);
          }
        } else {
          arrows.delete(key);
          if (entry.kind === 'shape' && entry.frame) {
            const members = membersOf.get(entry.frame) ?? [];
            members.push(id);
            membersOf.set(entry.frame, members);
          }
          syncHeight(entry);
          targets.set(id, targetOf(entry));
        }
        return { ...paintKeyOf(entry, frameType), entry };
      })
      .sort(paintOrder);
    for (const key of layouts.keys()) {
      if (!positions.has(key)) {
        tree.remove(key);
        layouts.delete(key);
        arrows.delete(key);
      }
    }
    for (const id of heights.keys()) if (!targets.has(id)) forget(id);
    const bulk: Batch | undefined = tree.size ? undefined : [];
    let rank = 0;
    for (const { entry } of order) {
      const { id, key, kind, node } = entry;
      rank += 1;
      const old = layouts.get(key);
      const placed =
        entry.kind === 'arrow' ? NO_BOX : { ...entry.place, ...entry.size };
      const grow = isAutoSizeBoardText(node, textType)
        ? 'both'
        : node.type === textType || node.type === noteType
          ? 'height'
          : 'none';
      const last = placements.get(id);
      const stable =
        last?.key === key && last.rank === rank && last.kind === kind;
      if (!stable || last.grow !== grow || !sameBox(last.box, placed)) {
        placements.set(id, { box: placed, grow, id, key, kind, rank });
      }
      const box =
        entry.kind === 'arrow'
          ? spanOf(redraw(key, entry))
          : { ...entry.place, ...(lookup(id)?.size ?? entry.size) };
      const points = boardStrokePointsOf(entry, strokeType);
      const ink =
        old?.ink && points && sameInk(old.ink, points) ? old.ink : points;
      const strokeWidth = ink ? boardStrokeWidthOf(entry) : undefined;
      const keepsRatio = node.type === imageType;
      const takesText =
        !keepsRatio &&
        node.type !== frameType &&
        node.type !== strokeType &&
        !schema.nodes[node.type]?.void;
      if (
        stable &&
        old &&
        old.ink === ink &&
        old.strokeWidth === strokeWidth &&
        old.takesText === takesText &&
        old.keepsRatio === keepsRatio &&
        sameBox(old.box, box)
      ) {
        byId.set(id, old);
      } else {
        store(
          { id, key, box, kind, rank, takesText, keepsRatio, ink, strokeWidth },
          bulk
        );
      }
    }
    if (bulk) tree.load(bulk);
    for (const id of placements.keys()) {
      if (!byId.has(id)) placements.delete(id);
    }
  }

  const measure = (
    measured: ReadonlyMap<string, { height: number; width?: number } | null>
  ) => {
    const moved = new Set<string>();
    const redrawn = new Set<NodeKey>();

    for (const [id, nextSize] of measured) {
      const entry = shapeEntry(id);
      const layout = byId.get(id);

      if (!entry || !layout) continue;
      if (nextSize) heights.set(id, { ...nextSize, stamp: stampOf(entry) });
      else heights.delete(id);
      unmounted.delete(id);
      const target = targetOf(entry);
      const box = { ...entry.place, ...target.size };
      if (sameBox(box, layout.box)) continue;
      targets.set(id, target);
      store({ ...layout, box });
      moved.add(id);
    }
    if (!moved.size) return moved;

    for (const key of affected(moved)) {
      const arrow = entryOf(key);
      const layout = layouts.get(key);
      if (arrow.kind !== 'arrow' || !layout) continue;
      const last = arrows.get(key);
      const drawn = redraw(key, arrow);
      if (last === drawn) continue;
      redrawn.add(key);
      const box = spanOf(drawn);
      if (!sameBox(box, layout.box)) {
        store({ ...layout, box });
        moved.add(layout.id);
      }
    }
    version += 1;
    arrowListeners.notifyMany(redrawn);

    return moved;
  };

  const drawnTo = (end: BoardArrowEnd) =>
    isBoundArrowEnd(end) && targets.has(end.shape) ? end.shape : undefined;

  function showArrows(next: Map<NodeKey, BoardArrowPath>, cleared?: string[]) {
    const changed: NodeKey[] = [];
    for (const key of new Set([...previewed.keys(), ...next.keys()])) {
      const before = previewed.get(key) ?? arrows.get(key);
      const after = next.get(key) ?? arrows.get(key);
      if (before?.path !== after?.path) changed.push(key);
      else if (before && next.has(key)) next.set(key, before);
    }
    previewed = next;
    if (cleared?.length) previewCleared(cleared);
    arrowListeners.notifyMany(changed);
  }

  return {
    arrowPathOf: (key: NodeKey) => {
      if (!arrows.has(key)) update();

      return previewed.get(key) ?? arrows.get(key);
    },
    arrowsTo: (id: string) => arrowsTo.get(id),
    byId: (id: string) => byId.get(id),
    clearPreview: () => {
      const cleared = [...previewedBoxes.keys()];
      previewedBoxes.clear();
      if (previewed.size) showArrows(new Map(), cleared);
      else if (cleared.length) previewCleared(cleared);
    },
    clearStamp: (id: string) => unmounted.delete(id),
    confirmMountedHeights: (ids: Iterable<string>) => {
      for (const id of ids) {
        const measured = heights.get(id);
        const entry = shapeEntry(id);
        if (measured && entry && !previewedBoxes.has(id)) {
          heights.set(id, { ...measured, stamp: stampOf(entry) });
        }
      }
    },
    drawnTo,
    dropUnmountedHeights: (visible: (key: NodeKey) => boolean) => {
      if (!unmounted.size) return false;
      for (const id of unmounted) {
        const height = heights.get(id);
        if (height && !visible(height.stamp.key)) heights.delete(id);
      }
      unmounted.clear();
      indexedDoc = undefined;
      return true;
    },
    entries: () => entries,
    position,
    ordered(keys: Iterable<NodeKey>) {
      return Array.from(keys, (key) => position(key))
        .filter((i) => i >= 0)
        .sort((a, b) => a - b)
        .map((i) => entries[i]);
    },
    hasHeight: (id: string) => heights.has(id),
    hasHeights: () => heights.size > 0,
    isPreviewing: (id: string) => previewedBoxes.has(id),
    layout: (key: NodeKey) => layouts.get(key),
    layouts: () => layouts.values(),
    lentHeightOf: (id: string) => heights.get(id),
    measure,

    placementOf: (id: string) =>
      showPlacement(placements.get(id), previewedBoxes.get(id)?.placed),
    previewArrows: (
      ids: readonly string[],
      boxOf: (id: string) => BoardBox | undefined,
      delta: BoardPlace
    ) => {
      const moving = new Set(ids);
      const reached = affected(ids);
      for (const id of ids) {
        const layout = byId.get(id);
        if (layout?.kind === 'arrow') reached.add(layout.key);
      }
      const shift = (end: BoardArrowEnd) =>
        drawnTo(end) === undefined
          ? { x: end.x + delta.x, y: end.y + delta.y }
          : end;
      const next = new Map<NodeKey, BoardArrowPath>();
      for (const key of reached) {
        const arrow = entryOf(key);
        if (arrow.kind !== 'arrow') continue;
        const ends = moving.has(arrow.id)
          ? { end: shift(arrow.end), start: shift(arrow.start) }
          : arrow;
        next.set(
          key,
          drawArrow(ends, (id) => {
            const target = lookup(id);
            const box = target && boxOf(id);
            return target && box
              ? { ...target, place: box, size: box }
              : target;
          })
        );
      }
      showArrows(next);
    },
    previewShape: (id: string, placed: BoardBox, drawn: BoardBox = placed) => {
      previewedBoxes.set(id, { drawn, placed });
    },
    resolveArrow: (ends: ArrowEnds) => resolveBoardArrow(ends, lookup),
    search: (box: BoardBox) => searchTree(aabbFromRect(box)),
    ahead: (box: BoardBox, { x, y }: BoardPlace) => {
      const bounds = aabbFromRect(box);
      return searchTree({
        minX: x > 0 ? bounds.minX : -Infinity,
        maxX: x < 0 ? bounds.maxX : Infinity,
        minY: y > 0 ? bounds.minY : -Infinity,
        maxY: y < 0 ? bounds.maxY : Infinity,
      }).flatMap((key) => layouts.get(key) ?? []);
    },
    withFrameMembers: (ids: Iterable<string>) => {
      const result = new Set(ids);
      for (const id of result) {
        for (const member of membersOf.get(id) ?? []) result.add(member);
      }
      return result;
    },
    shapesAlong: (from: BoardPlace, to: BoardPlace, zoom: number) => {
      // A stroke resized below twice its line's radius draws past its box,
      // by up to that radius.
      const reach = INK_SLOP_PX / zoom + BOARD_STROKE_MAX_REACH;
      const ids: string[] = [];

      for (const key of searchTree(segmentBounds(from, to, reach))) {
        const layout = layouts.get(key);

        if (
          layout &&
          along(
            layout,
            from,
            to,
            zoom,
            arrows.get(key),
            lookup(layout.id),
            nodeOf,
            types,
            (block) => !collectNodeText(block)
          )
        ) {
          ids.push(layout.id);
        }
      }

      return ids;
    },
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
    shownLayout: (id: string) =>
      showLayout(byId.get(id), previewedBoxes.get(id)?.drawn),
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
      const measured = heights.get(id);
      if (!measured) return true;
      const entry = shapeEntry(id);
      if (!entry || !valid(entry, measured.stamp)) return false;
      unmounted.add(id);
      return true;
    },
    storedBoxOf: (id: string) => {
      const placement = placements.get(id);

      return placement && placement.kind !== 'arrow'
        ? placement.box
        : undefined;
    },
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
}

export type BoardIndex = ReturnType<typeof createBoardIndex>;

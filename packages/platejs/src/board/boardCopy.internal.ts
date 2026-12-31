import {
  type Editor,
  type ElementNode,
  type NodeJSON,
  type Slice,
  isElementNode,
} from '../core';
import { nanoid } from '../core/nanoid';
import {
  arrowEndsOf,
  type BoardArrowEnd,
  type BoardArrowEnds,
  type BoardArrowSide,
  isBoundArrowEnd,
} from './boardArrow.internal';
import {
  type BoardFrameBox,
  boardFrameOf,
  boardLayerOf,
  boardPointOf,
  isFrameable,
  placeAmong,
  savedPointOf,
} from './boardFrame.internal';
import {
  boardRootChildren,
  type BoardPlace,
  isStackingKey,
  stackingKeysBetween,
} from './boardGeometry.internal';
import {
  type BoardMembers,
  type BoardMemberEntry,
  type BoardMemberTypes,
  shapeIdOf,
} from './boardMember.internal';

export const withSliceContent = (
  slice: Slice,
  children: readonly NodeJSON[]
): Slice => ({
  openEnd: 0,
  openStart: 0,
  value: { ...slice.value, children },
});

const BOARD_COPY_OFFSET = 24;

const slotOf = (index: number) => `#${index}`;

const compare = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);

type PaintKey = Readonly<{ id: string; layer: 0 | 1; zIndex: string }>;

export const paintOrder = (a: PaintKey, b: PaintKey) =>
  a.layer - b.layer || compare(a.zIndex, b.zIndex) || compare(a.id, b.id);

export const paintKeyOf = (
  member: Readonly<{ id: string; node: ElementNode; zIndex: string }>,
  frameType: string | undefined
): PaintKey => ({
  id: member.id,
  layer: boardLayerOf(member.node.type, frameType),
  zIndex: member.zIndex,
});

const nodePaintKey = (node: ElementNode, frameType: string | undefined) =>
  paintKeyOf(
    {
      id: shapeIdOf(node),
      node,
      zIndex: isStackingKey(node.zIndex) ? node.zIndex : '',
    },
    frameType
  );

type DrawnEndsOf = (id: string) => BoardArrowEnds | null;

const relinked = (
  shapes: readonly ElementNode[],
  link: (shape: string) => string | undefined,
  memberTypes: BoardMemberTypes,
  sourceOf: (index: number) => BoardMemberEntry | undefined = () => undefined,
  drawnOf: DrawnEndsOf = () => null
) =>
  shapes.map((shape, index) => {
    const arrow = arrowEndsOf(shape, memberTypes.arrow);
    const source = sourceOf(index);

    if (!arrow) {
      if (!isFrameable(shape, memberTypes.frame) || !('frame' in shape.place)) {
        return shape;
      }

      const { place } = shape;
      const frame = link(place.frame);

      return frame
        ? { ...shape, place: { ...place, frame } }
        : {
            ...shape,
            place:
              source?.kind === 'shape' ? source.place : savedPointOf(place),
          };
    }

    const drawn = source ? drawnOf(source.id) : null;
    const relink = (side: BoardArrowSide): BoardArrowEnd => {
      const end = arrow[side];
      const point = drawn?.[side] ?? { x: end.x, y: end.y };

      if (!isBoundArrowEnd(end)) return point;

      const linked = link(end.shape);

      return linked ? { ...end, ...point, shape: linked } : point;
    };

    return { ...shape, end: relink('end'), start: relink('start') };
  });

function toSlots(
  shapes: readonly ElementNode[],
  sources: readonly BoardMemberEntry[],
  drawn: DrawnEndsOf,
  types: BoardMemberTypes
) {
  const slots = new Map(sources.map(({ id }, index) => [id, slotOf(index)]));
  return relinked(
    shapes,
    (id) => slots.get(id),
    types,
    (i) => sources[i],
    drawn
  );
}

const withFreshShapeIds = (
  shapes: readonly ElementNode[],
  memberTypes: BoardMemberTypes
): ElementNode[] => {
  const fresh = shapes.map(() => nanoid());
  const bySlot = new Map(fresh.map((id, index) => [slotOf(index), id]));
  const byId = new Map(
    shapes.flatMap((shape, index) =>
      shapeIdOf(shape) ? [[shapeIdOf(shape), fresh[index]] as const] : []
    )
  );

  return relinked(
    shapes,
    (shape) => bySlot.get(shape) ?? byId.get(shape),
    memberTypes
  ).map((shape, index) => ({ ...shape, shapeId: fresh[index] }));
};

function stackingOf(
  shapes: readonly ElementNode[],
  board: readonly BoardMemberEntry[],
  frameType: string | undefined
) {
  const result: string[] = [];
  const order = shapes
    .map((node, i) => ({ i, key: nodePaintKey(node, frameType) }))
    .sort((a, b) => paintOrder(a.key, b.key));
  for (const layer of [0, 1] as const) {
    let top: string | null = null;
    for (const { node, zIndex } of board) {
      if (
        boardLayerOf(node.type, frameType) === layer &&
        zIndex &&
        (!top || zIndex > top)
      ) {
        top = zIndex;
      }
    }
    const group = order.filter(({ key }) => key.layer === layer);
    const keys = stackingKeysBetween(top, null, group.length);
    group.forEach(({ i }, at) => {
      result[i] = keys[at];
    });
  }
  return result;
}
export function placeShapeCopies(
  shapes: readonly ElementNode[],
  board: readonly BoardMemberEntry[],
  drawnOf: DrawnEndsOf,
  types: BoardMemberTypes,
  place?: BoardPlace
): ElementNode[] {
  const z = stackingOf(shapes, board, types.frame);
  const nodes = withFreshShapeIds(shapes, types).map((node, i) => ({
    ...node,
    zIndex: z[i],
  }));
  const frames = new Map<string, BoardFrameBox>();
  for (const node of nodes) {
    const frame = boardFrameOf(node, types.frame);
    if (frame) frames.set(frame.id, frame);
  }
  const points: BoardPlace[] = [];
  let left = Infinity;
  let top = Infinity;
  const copies = nodes.map((node) => {
    const arrow = arrowEndsOf(node, types.arrow);
    const frame = frames.get(shapeIdOf(node));
    const shape = isFrameable(node, types.frame)
      ? { ...boardPointOf(node.place, (id) => frames.get(id)), size: node.size }
      : undefined;
    const point = arrow?.start ?? frame?.place ?? shape?.point;
    if (point) {
      points.push(point);
      left = Math.min(left, point.x, arrow?.end.x ?? Infinity);
      top = Math.min(top, point.y, arrow?.end.y ?? Infinity);
    }
    return { node, arrow, frame, shape };
  });
  let dx = place ? place.x - left : 0;
  let dy = place ? place.y - top : 0;
  const shifted = ({ x, y }: BoardPlace) => ({ x: x + dx, y: y + dy });
  const at = ({ x, y }: BoardPlace) => `${x},${y}`;
  const taken = new Set(
    board.map((m) =>
      at(m.kind === 'arrow' ? (drawnOf(m.id)?.start ?? m.start) : m.place)
    )
  );
  for (
    let step = 0;
    step <= board.length && points.some((p) => taken.has(at(shifted(p))));
    step += 1
  ) {
    dx += BOARD_COPY_OFFSET;
    dy += BOARD_COPY_OFFSET;
  }
  const candidates: BoardFrameBox[] = [];
  for (const frame of frames.values()) {
    candidates.push({
      ...frame,
      origin: shifted(frame.origin),
      place: shifted(frame.place),
    });
  }
  for (const member of board) {
    if (member.kind === 'frame') candidates.push(member);
  }
  return copies.map(({ node, arrow, frame, shape }) => {
    if (arrow) {
      return {
        ...node,
        start: { ...arrow.start, ...shifted(arrow.start) },
        end: { ...arrow.end, ...shifted(arrow.end) },
      };
    }
    if (frame) {
      return {
        ...node,
        place: { ...shifted(frame.place), origin: shifted(frame.origin) },
      };
    }
    if (!shape) return node;
    return {
      ...node,
      place: placeAmong(
        candidates,
        { place: shifted(shape.point), size: shape.size },
        { requested: shape.frame }
      ),
    };
  });
}
type IsShape = (node: NodeJSON) => node is ElementNode;

const withShapeRoots = (
  slice: Slice,
  isShape: IsShape,
  map: (
    shapes: readonly ElementNode[],
    root: string
  ) => ElementNode[] | undefined
): Slice => {
  if (!slice.value.roots) return slice;

  let changed = false;
  const roots = Object.fromEntries(
    Object.entries(slice.value.roots).map(([name, children]) => {
      const mapped =
        children.length > 0 && children.every(isShape)
          ? map(children, name)
          : undefined;

      if (!mapped) return [name, children];
      changed = true;

      return [name, mapped];
    })
  );

  return changed ? { ...slice, value: { ...slice.value, roots } } : slice;
};

export const withFreshRootShapeIds = (
  slice: Slice,
  isShape: IsShape,
  memberTypes: BoardMemberTypes
) =>
  withShapeRoots(slice, isShape, (shapes) =>
    withFreshShapeIds(shapes, memberTypes)
  );

export const withCarriedRootSlots = (
  slice: Slice,
  isShape: IsShape,
  sourcesIn: (root: string) => readonly BoardMemberEntry[],
  drawnOf: DrawnEndsOf,
  memberTypes: BoardMemberTypes
) =>
  withShapeRoots(slice, isShape, (shapes, root) => {
    const sources = sourcesIn(root);

    if (sources.length !== shapes.length) return undefined;

    return toSlots(shapes, sources, drawnOf, memberTypes);
  });

export const copyBoardMembers = (
  editor: Editor,
  members: BoardMembers,
  resolvedTypes: BoardMemberTypes,
  found: BoardMemberEntry[],
  root: string,
  slice?: Slice
) => {
  const frames = new Set(
    found.flatMap((entry) => (entry.kind === 'frame' ? [entry.id] : []))
  );
  const pickedIds = new Set(found.map(({ id }) => id));
  const held =
    frames.size > 0
      ? members
          .membersIn(root)
          .filter(
            (entry) =>
              entry.kind === 'shape' &&
              entry.frame !== undefined &&
              frames.has(entry.frame) &&
              !pickedIds.has(entry.id)
          )
      : [];
  const sources = [...found, ...held]
    .sort((a, b) => a.path[0] - b.path[0])
    .map((source) => ({ ...paintKeyOf(source, resolvedTypes.frame), source }))
    .sort(paintOrder)
    .map(({ source }) => source);
  const content = toSlots(
    sources.map(({ node }) => node),
    sources,
    members.arrowEnds,
    resolvedTypes
  );
  if (slice) return withSliceContent(slice, content);
  const roots: Record<string, readonly NodeJSON[]> = Object.create(null);
  const collect = (node: NodeJSON) => {
    if (!isElementNode(node)) return;
    for (const childRoot of Object.values(node.childRoots ?? {})) {
      if (!childRoot || Object.hasOwn(roots, childRoot)) continue;
      const children = boardRootChildren(editor, childRoot);
      roots[childRoot] = children;
      children.forEach(collect);
    }
    node.children.forEach(collect);
  };

  content.forEach(collect);
  return {
    openEnd: 0,
    openStart: 0,
    value: {
      children: content,
      ...(Object.keys(roots).length ? { roots } : {}),
    },
  };
};

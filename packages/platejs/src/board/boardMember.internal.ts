import {
  type CodecEntry,
  componentFacet,
  type DocumentValue,
  type ElementNode,
  htmlRule,
  isElementNode,
  nodeKey,
  type NodeKey,
  type Path,
  type Plugin,
  provide,
  type Reader,
  rootGet,
  valueGet,
} from '../core';
import {
  arrowEndsOf,
  type BoardArrowEnd,
  type BoardArrowEnds,
  boardTargetsOn,
  resolveBoardArrow,
} from './boardArrow.internal';
import {
  boardFrameOf,
  type BoardFramePlace,
  boardPointOf,
  type BoardShapePlace,
  isBoardFramePlace,
  isBoardShapePlace,
  isFrameable,
} from './boardFrame.internal';
import {
  type BoardPlace,
  type BoardSize,
  isBoardSize,
} from './boardGeometry.internal';

/** Location descriptor identifying a unique board shape node in a root. */
export type BoardUniqueHolder = Readonly<{
  key: NodeKey;
  path: Path;
  root: string;
}>;

const getBoardShapeId = (node: ElementNode): string => {
  if (typeof node.shapeId === 'string' && node.shapeId.length > 0) {
    return node.shapeId;
  }
  if (typeof node.id === 'string' && node.id.length > 0) {
    return node.id;
  }

  return '';
};

interface CachedShapeEntry {
  readonly node: ElementNode;
  readonly path: Path;
  readonly root: string;
}

const SHAPE_INDEX_BY_DOC = new WeakMap<
  DocumentValue,
  Map<string, CachedShapeEntry>
>();

const getShapeIndex = (doc: DocumentValue): Map<string, CachedShapeEntry> => {
  let index = SHAPE_INDEX_BY_DOC.get(doc);

  if (!index) {
    index = new Map();
    const { roots } = doc;

    if (roots) {
      for (const rootName of Object.keys(roots)) {
        if (!Object.hasOwn(roots, rootName)) continue;
        const list = roots[rootName];

        if (!Array.isArray(list)) continue;
        for (let i = 0; i < list.length; i += 1) {
          const child = list[i];

          if (!isElementNode(child)) continue;
          const id = getBoardShapeId(child);

          if (id && !index.has(id)) {
            index.set(id, { node: child, path: [i], root: rootName });
          }
        }
      }
    }
    SHAPE_INDEX_BY_DOC.set(doc, index);
  }

  return index;
};

const resolveShapeKey = (
  reader: Reader,
  node: ElementNode,
  path: Path,
  root: string
): NodeKey => nodeKey(reader, node) ?? (`${root}:${path.join(',')}` as NodeKey);

/** O(1)-amortized lookup of a board member by `shapeId` across named roots. */
export const findUniqueShapeHolder = (
  reader: Reader,
  id: string
): readonly [BoardUniqueHolder, ElementNode] | undefined => {
  if (!id) return undefined;
  const hit = getShapeIndex(valueGet(reader)).get(id);

  if (!hit) return undefined;

  return [
    {
      key: resolveShapeKey(reader, hit.node, hit.path, hit.root),
      path: hit.path,
      root: hit.root,
    },
    hit.node,
  ] as const;
};

/** Resolved shape member entry with geometry and stacking metadata. */
export type BoardShapeEntry = BoardUniqueHolder &
  Readonly<{
    frame?: string;
    id: string;
    kind: 'shape';
    node: ElementNode;
    place: BoardPlace;
    size: BoardSize;
    zIndex: string;
  }>;

/** Resolved frame member entry with origin, geometry, and stacking metadata. */
export type BoardFrameEntry = BoardUniqueHolder &
  Readonly<{
    id: string;
    kind: 'frame';
    node: ElementNode;
    origin: BoardPlace;
    place: BoardPlace;
    size: BoardSize;
    zIndex: string;
  }>;

/** Resolved arrow member entry with start, end, and stacking metadata. */
export type BoardArrowEntry = BoardUniqueHolder &
  Readonly<{
    end: BoardArrowEnd;
    id: string;
    kind: 'arrow';
    node: ElementNode;
    start: BoardArrowEnd;
    zIndex: string;
  }>;

/** Union of resolved arrow, frame, and shape entries on a board. */
export type BoardMemberEntry =
  | BoardArrowEntry
  | BoardFrameEntry
  | BoardShapeEntry;

export type BoardMemberTypes = Readonly<{
  arrow: string | undefined;
  frame: string | undefined;
}>;

export const boardMembersOf = (
  reader: Reader,
  memberTypes: BoardMemberTypes
) => {
  const nodeOf = (id: string) => findUniqueShapeHolder(reader, id);

  const frameOf = (
    holder: BoardUniqueHolder,
    node: ElementNode
  ): BoardFrameEntry | undefined => {
    if (memberTypes.frame === undefined || node.type !== memberTypes.frame) {
      return undefined;
    }

    const place = node.place as BoardFramePlace | undefined;
    const size = node.size as BoardSize | undefined;
    const id = getBoardShapeId(node);
    const zIndex = typeof node.zIndex === 'string' ? node.zIndex : '';

    return isBoardFramePlace(place) && isBoardSize(size) && id && zIndex
      ? {
          ...holder,
          id,
          kind: 'frame',
          node,
          origin: place.origin,
          place: { x: place.x, y: place.y },
          size,
          zIndex,
        }
      : undefined;
  };

  const entryOf = (
    holder: BoardUniqueHolder,
    node: ElementNode,
    frameOn: (id: string) => BoardFrameEntry | undefined
  ): BoardMemberEntry | null => {
    if (memberTypes.frame !== undefined && node.type === memberTypes.frame) {
      return frameOf(holder, node) ?? null;
    }

    const id = getBoardShapeId(node);
    const zIndex = typeof node.zIndex === 'string' ? node.zIndex : '';
    const arrow = arrowEndsOf(node, memberTypes.arrow);

    if (!id || !zIndex) return null;
    if (arrow) return { ...holder, ...arrow, id, kind: 'arrow', node, zIndex };

    const stored = node.place as BoardShapePlace | undefined;
    const size = node.size as BoardSize | undefined;

    if (!isBoardShapePlace(stored) || !isBoardSize(size)) return null;

    const { frame: inFrame, point } = boardPointOf(stored, frameOn);

    return {
      ...holder,
      ...(inFrame === undefined ? {} : { frame: inFrame }),
      id,
      kind: 'shape',
      node,
      place: point,
      size,
      zIndex,
    };
  };

  const frameIn = (root: string) => (id: string) => {
    const found = nodeOf(id);

    return found?.[0].root === root ? frameOf(...found) : undefined;
  };

  const heldIn = (root: string) => {
    const list = rootGet(reader, root) ?? [];
    const out: Array<readonly [BoardUniqueHolder, ElementNode]> = [];

    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];

      if (!isElementNode(node)) continue;
      const id = getBoardShapeId(node);

      if (!id) continue;
      out.push([
        {
          key: resolveShapeKey(reader, node, [i], root),
          path: [i],
          root,
        },
        node,
      ] as const);
    }

    return out;
  };

  const framesIn = (root: string) =>
    heldIn(root).flatMap(([holder, node]) => frameOf(holder, node) ?? []);

  const member = (id: string) => {
    const found = nodeOf(id);

    return found ? entryOf(...found, frameIn(found[0].root)) : null;
  };

  return {
    arrowEnds: (
      id: string,
      sizeOf?: (member: BoardFrameEntry | BoardShapeEntry) => BoardSize
    ): BoardArrowEnds | null => {
      const arrow = member(id);

      return arrow?.kind === 'arrow'
        ? resolveBoardArrow(arrow, boardTargetsOn(member, arrow.root, sizeOf))
        : null;
    },
    framesIn,
    member,
    membersIn: (root: string): BoardMemberEntry[] => {
      const held = heldIn(root);
      const frames = new Map(
        held.flatMap(([holder, node]) => {
          const frame = frameOf(holder, node);

          return frame ? [[frame.id, frame] as const] : [];
        })
      );

      return held.flatMap(([holder, node]) => {
        const entry = entryOf(holder, node, (id) => frames.get(id));

        return entry ? [entry] : [];
      });
    },
  };
};

export type BoardMembers = ReturnType<typeof boardMembersOf>;

export const boardNodeMembersOf = (
  reader: Reader,
  frameType: string | undefined
) => ({
  member: (id: string): BoardFrameEntry | BoardShapeEntry | null => {
    const found = findUniqueShapeHolder(reader, id);

    if (!found) return null;

    const [holder, node] = found;
    const frame = boardFrameOf(node, frameType);

    if (frame) return { ...holder, ...frame, kind: 'frame', node };
    if (!isFrameable(node, frameType) || typeof node.zIndex !== 'string') {
      return null;
    }

    const { frame: inFrame, point } = boardPointOf(node.place, (shape) => {
      const framed = findUniqueShapeHolder(reader, shape);

      return framed?.[0].root === holder.root
        ? boardFrameOf(framed[1], frameType)
        : undefined;
    });

    return {
      ...holder,
      ...(inFrame === undefined ? {} : { frame: inFrame }),
      id,
      kind: 'shape',
      node,
      place: point,
      size: node.size,
      zIndex: node.zIndex,
    };
  },
});

export type BoardMemberOptions = {
  readonly component?: unknown;
  readonly [key: string]: unknown;
};
export const boardMemberPlugins = (
  key: string,
  schema: Plugin,
  codec: CodecEntry,
  { component }: BoardMemberOptions
) => {
  const items: Plugin[] = [schema, htmlRule(key, codec)];
  if (component != null) {
    items.push(
      provide(componentFacet, { component, pluginKey: key, type: key })
    );
  }
  return items;
};

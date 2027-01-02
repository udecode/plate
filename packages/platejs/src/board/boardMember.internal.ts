import {
  type Doc,
  type Editor,
  type NodeJSON,
  type Slice,
  isElementNode,
  type ElementNode,
  type NodeKey,
  type Reader,
  stateOf,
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
  boardPointOf,
  type BoardShapePlace,
  isBoardShapePlace,
} from './boardFrame.internal';
import {
  type BoardPlace,
  boardRootEntries,
  getBoardMemberTypes,
  type BoardSize,
  isBoardSize,
} from './boardGeometry.internal';

/** Location descriptor identifying a unique board shape node in a root. */
export type BoardUniqueHolder = Readonly<{
  key: NodeKey;
  path: readonly number[];
  root: string;
}>;

export const shapeIdOf = (node: ElementNode) =>
  typeof node.shapeId === 'string' && node.shapeId
    ? node.shapeId
    : (node.id ?? '');

type CachedShapeEntry = readonly [BoardUniqueHolder, ElementNode];

type RootMembers = {
  held: CachedShapeEntry[];
  byId: Map<string, CachedShapeEntry>;
};
const cachedRoots = new WeakMap<
  Reader,
  { doc: Doc; roots: Map<string, RootMembers> }
>();
function rootsOf(reader: Reader) {
  const { doc } = stateOf(reader);
  let cache = cachedRoots.get(reader);
  if (!cache) {
    cache = { doc, roots: new Map() };
    cachedRoots.set(reader, cache);
  } else if (cache.doc !== doc) {
    const names = new Set(doc.roots());
    for (const root of cache.roots.keys()) {
      if (!names.has(root) || doc.splices(cache.doc, root).length) {
        cache.roots.delete(root);
      }
    }
    cache.doc = doc;
  }
  return cache.roots;
}
function rootMembers(reader: Reader, root: string) {
  const roots = rootsOf(reader);
  const old = roots.get(root);
  if (old) return old;
  const byId = new Map<string, CachedShapeEntry>();
  const held = boardRootEntries(reader, root).map(([key, i, node]) => {
    const pair: CachedShapeEntry = [{ key, path: [i], root }, node];
    const id = shapeIdOf(node);
    if (id && !byId.has(id)) byId.set(id, pair);
    return pair;
  });
  const result = { held, byId };
  roots.set(root, result);
  return result;
}
/** Find a shape in document root order, reusing the index for unchanged roots. */
export function findUniqueShapeHolder(
  reader: Reader,
  id: string
): CachedShapeEntry | undefined {
  if (!id) return undefined;
  for (const root of stateOf(reader).doc.roots()) {
    const found = rootMembers(reader, root).byId.get(id);
    if (found) return found;
  }
  return undefined;
}
type Member<K extends string> = BoardUniqueHolder &
  Readonly<{
    id: string;
    kind: K;
    node: ElementNode;
    zIndex: string;
  }>;
type BoxMember<K extends string> = Member<K> &
  Readonly<{ place: BoardPlace; size: BoardSize }>;
/** Resolved non-frame, non-arrow shape entry on a board. */
export type BoardShapeEntry = BoxMember<'shape'> & Readonly<{ frame?: string }>;
/** Resolved grouping frame entry on a board. */
export type BoardFrameEntry = BoxMember<'frame'> &
  Readonly<{ origin: BoardPlace }>;
/** Resolved connector arrow entry on a board. */
export type BoardArrowEntry = Member<'arrow'> &
  Readonly<{ end: BoardArrowEnd; start: BoardArrowEnd }>;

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
    const frame = boardFrameOf(node, memberTypes.frame);
    const id = shapeIdOf(node);
    return frame?.zIndex && id
      ? { ...holder, ...frame, id, kind: 'frame', node }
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

    const id = shapeIdOf(node);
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
    const found = rootMembers(reader, root).byId.get(id);
    return found && frameOf(...found);
  };

  const heldIn = (root: string) => rootMembers(reader, root).held;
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
      const frames = new Map(framesIn(root).map((frame) => [frame.id, frame]));
      return heldIn(root).flatMap(
        ([holder, node]) => entryOf(holder, node, (id) => frames.get(id)) ?? []
      );
    },
  };
};

export type BoardMembers = ReturnType<typeof boardMembersOf>;

export const boardSliceMembers = (editor: Editor) => {
  const memberTypeSet = new Set(getBoardMemberTypes(editor));
  const isShape = (node: NodeJSON | null | undefined): node is ElementNode =>
    !!node && isElementNode(node) && memberTypeSet.has(node.type);
  const shapesOf = (slice: Slice): ElementNode[] | null =>
    slice.openStart === 0 &&
    slice.openEnd === 0 &&
    slice.value.children.length > 0 &&
    slice.value.children.every(isShape)
      ? [...slice.value.children]
      : null;

  return { isShape, shapesOf };
};

import {
  blocksInsert,
  type ContentSlice,
  contentSliceFromJSON,
  type Descendant,
  type Editor,
  isElementNode,
  type NodeKey,
  nodesGet,
  nodesReplaceChildren,
  nodesSet,
  type Path,
  recordGet,
  recordsGet,
  rootGet,
  selectionSetNodes,
  sliceReplace,
  type Transaction,
} from '../core';
import { nanoid } from '../core/nanoid';
import type { SpatialRect } from '../spatial';
import type { BoardElement } from './BaseBoardPlugin';
import {
  ARROW_SIDES,
  type BoardArrowEnds,
  boardTargetsOn,
  isBoundArrowEnd,
  resolveBoardArrow,
} from './boardArrow.internal';
import {
  moveShapesTo,
  paintKeyOf,
  paintOrder,
  placeShapeCopies,
  shapeIdOf,
  withFreshRootShapeIds,
  withSliceContent,
  withSourcePaintOrder,
} from './boardCopy.internal';
import {
  type BoardShapePlace,
  boxesOverlap,
  isBoardShapePlace,
  placeAmong,
} from './boardFrame.internal';
import {
  BOARD_SHAPES_SLOT,
  type BoardPlace,
  type BoardRestackDirection,
  boardShapesRootOf,
  resolveBoardTarget,
  restackKeys,
  shapeSelectionMode,
  writeBoard,
} from './boardGeometry.internal';
import {
  type BoardPictureMeasuredSize,
  getBoardPresentationToken,
  isAutoSizeBoardText,
  lentBoardSizeFor,
  pictureBoardHeightsOf,
  resolvePictureBoardSize,
} from './boardHeights.internal';
import {
  type BoardFrameEntry,
  type BoardMemberEntry,
  type BoardMembers,
  boardMembersOf,
  type BoardShapeEntry,
} from './boardMember.internal';
import {
  flooredSizeKeepingRatio,
  keepsBoardRatio,
} from './boardRatio.internal';
import { boardShapesOf, boardSliceMembers } from './boardShape.internal';
import {
  type BoardStrokePath,
  boardStrokePointsOf,
  boardStrokeWidthOf,
  boardStrokePath as computeBoardStrokePath,
} from './boardStroke.internal';
import { boardTypesOf, type BoardTypes } from './boardTypes.internal';
/** Spatial card record with bounds and label on a board. */
export interface BoardCard extends SpatialRect {
  readonly label: string;
}

/** Commands exposed by the board plugin to mutate shapes and cards. */
export type BoardPluginCommands = Readonly<{
  insert: (
    props?: Readonly<{ height?: number; id?: string; [key: string]: unknown }>,
    opts?: Readonly<{ at?: Path; root?: string; select?: boolean }>
  ) => NodeKey | null;
  insertCopy: (
    slice: ContentSlice,
    options: Readonly<{ board: NodeKey | string; place?: BoardPlace }>
  ) => string[] | undefined;
  move: (ids: readonly string[], delta: BoardPlace) => boolean;
  moveCard: (boardId: string, cardId: string, x: number, y: number) => void;
  remove: (ids: readonly string[]) => boolean;
  removeFrame: (frameId: string) => boolean;
  resize: (
    id: string,
    rect: Readonly<{
      height: number;
      width: number;
      x?: number;
      y?: number;
    }>
  ) => boolean;
  restack: (
    ids: readonly string[],
    direction: BoardRestackDirection
  ) => boolean;
  shape: (id: string) => BoardMemberEntry | null;
  shapes: (board: NodeKey | string) => BoardMemberEntry[];
  upsertCard: (boardId: string, card: BoardCard) => void;
}>;

/** Read API exposed by the board plugin for querying board members. */
export type BoardPluginApi = Readonly<{
  arrowEnds: (id: string) => BoardArrowEnds | null;
  listCards: (boardId: string) => BoardCard[];
  shape: (id: string) => BoardMemberEntry | null;
  shapes: (board: NodeKey | string) => BoardMemberEntry[];
  slice: (ids: readonly string[]) => ContentSlice | null;
  strokePath: (id: string) => BoardStrokePath | null;
}>;

const boardContext = (editor: Editor, tx?: Transaction) => {
  const types = boardTypesOf(editor);
  const resolvedTypes = { arrow: types.arrow(), frame: types.frame() };

  return {
    members: boardMembersOf(tx ?? editor, resolvedTypes),
    resolvedTypes,
    types,
  };
};

const sized = (
  types: BoardTypes,
  entry: BoardMemberEntry,
  heights: ReadonlyMap<string, BoardPictureMeasuredSize> | undefined
): BoardMemberEntry => {
  if (!heights || entry.kind === 'arrow') return entry;

  const size = resolvePictureBoardSize(entry, heights, types.text());

  return size === entry.size ? entry : { ...entry, size };
};

const entriesOf = (members: BoardMembers, ids: readonly string[]) =>
  ids.flatMap((id) => members.member(id) ?? []);

const membersOf = (members: BoardMembers, frame: BoardFrameEntry) =>
  members
    .membersIn(frame.root)
    .filter(
      (member): member is BoardShapeEntry =>
        member.kind === 'shape' && member.frame === frame.id
    );

const byRoot = (entries: readonly BoardMemberEntry[]) => {
  const groups = new Map<string, BoardMemberEntry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.root);
    if (group) group.push(entry);
    else groups.set(entry.root, [entry]);
  }
  return groups;
};

const removeEntries = (
  editor: Editor,
  tx: Transaction,
  members: BoardMembers,
  types: BoardTypes,
  removed: readonly BoardMemberEntry[]
) => {
  const gone = new Set(removed.map(({ id }) => id));
  const presentation = getBoardPresentationToken(editor);

  const groups = byRoot(removed);
  for (const root of groups.keys()) {
    const targetOnBoard = boardTargetsOn(members.member, root, (member) =>
      lentBoardSizeFor(presentation, root, member, types.text())
    );

    for (const arrow of members.membersIn(root)) {
      if (arrow.kind !== 'arrow' || gone.has(arrow.id)) continue;

      const loose = ARROW_SIDES.filter((side) => {
        const end = arrow[side];

        return isBoundArrowEnd(end) && gone.has(end.shape);
      });
      const drawn =
        loose.length > 0 ? resolveBoardArrow(arrow, targetOnBoard) : null;

      if (!drawn) continue;
      nodesSet(
        tx,
        Object.fromEntries(
          loose.map((side) => [side, { ...arrow[side], ...drawn[side] }])
        ),
        { at: arrow.path, root: arrow.root }
      );
    }
  }

  // Remove in descending index order per root so indices stay valid.
  for (const [root, list] of groups) {
    const sorted = list.sort((a, b) => b.path[0] - a.path[0]);
    for (const entry of sorted) {
      nodesReplaceChildren(tx, [], {
        at: [],
        count: 1,
        index: entry.path[0],
        root,
      });
    }
  }
};

/** Resolves the drawn start and end coordinates of board arrow `id` on `editor`. */
export const boardArrowEnds = (
  editor: Editor,
  id: string
): BoardArrowEnds | null => {
  const { members, types } = boardContext(editor);

  const heights = pictureBoardHeightsOf(editor);

  return members.arrowEnds(
    id,
    heights
      ? (member) => resolvePictureBoardSize(member, heights, types.text())
      : undefined
  );
};

/** Lists all stored board card records for `boardId` on `editor`. */
export const boardListCards = (
  editor: Editor,
  boardId: string
): BoardCard[] => {
  const recs = recordsGet(editor);
  const key = `board:${boardId}`;
  const col = Object.hasOwn(recs, key) ? recs[key] : {};

  return Object.values(col) as unknown as BoardCard[];
};

/** Looks up a board member (shape, frame, or arrow) by `shapeId` on `target`. */
export const boardShape = (
  target: Editor | Transaction,
  id: string
): BoardMemberEntry | null => {
  const { editor, tx } = resolveBoardTarget(target);
  const { members, types } = boardContext(editor, tx);
  const entry = members.member(id);

  return entry && !tx
    ? sized(types, entry, pictureBoardHeightsOf(editor))
    : entry;
};

/** Lists all members belonging to `board` (key or root name) on `target`. */
export const boardShapes = (
  target: Editor | Transaction,
  board: NodeKey | string
): BoardMemberEntry[] => {
  const { editor, tx } = resolveBoardTarget(target);
  const { members, types } = boardContext(editor, tx);
  const entries = boardShapesOf(tx ?? editor, members, board);
  const heights = tx ? undefined : pictureBoardHeightsOf(editor);

  return heights
    ? entries.map((entry) => sized(types, entry, heights))
    : entries;
};

/** Builds a closed transferable `ContentSlice` containing the board shapes with `ids` on `editor`. */
export const boardSlice = (
  editor: Editor,
  ids: readonly string[]
): ContentSlice | null => {
  const { members, resolvedTypes } = boardContext(editor);

  const found = entriesOf(members, ids);
  const root = found[0]?.root;

  if (
    found.length === 0 ||
    root === undefined ||
    found.some((entry) => entry.root !== root)
  ) {
    return null;
  }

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
  const sources =
    held.length > 0
      ? [...found, ...held].toSorted((a, b) => a.path[0] - b.path[0])
      : found;
  const roots: Record<string, readonly Descendant[]> = Object.create(null);
  const collect = (node: Descendant) => {
    if (!isElementNode(node)) return;
    for (const childRoot of Object.values(node.childRoots ?? {})) {
      if (!childRoot || Object.hasOwn(roots, childRoot)) continue;
      const children = rootGet(editor, childRoot) ?? [];
      roots[childRoot] = children;
      children.forEach(collect);
    }
    node.children.forEach(collect);
  };
  const content = sources.map(({ node }) => node);
  content.forEach(collect);
  const base = contentSliceFromJSON({
    content,
    openEnd: 0,
    openStart: 0,
    ...(Object.keys(roots).length ? { roots } : {}),
  });

  return withSourcePaintOrder(
    base,
    content,
    sources,
    members.arrowEnds,
    resolvedTypes
  );
};

/** Computes the rendered SVG stroke outline path for board stroke shape `id` on `editor`. */
export const boardStrokePath = (
  editor: Editor,
  id: string
): BoardStrokePath | null => {
  const { members, types } = boardContext(editor);

  const entry = members.member(id);

  if (entry?.kind !== 'shape') return null;

  const points = boardStrokePointsOf(entry, types.stroke());

  return points
    ? computeBoardStrokePath(points, entry.size, boardStrokeWidthOf(entry))
    : null;
};

/** Inserts a new board block and its exclusive shapes root into `target` and returns its node key. */
export const boardInsert = (
  target: Editor | Transaction,
  props?: Readonly<{ height?: number; id?: string; [key: string]: unknown }>,
  opts?: Readonly<{ at?: Path; root?: string; select?: boolean }>
): NodeKey | null =>
  writeBoard(
    target,
    (_editor, tx, type) => {
      const boardId =
        typeof props?.id === 'string' && props.id.length > 0
          ? props.id
          : nanoid();
      const rootName = `${type}:${boardId}`;
      const height =
        typeof props?.height === 'number' &&
        Number.isFinite(props.height) &&
        props.height > 0
          ? props.height
          : 480;
      const boardNode: BoardElement = {
        childRoots: { [BOARD_SHAPES_SLOT]: rootName },
        children: [{ text: '' }],
        height,
        id: boardId,
        type,
      };
      const selection = tx.selection();
      const targetRoot =
        opts?.root ??
        (!opts?.at && selection?.kind === 'text' ? selection.root : undefined);
      const path = blocksInsert(tx, boardNode, {
        at: opts?.at,
        root: targetRoot,
        replaceEmpty: false,
      });
      if (!path) return null;
      tx.createRoot(rootName, []);
      const inserted = nodesGet(tx, path, targetRoot)?.[0];
      const boardKey = inserted ? (tx.key(inserted) as NodeKey) : null;

      if (opts?.select) {
        tx.setSelection({
          kind: 'node',
          paths: [path],
          ...(targetRoot !== undefined ? { root: targetRoot } : {}),
        });
      }

      return boardKey;
    },
    null,
    'board'
  );

/** Inserts copies of board shapes from `slice` onto `options.board` on `target`, returning fresh shape IDs. */
export const boardInsertCopy = (
  target: Editor | Transaction,
  slice: ContentSlice,
  options: Readonly<{ board: NodeKey | string; place?: BoardPlace }>
): string[] | undefined =>
  writeBoard(
    target,
    (editor, tx) => {
      const { board, place } = options;
      const { members, resolvedTypes } = boardContext(editor, tx);
      const { isShape, shapesOf } = boardSliceMembers(editor);
      const root = boardShapesRootOf(tx, board);
      const normalized = contentSliceFromJSON(slice);
      const shapes = shapesOf(normalized);

      if (!root || !shapes) return undefined;

      const positioned = place
        ? moveShapesTo(shapes, place, resolvedTypes)
        : shapes;
      const landed = placeShapeCopies(
        positioned,
        members.membersIn(root),
        members.arrowEnds,
        resolvedTypes
      );
      const count = (rootGet(tx, root) ?? []).length;

      const copies = landed.map((shape) => {
        const lists = new Map<string, string>();
        const copy = (node: Descendant): Descendant => {
          if (!isElementNode(node)) return node;
          const { listId } = node;
          if (typeof listId === 'string' && !lists.has(listId)) {
            lists.set(listId, nanoid());
          }
          return {
            ...node,
            ...(typeof listId === 'string'
              ? { listId: lists.get(listId) }
              : {}),
            children: node.children.map(copy),
          };
        };
        return { ...shape, children: shape.children.map(copy) };
      });
      const sliceToInsert = withFreshRootShapeIds(
        withSliceContent(normalized, copies),
        isShape,
        resolvedTypes
      );
      if (
        !sliceReplace(tx, sliceToInsert, {
          at: { kind: 'node', paths: [], root },
          root,
        })
      ) {
        return undefined;
      }
      const inserted = (rootGet(tx, root) ?? [])
        .slice(count)
        .filter(isElementNode);
      const paths = inserted.map((_, offset) => [count + offset] as Path);

      selectionSetNodes(tx, paths, {
        mode: shapeSelectionMode(tx.schema, landed),
        root,
      });

      return inserted.map((node) => shapeIdOf(node));
    },
    undefined
  );

/** Translates the board members identified by `ids` by `delta` on `target`. */
export const boardMove = (
  target: Editor | Transaction,
  ids: readonly string[],
  delta: BoardPlace
): boolean =>
  writeBoard(
    target,
    (editor, tx) => {
      const { members } = boardContext(editor, tx);
      const shift = ({ x, y }: BoardPlace) => ({
        x: x + delta.x,
        y: y + delta.y,
      });
      const entries = entriesOf(members, ids);

      if (entries.length === 0) return false;
      const moved = new Set(
        entries.flatMap((entry) => (entry.kind === 'frame' ? [entry.id] : []))
      );
      const framesAfter = new Map(
        [...new Set(entries.map(({ root }) => root))].map((root) => [
          root,
          members.framesIn(root).map((frame) =>
            moved.has(frame.id)
              ? {
                  ...frame,
                  origin: shift(frame.origin),
                  place: shift(frame.place),
                }
              : frame
          ),
        ])
      );

      for (const entry of entries) {
        if (entry.kind === 'frame') {
          nodesSet(
            tx,
            {
              place: {
                ...shift(entry.place),
                origin: shift(entry.origin),
              },
            },
            { at: entry.path, root: entry.root }
          );
        } else if (entry.kind === 'shape') {
          if (entry.frame !== undefined && moved.has(entry.frame)) continue;
          const current = entry.node.place as BoardShapePlace | undefined;

          nodesSet(
            tx,
            {
              place: placeAmong(
                framesAfter.get(entry.root) ?? [],
                { place: shift(entry.place), size: entry.size },
                { current: isBoardShapePlace(current) ? current : undefined }
              ),
            },
            { at: entry.path, root: entry.root }
          );
        } else {
          const targetOnBoard = boardTargetsOn(members.member, entry.root);
          const ends = Object.fromEntries(
            ARROW_SIDES.flatMap((side) => {
              const end = entry[side];

              return isBoundArrowEnd(end) && targetOnBoard(end.shape)
                ? []
                : [[side, { ...end, ...shift(end) }]];
            })
          );

          if (Object.keys(ends).length > 0) {
            nodesSet(tx, ends, { at: entry.path, root: entry.root });
          }
        }
      }

      return true;
    },
    false
  );

/** Updates the `(x, y)` coordinates of a stored card record on `boardId` in `target`. */
export const boardMoveCard = (
  target: Editor | Transaction,
  boardId: string,
  cardId: string,
  x: number,
  y: number
): void =>
  writeBoard(
    target,
    (editor, tx) => {
      const existing = recordGet(editor, `board:${boardId}`, cardId) as
        | BoardCard
        | undefined;

      if (!existing) return;
      tx.setRecord(`board:${boardId}`, cardId, { ...existing, x, y });
    },
    undefined
  );

/** Removes the board members identified by `ids` (and any shapes held by removed frames) on `target`. */
export const boardRemove = (
  target: Editor | Transaction,
  ids: readonly string[]
): boolean =>
  writeBoard(
    target,
    (editor, tx) => {
      const { members, types } = boardContext(editor, tx);
      const removed = entriesOf(members, ids);

      if (removed.length === 0) return false;
      const held = removed.flatMap((entry) =>
        entry.kind === 'frame' ? membersOf(members, entry) : []
      );

      removeEntries(editor, tx, members, types, [
        ...new Map(
          [...removed, ...held].map((entry) => [entry.id, entry])
        ).values(),
      ]);

      return true;
    },
    false
  );

/** Removes board frame `frameId` on `target` while releasing its held shapes to board coordinates. */
export const boardRemoveFrame = (
  target: Editor | Transaction,
  frameId: string
): boolean =>
  writeBoard(
    target,
    (editor, tx) => {
      const { members, types } = boardContext(editor, tx);
      const frame = members.member(frameId);

      if (frame?.kind !== 'frame') return false;
      for (const member of membersOf(members, frame)) {
        nodesSet(
          tx,
          { place: member.place },
          { at: member.path, root: member.root }
        );
      }
      removeEntries(editor, tx, members, types, [frame]);

      return true;
    },
    false
  );

/** Resizes (and optionally repositions) board member `id` to `rect` on `target`. */
export const boardResize = (
  target: Editor | Transaction,
  id: string,
  rect: Readonly<{
    height: number;
    width: number;
    x?: number;
    y?: number;
  }>
): boolean =>
  writeBoard(
    target,
    (editor, tx) => {
      const { members, types } = boardContext(editor, tx);
      const entry = members.member(id);

      if (!entry || entry.kind === 'arrow') return false;
      const box = {
        place: { x: rect.x ?? entry.place.x, y: rect.y ?? entry.place.y },
        size: { height: rect.height, width: rect.width },
      };

      if (entry.kind === 'shape') {
        const shape = keepsBoardRatio(editor)(entry.node)
          ? {
              ...box,
              size: flooredSizeKeepingRatio(entry.size, 'width', rect.width),
            }
          : box;
        const current = entry.node.place as BoardShapePlace | undefined;

        nodesSet(
          tx,
          {
            ...(isAutoSizeBoardText(entry.node, types.text())
              ? { autoSize: false }
              : {}),
            place: placeAmong(members.framesIn(entry.root), shape, {
              current: isBoardShapePlace(current) ? current : undefined,
            }),
            size: shape.size,
          },
          { at: entry.path, root: entry.root }
        );

        return true;
      }

      nodesSet(
        tx,
        {
          place: { ...box.place, origin: entry.origin },
          size: box.size,
        },
        { at: entry.path, root: entry.root }
      );
      for (const member of membersOf(members, entry)) {
        if (!boxesOverlap(box, member)) {
          nodesSet(
            tx,
            { place: member.place },
            { at: member.path, root: member.root }
          );
        }
      }

      return true;
    },
    false
  );

/** Reorders the z-index stacking order of board members `ids` in `direction` on `target`. */
export const boardRestack = (
  target: Editor | Transaction,
  ids: readonly string[],
  direction: BoardRestackDirection
): boolean =>
  writeBoard(
    target,
    (editor, tx) => {
      const { members, resolvedTypes } = boardContext(editor, tx);
      let changed = false;
      for (const [root, group] of byRoot(entriesOf(members, ids))) {
        const targetIds = new Set(group.map((entry) => entry.id));
        const order = members
          .membersIn(root)
          .map((member) => ({
            ...paintKeyOf(member, resolvedTypes.frame),
            path: member.path,
          }))
          .sort(paintOrder);

        for (const layer of [0, 1] as const) {
          for (const [{ path }, zIndex] of restackKeys(
            order.filter((member) => member.layer === layer),
            targetIds,
            direction
          )) {
            nodesSet(tx, { zIndex }, { at: path, root });
            changed = true;
          }
        }
      }

      return changed;
    },
    false
  );

/** Inserts or updates a stored `BoardCard` record on `boardId` in `target`. */
export const boardUpsertCard = (
  target: Editor | Transaction,
  boardId: string,
  card: BoardCard
): void =>
  writeBoard(
    target,
    (_editor, tx) => {
      tx.setRecord(`board:${boardId}`, card.id, card);
    },
    undefined
  );

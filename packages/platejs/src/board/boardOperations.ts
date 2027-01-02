import {
  byId,
  type Editor,
  hasRoot,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  removeNode,
  replace,
  rootsCreate,
  select,
  selectionOf,
  setProps,
  type Slice,
  type Transaction,
} from '../core';
import { nanoid } from '../core/nanoid';
import { selectionRoot } from '../core/tree-selection';
import type { BoardElement } from './BaseBoardPlugin';
import {
  ARROW_SIDES,
  type BoardArrowEnds,
  boardTargetsOn,
  isBoundArrowEnd,
  resolveBoardArrow,
} from './boardArrow.internal';
import {
  paintKeyOf,
  paintOrder,
  placeShapeCopies,
  withFreshRootShapeIds,
  withSliceContent,
  copyBoardMembers,
} from './boardCopy.internal';
import {
  type BoardFrameBox,
  boxesOverlap,
  isBoardShapePlace,
  placeAmong,
} from './boardFrame.internal';
import {
  BOARD_SHAPES_SLOT,
  type BoardPlace,
  type BoardSize,
  type BoardRestackDirection,
  boardRootEntries,
  boardShapesRootOf,
  resolveBoardTarget,
  restackKeys,
  shapeSelectionMode,
  writeBoard,
} from './boardGeometry.internal';
import { isAutoSizeBoardText, lentBoardSizeFor } from './boardHeights.internal';
import {
  type BoardMemberEntry,
  type BoardMembers,
  boardMembersOf,
  boardSliceMembers,
  shapeIdOf,
  type BoardShapeEntry,
} from './boardMember.internal';
import {
  type BoardStrokePath,
  boardStrokePointsOf,
  boardStrokeWidthOf,
  boardStrokePath as computeBoardStrokePath,
} from './boardStroke.internal';
import { boardTypesOf } from './boardTypes.internal';
import { flooredSizeKeepingRatio } from './lib/boardBounds.internal';

type Target = Editor | Transaction;
type ResizeBox = BoardSize & Partial<BoardPlace>;
type CopyDestination = Readonly<{
  board: NodeKey | string;
  place?: BoardPlace;
}>;
type BoardProps = Readonly<{
  height?: number;
  id?: string;
  [key: string]: unknown;
}>;
type InsertOptions = Readonly<{
  at?: readonly number[];
  root?: string;
  select?: boolean;
}>;
/** Commands exposed by the board plugin to mutate shapes. */
export type BoardPluginCommands = Readonly<{
  insert: (props?: BoardProps, opts?: InsertOptions) => NodeKey | null;
  insertCopy: (slice: Slice, options: CopyDestination) => string[] | undefined;
  move: (ids: readonly string[], delta: BoardPlace) => boolean;
  remove: (ids: readonly string[]) => boolean;
  removeFrame: (frameId: string) => boolean;
  resize: (id: string, rect: ResizeBox) => boolean;
  restack: (
    ids: readonly string[],
    direction: BoardRestackDirection
  ) => boolean;
  shape: (id: string) => BoardMemberEntry | null;
  shapes: (board: NodeKey | string) => BoardMemberEntry[];
}>;

/** Read API exposed by the board plugin for querying board members. */
export type BoardPluginApi = Readonly<{
  arrowEnds: (id: string) => BoardArrowEnds | null;
  shape: (id: string) => BoardMemberEntry | null;
  shapes: (board: NodeKey | string) => BoardMemberEntry[];
  slice: (ids: readonly string[]) => Slice | null;
  strokePath: (id: string) => BoardStrokePath | null;
}>;

const boardContext = (editor: Editor, tx?: Transaction) => {
  const types = boardTypesOf(editor);
  const resolvedTypes = types.links();

  return {
    editor,
    members: boardMembersOf(tx ?? editor, resolvedTypes),
    resolvedTypes,
    types,
  };
};

const entriesOf = (members: BoardMembers, ids: readonly string[]) =>
  ids.flatMap((id) => members.member(id) ?? []);

function reparent(
  entry: BoardShapeEntry,
  frames: readonly BoardFrameBox[],
  place: BoardPlace,
  size = entry.size
) {
  const current = entry.node.place;
  return placeAmong(
    frames,
    { place, size },
    { current: isBoardShapePlace(current) ? current : undefined }
  );
}

const byRoot = (entries: readonly BoardMemberEntry[]) => {
  const groups = new Map<string, BoardMemberEntry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.root);
    if (group) group.push(entry);
    else groups.set(entry.root, [entry]);
  }
  return groups;
};

function mutate(
  target: Target,
  ids: readonly string[],
  apply: (
    tx: Transaction,
    context: ReturnType<typeof boardContext>,
    root: string,
    group: BoardMemberEntry[],
    selected: Set<string>
  ) => boolean
) {
  return writeBoard(
    target,
    (editor, tx) => {
      const context = boardContext(editor, tx);
      const entries = entriesOf(context.members, ids);
      let changed = false;
      for (const [root, group] of byRoot(entries)) {
        const selected = new Set(group.map((entry) => entry.id));
        if (apply(tx, context, root, group, selected)) changed = true;
      }
      return changed;
    },
    false
  );
}

function remove(target: Target, ids: readonly string[], release = false) {
  return mutate(
    target,
    ids,
    (tx, { editor, members, types }, root, group, gone) => {
      if (release && group[0].kind !== 'frame') return false;
      const all = members.membersIn(root);
      const removed = new Map(group.map((entry) => [entry.id, entry]));
      const frames = new Set(
        group.filter((e) => e.kind === 'frame').map((e) => e.id)
      );
      for (const entry of all) {
        if (
          entry.kind !== 'shape' ||
          !entry.frame ||
          !frames.has(entry.frame)
        ) {
          continue;
        }
        if (release) setProps(tx, entry.key, { place: entry.place });
        else {
          gone.add(entry.id);
          removed.set(entry.id, entry);
        }
      }
      const targetOf = boardTargetsOn(members.member, root, (member) =>
        lentBoardSizeFor(editor, root, member, types.text())
      );
      for (const arrow of all) {
        if (arrow.kind !== 'arrow' || gone.has(arrow.id)) continue;
        const loose = ARROW_SIDES.filter((side) => {
          const end = arrow[side];
          return isBoundArrowEnd(end) && gone.has(end.shape);
        });
        if (!loose.length) continue;
        const drawn = resolveBoardArrow(arrow, targetOf);
        setProps(
          tx,
          arrow.key,
          Object.fromEntries(
            loose.map((side) => [side, { ...arrow[side], ...drawn[side] }])
          )
        );
      }
      for (const entry of [...removed.values()].sort(
        (a, b) => b.path[0] - a.path[0]
      )) {
        removeNode(tx, entry.key);
      }
      return true;
    }
  );
}

/** Resolves the drawn start and end coordinates of board arrow `id` on `editor`. */
export const boardArrowEnds = (
  editor: Editor,
  id: string
): BoardArrowEnds | null => boardContext(editor).members.arrowEnds(id);

/** Looks up a board member (shape, frame, or arrow) by `shapeId` on `target`. */
export const boardShape = (
  target: Target,
  id: string
): BoardMemberEntry | null => {
  const { editor, tx } = resolveBoardTarget(target);
  return boardContext(editor, tx).members.member(id);
};

/** Lists all members belonging to `board` (key or root name) on `target`. */
export const boardShapes = (
  target: Target,
  board: NodeKey | string
): BoardMemberEntry[] => {
  const { editor, tx } = resolveBoardTarget(target);
  const root = boardShapesRootOf(target, board);
  return root ? boardContext(editor, tx).members.membersIn(root) : [];
};

/** Builds a closed transferable `Slice` containing the board shapes with `ids` on `editor`. */
export const boardSlice = (
  editor: Editor,
  ids: readonly string[]
): Slice | null => {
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

  return copyBoardMembers(editor, members, resolvedTypes, found, root);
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
  target: Target,
  props?: BoardProps,
  opts?: InsertOptions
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
      const selection = selectionOf(tx);
      const targetRoot =
        opts?.root ??
        (!opts?.at && selection?.kind === 'text'
          ? selectionRoot(selection.range)
          : undefined);
      let insertPos = tx.state.doc.size(targetRoot);
      if (opts?.at && opts.at.length > 0) {
        const atIdx = opts.at[0];
        const pt = tx.state.doc.point([atIdx], 0, targetRoot);
        if (pt) {
          insertPos = Math.max(0, pt.pos - 1);
        }
      }
      rootsCreate(tx, rootName, []);
      replace(tx, insertPos, insertPos, targetRoot, [boardNode]);
      const boardKey = byId(tx, boardId, targetRoot);

      if (opts?.select && boardKey) {
        select(tx, {
          keys: [boardKey],
          kind: 'node',
        });
      }

      return boardKey;
    },
    null,
    'board'
  );

/** Inserts copies of board shapes from `slice` onto `options.board` on `target`, returning fresh shape IDs. */
export const boardInsertCopy = (
  target: Target,
  slice: Slice,
  options: CopyDestination
): string[] | undefined =>
  writeBoard(
    target,
    (editor, tx) => {
      const { board, place } = options;
      const { members, resolvedTypes } = boardContext(editor, tx);
      const { isShape, shapesOf } = boardSliceMembers(editor);
      const root = boardShapesRootOf(tx, board);
      const shapes = shapesOf(slice);

      if (!root || !shapes) return undefined;

      const landed = placeShapeCopies(
        shapes,
        members.membersIn(root),
        members.arrowEnds,
        resolvedTypes,
        place
      );
      const count = boardRootEntries(tx, root).length;

      const copies = landed.map((shape) => {
        const lists = new Map<string, string>();
        const copy = (node: NodeJSON): NodeJSON => {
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
        withSliceContent(slice, copies),
        isShape,
        resolvedTypes
      );
      if (sliceToInsert.value.roots) {
        for (const [childRoot, childNodes] of Object.entries(
          sliceToInsert.value.roots
        )) {
          if (!hasRoot(tx, childRoot)) {
            rootsCreate(tx, childRoot, childNodes);
          }
        }
      }
      const end = tx.state.doc.size(root);
      replace(tx, end, end, root, sliceToInsert.value.children);
      const inserted = boardRootEntries(tx, root).slice(count);
      const keys = inserted.map(([key]) => key);

      if (keys.length > 0) {
        select(tx, {
          keys,
          kind: 'node',
          mode: shapeSelectionMode(tx.state, landed),
        });
      }

      return inserted.map((entry) => shapeIdOf(entry[2]));
    },
    undefined
  );

/** Translate shapes and the origins of the frames they carry. */
export function boardMove(
  target: Target,
  ids: readonly string[],
  delta: BoardPlace
) {
  const shift = ({ x, y }: BoardPlace) => ({ x: x + delta.x, y: y + delta.y });
  return mutate(target, ids, (tx, { members }, root, group, selected) => {
    const frames = members
      .framesIn(root)
      .map((frame) =>
        selected.has(frame.id)
          ? { ...frame, origin: shift(frame.origin), place: shift(frame.place) }
          : frame
      );
    const targetOf = boardTargetsOn(members.member, root);
    for (const entry of group) {
      const { key } = entry;
      if (entry.kind === 'frame') {
        setProps(tx, key, {
          place: { ...shift(entry.place), origin: shift(entry.origin) },
        });
      } else if (entry.kind === 'shape') {
        if (!entry.frame || !selected.has(entry.frame)) {
          setProps(tx, key, {
            place: reparent(entry, frames, shift(entry.place)),
          });
        }
      } else {
        const loose = ARROW_SIDES.flatMap((side) => {
          const end = entry[side];
          return isBoundArrowEnd(end) && targetOf(end.shape)
            ? []
            : [[side, { ...end, ...shift(end) }]];
        });
        if (loose.length) setProps(tx, key, Object.fromEntries(loose));
      }
    }
    return true;
  });
}

/** Remove shapes and the contents of selected frames. */
export const boardRemove = (target: Target, ids: readonly string[]) =>
  remove(target, ids);

/** Release the contents in board coordinates and remove the frame. */
export const boardRemoveFrame = (target: Target, frameId: string) =>
  remove(target, [frameId], true);

/** Resize and optionally reposition one member. */
export function boardResize(target: Target, id: string, rect: ResizeBox) {
  return writeBoard(
    target,
    (editor, tx) => {
      const { members, types } = boardContext(editor, tx);
      const entry = members.member(id);
      if (!entry || entry.kind === 'arrow') return false;
      const { node, root, key } = entry;
      const place = { x: rect.x ?? entry.place.x, y: rect.y ?? entry.place.y };
      const size =
        entry.kind === 'shape' && node.type === types.image()
          ? flooredSizeKeepingRatio(entry.size, 'width', rect.width)
          : { height: rect.height, width: rect.width };
      if (entry.kind === 'shape') {
        setProps(tx, key, {
          ...(isAutoSizeBoardText(node, types.text())
            ? { autoSize: false }
            : {}),
          place: reparent(entry, members.framesIn(root), place, size),
          size,
        });
      } else {
        setProps(tx, key, { place: { ...place, origin: entry.origin }, size });
        for (const member of members.membersIn(root)) {
          if (
            member.kind === 'shape' &&
            member.frame === id &&
            !boxesOverlap({ place, size }, member)
          ) {
            setProps(tx, member.key, { place: member.place });
          }
        }
      }
      return true;
    },
    false
  );
}

/** Change stacking order within each paint layer. */
export function boardRestack(
  target: Target,
  ids: readonly string[],
  direction: BoardRestackDirection
) {
  return mutate(
    target,
    ids,
    (tx, { members, resolvedTypes }, root, _, selected) => {
      const order = members
        .membersIn(root)
        .map((entry) => ({
          ...paintKeyOf(entry, resolvedTypes.frame),
          key: entry.key,
        }))
        .sort(paintOrder);
      let changed = false;
      for (const layer of [0, 1]) {
        const group = order.filter((item) => item.layer === layer);
        for (const [{ key }, zIndex] of restackKeys(
          group,
          selected,
          direction
        )) {
          setProps(tx, key, { zIndex });
          changed = true;
        }
      }
      return changed;
    }
  );
}

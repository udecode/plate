import {
  ContentSlice,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  isElementNode,
  type NodeKey,
  type Path,
  type PluginHandle,
  SelectionApi,
  type Transaction,
} from '../../core';
import { collectNodeText } from '../../core/node-query';
import { registerStorageContractBuilder } from '../../core/schema';
import { setRootStorageContract } from '../../core/set-root-storage';
import type { SpatialRect } from '../../spatial';
import { BaseBoardArrowPlugin } from './BaseBoardArrowPlugin';
import { BaseBoardFramePlugin } from './BaseBoardFramePlugin';
import { BaseBoardGeoPlugin } from './BaseBoardGeoPlugin';
import { BaseBoardImagePlugin } from './BaseBoardImagePlugin';
import { BaseBoardNotePlugin } from './BaseBoardNotePlugin';
import { BaseBoardStrokePlugin } from './BaseBoardStrokePlugin';
import { BaseBoardTextPlugin } from './BaseBoardTextPlugin';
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
  withCarriedRootSlots,
  withFreshRootShapeIds,
  withSourcePaintOrder,
} from './boardCopy.internal';
import {
  boxesOverlap,
  type BoardShapePlace,
  isBoardFramePlace,
  isBoardShapePlace,
  placeAmong,
} from './boardFrame.internal';
import {
  type BoardPictureMeasuredSize,
  isAutoSizeBoardText,
  lentBoardSizeFor,
  pictureBoardHeightsOf,
  resolvePictureBoardSize,
} from './boardHeights.internal';
import { createBoardHtmlCodec } from './boardHtml.internal';
import { findBoardRootParentCycle } from './boardLwwSync';
import {
  type BoardFrameEntry,
  type BoardMemberEntry,
  boardMembersOf,
  type BoardShapeEntry,
} from './boardMember.internal';
import {
  flooredSizeKeepingRatio,
  keepsBoardRatio,
} from './boardRatio.internal';
import {
  BOARD_SHAPES_SLOT,
  type BoardPlace,
  type BoardRestackDirection,
  boardShapesOf,
  boardShapesRootOf,
  isBoardSize,
  isStackingKey,
  restackKeys,
  shapeSelectionMode,
} from './boardShape.internal';
import {
  boardStrokePath,
  type BoardStrokePath,
  boardStrokePointsOf,
  boardStrokeWidthOf,
} from './boardStroke.internal';
import { boardTypesOf } from './boardTypes.internal';
import {
  boardNanoid as nanoid,
  type BoardStateLike,
  findUniqueShapeHolder,
  getBoardMemberTypes,
  getBoardPresentationToken,
  readTxRootChildren,
  withSliceContent,
} from './vnextBoardCore.internal';

export type { BoardFramePlace, BoardShapePlace } from './boardFrame.internal';
export type {
  BoardArrowEntry,
  BoardFrameEntry,
  BoardMemberEntry,
  BoardShapeEntry,
} from './boardMember.internal';
export type {
  BoardPlace,
  BoardRestackDirection,
  BoardSize,
} from './boardShape.internal';
export { defineBoardShape } from './boardShape.internal';
export type { BoardStrokePath } from './boardStroke.internal';

/** Spatial card record with bounds and label on a board. */
export interface BoardCard extends SpatialRect {
  readonly label: string;
}

/** Element node representing a board container block. */
export interface BoardElement extends ElementNode {
  readonly height?: number;
  readonly id?: string;
  readonly shapeId?: string;
  readonly type: string;
}

/** Configuration options for the board plugin. */
export interface BoardPluginOptions {
  readonly component?: unknown;
  readonly targetPlugins?: readonly unknown[];
  readonly [key: string]: unknown;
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

const defaultBoardOptions: BoardPluginOptions = {};

const isClosedSlice = (slice: ContentSlice) =>
  slice.openStart === 0 && slice.openEnd === 0;

const DEFAULT_BOARD_MEMBER_TYPES: ReadonlySet<string> = new Set([
  'boardArrow',
  'boardFrame',
  'boardGeo',
  'boardImage',
  'boardNote',
  'boardStroke',
  'boardText',
]);

type TransferVetoLikeInput = Readonly<{
  intent?: string;
  payload?: Readonly<{ kind?: string; nodes?: readonly Descendant[] }>;
}>;

const TRANSFER_VETO_POINT = Object.freeze({ id: 'transfer.veto' });
const NODE_WRITE_VETO_POINT = Object.freeze({ id: 'node.write.veto' });
const SLICE_TRANSFORM_POINT = Object.freeze({ id: 'slice.transform' });

function remapShapeIdsInRoot(items: Descendant[]): Descendant[] {
  const shapeIdMap = new Map<string, string>();
  let seq = 0;
  for (const item of items) {
    if (!isElementNode(item)) continue;
    const rawSid = (item as Readonly<Record<string, unknown>>).shapeId;
    if (typeof rawSid === 'string' && rawSid.length > 0) {
      seq += 1;
      const fresh = `${rawSid}_${Date.now().toString(36)}_${seq}_${Math.random().toString(36).slice(2, 6)}`;
      shapeIdMap.set(rawSid, fresh);
    }
  }
  if (shapeIdMap.size === 0) return items;
  return items.map((item) => {
    if (!isElementNode(item)) return item;
    let next: ElementNode = item;
    const id = typeof item.shapeId === 'string' && shapeIdMap.get(item.shapeId);
    if (id) next = { ...item, shapeId: id };
    for (const key of ['place', 'start', 'end'] as const) {
      const target = item[key];
      if (!target || typeof target !== 'object' || Array.isArray(target)) {
        continue;
      }
      const field = key === 'place' ? 'frame' : 'shape';
      const ref = (target as Readonly<Record<string, unknown>>)[field];
      const mapped = typeof ref === 'string' && shapeIdMap.get(ref);
      if (mapped) next = { ...next, [key]: { ...target, [field]: mapped } };
    }
    return next;
  });
}

const boardSliceTransform = Object.freeze({
  beforeDuplicate: ({
    editor,
    nodes,
    parentPath,
    root,
    tx,
  }: {
    readonly editor: Editor;
    readonly nodes: readonly Descendant[];
    readonly parentPath: Path;
    readonly root: string | undefined;
    readonly tx: Transaction;
  }) => {
    if (
      !root ||
      parentPath.length ||
      !nodes.every((n) => typeof (n as ElementNode).shapeId === 'string')
    ) {
      return undefined;
    }
    const board = editor.kit.pluginsByKey.get('board');
    if (!board) return undefined;
    const slice = editor
      .plugin(board.handle)
      .read.slice(nodes.map((n) => String((n as ElementNode).shapeId)));
    if (!slice) return undefined;
    const at = readTxRootChildren(tx, root).length;
    return tx.plugin(board.handle).insertCopy(slice, { board: root })?.length
      ? [at]
      : false;
  },
  diffNodeId: (node: ElementNode) =>
    typeof node.shapeId === 'string' && node.shapeId
      ? `shapeId:${node.shapeId}`
      : null,
  onCopyRoot: remapShapeIdsInRoot,
  onMaxLengthTrim: (
    pairs: ReadonlyArray<readonly [Descendant, readonly Descendant[]]>,
    nodes: readonly Descendant[]
  ): readonly Descendant[] => {
    const incomplete = new Set<string>();
    for (const [orig, kept] of pairs) {
      if (
        isElementNode(orig) &&
        typeof orig.shapeId === 'string' &&
        (!kept.length ||
          collectNodeText(kept[0]).length < collectNodeText(orig).length)
      ) {
        incomplete.add(orig.shapeId);
      }
    }
    if (!incomplete.size) return nodes;
    return nodes.map((node) => {
      if (!isElementNode(node) || typeof node.shapeId !== 'string') return node;
      const copy: Record<string, unknown> = { ...node };
      for (const k of ['start', 'end'] as const) {
        const e = node[k];
        if (
          e &&
          typeof e === 'object' &&
          typeof (e as Record<string, unknown>).shape === 'string' &&
          incomplete.has((e as Record<string, unknown>).shape as string) &&
          'x' in e &&
          'y' in e
        ) {
          copy[k] = {
            x: (e as Record<string, unknown>).x,
            y: (e as Record<string, unknown>).y,
          };
        }
      }
      return copy as ElementNode;
    });
  },
  rootKeyPrefix: (
    key: string,
    rootNodes: readonly Descendant[],
    allocateId: () => string
  ) =>
    rootNodes.some((n) => isElementNode(n) && typeof n.shapeId === 'string')
      ? `${key}:${allocateId()}`
      : undefined,
});

type NodeWriteVetoLikeInput = Readonly<{
  kind?: string;
  node?: Descendant;
  type?: string;
}>;

const isStaticBoardMember = (node: Descendant | undefined): boolean =>
  !!node &&
  isElementNode(node) &&
  (DEFAULT_BOARD_MEMBER_TYPES.has(node.type) ||
    (typeof node.shapeId === 'string' && node.shapeId.length > 0));

const staticVetoBoardWrite = (write: NodeWriteVetoLikeInput): boolean =>
  !!write.node &&
  isElementNode(write.node) &&
  (write.node.type === 'board' ||
    (write.kind === 'retype' &&
      isStaticBoardMember(write.node) &&
      typeof write.type === 'string' &&
      !DEFAULT_BOARD_MEMBER_TYPES.has(write.type)));

const staticMoveTouchesShape = ({
  intent,
  payload,
}: TransferVetoLikeInput): boolean =>
  intent === 'move' &&
  payload?.kind === 'nodes' &&
  Array.isArray(payload.nodes) &&
  payload.nodes.some(isStaticBoardMember);

const makeBoardReader = (
  editor: Editor,
  viewEditor: Editor = editor
): BoardPluginApi => {
  const types = boardTypesOf(editor);
  const memberTypes = () => ({ arrow: types.arrow(), frame: types.frame() });
  const makeState = (): BoardStateLike => ({
    key: (node) => viewEditor.key(node),
    nodes: viewEditor.read.nodes,
    root: (name) => viewEditor.read.root(name),
    schema: viewEditor.read.schema,
    value: () => viewEditor.read.value(),
  });
  const sized = (
    entry: BoardMemberEntry,
    heights: ReadonlyMap<string, BoardPictureMeasuredSize> | undefined
  ): BoardMemberEntry => {
    if (!heights || entry.kind === 'arrow') return entry;

    const size = resolvePictureBoardSize(entry, heights, types.text());

    return size === entry.size ? entry : { ...entry, size };
  };

  return {
    arrowEnds: (id: string): BoardArrowEnds | null => {
      const members = boardMembersOf(makeState(), memberTypes());
      const heights = pictureBoardHeightsOf(viewEditor);

      return members.arrowEnds(
        id,
        heights
          ? (member) => resolvePictureBoardSize(member, heights, types.text())
          : undefined
      );
    },
    listCards: (boardId: string): BoardCard[] => {
      const recs = viewEditor.read.records();
      const key = `board:${boardId}`;
      const col = Object.hasOwn(recs, key) ? recs[key] : {};

      return Object.values(col) as unknown as BoardCard[];
    },
    shape: (id: string): BoardMemberEntry | null => {
      const members = boardMembersOf(makeState(), memberTypes());
      const entry = members.member(id);

      return entry ? sized(entry, pictureBoardHeightsOf(viewEditor)) : null;
    },
    shapes: (board: NodeKey | string): BoardMemberEntry[] => {
      const state = makeState();
      const members = boardMembersOf(state, memberTypes());
      const entries = boardShapesOf(state, members, board);
      const heights = pictureBoardHeightsOf(viewEditor);

      return heights ? entries.map((entry) => sized(entry, heights)) : entries;
    },
    slice: (ids: readonly string[]): ContentSlice | null => {
      const state = makeState();
      const resolvedTypes = memberTypes();
      const members = boardMembersOf(state, resolvedTypes);
      const found = ids.flatMap((id) => {
        const entry = members.member(id);

        return entry ? [entry] : [];
      });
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
          const children = viewEditor.read.root(childRoot);
          roots[childRoot] = children;
          children.forEach(collect);
        }
        node.children.forEach(collect);
      };
      const content = sources.map(({ node }) => node);
      content.forEach(collect);
      const base = ContentSlice.closed(
        content,
        Object.keys(roots).length ? { roots } : undefined
      );

      return withSourcePaintOrder(
        base,
        sources.map(({ node }) => node),
        sources,
        members.arrowEnds,
        resolvedTypes
      );
    },
    strokePath: (id: string): BoardStrokePath | null => {
      const members = boardMembersOf(makeState(), memberTypes());
      const entry = members.member(id);

      if (entry?.kind !== 'shape') return null;

      const points = boardStrokePointsOf(entry, types.stroke());

      return points
        ? boardStrokePath(points, entry.size, boardStrokeWidthOf(entry))
        : null;
    },
  };
};

const makeBoardTxOps = (editor: Editor, tx: Transaction, type = 'board') => {
  const types = boardTypesOf(editor);
  const resolvedTypes = { arrow: types.arrow(), frame: types.frame() };
  const memberTypeSet = new Set(getBoardMemberTypes(editor));
  const isShape = (node: Descendant | undefined): node is ElementNode =>
    !!node && isElementNode(node) && memberTypeSet.has(node.type);
  const shapesOf = (slice: ContentSlice): ElementNode[] | null =>
    isClosedSlice(slice) &&
    slice.content.length > 0 &&
    slice.content.every(isShape)
      ? [...slice.content]
      : null;

  const txState: BoardStateLike = {
    getValue: () => tx.getValue(),
    key: (node) => {
      const raw = tx.key(node);

      return raw !== null && raw !== undefined && raw !== ''
        ? String(raw)
        : null;
    },
    get nodes() {
      return tx.nodes;
    },
    root: (name) => readTxRootChildren(tx, name),
    get schema() {
      return tx.schema;
    },
  };
  const members = boardMembersOf(txState, resolvedTypes);
  const keepsRatio = keepsBoardRatio(editor);
  const entriesOf = (ids: readonly string[]) =>
    ids.flatMap((id) => members.member(id) ?? []);
  const membersOf = (frame: BoardFrameEntry) =>
    members
      .membersIn(frame.root)
      .filter(
        (member): member is BoardShapeEntry =>
          member.kind === 'shape' && member.frame === frame.id
      );

  const removeEntries = (removed: readonly BoardMemberEntry[]) => {
    const gone = new Set(removed.map(({ id }) => id));
    const presentation = getBoardPresentationToken(editor);

    for (const root of new Set(removed.map((entry) => entry.root))) {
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
        tx.setNodeProps(
          arrow.path,
          Object.fromEntries(
            loose.map((side) => [side, { ...arrow[side], ...drawn[side] }])
          ),
          arrow.root
        );
      }
    }

    // Remove in descending index order per root so indices stay valid.
    const byRoot = new Map<string, BoardMemberEntry[]>();

    for (const entry of removed) {
      const list = byRoot.get(entry.root) ?? [];

      list.push(entry);
      byRoot.set(entry.root, list);
    }
    for (const [root, list] of byRoot) {
      const sorted = [...list].sort((a, b) => b.path[0] - a.path[0]);

      for (const entry of sorted) {
        tx.removeNodes([], entry.path[0], 1, root);
      }
    }
  };

  return {
    insert: (
      props?: Readonly<{
        height?: number;
        id?: string;
        [key: string]: unknown;
      }>,
      opts?: Readonly<{ at?: Path; root?: string; select?: boolean }>
    ): NodeKey | null => {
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
      const path = tx.blocks.insert(boardNode, {
        at: opts?.at,
        root: targetRoot,
        replaceEmpty: false,
      });
      if (!path) return null;
      tx.createRoot(rootName, []);
      const inserted = tx.nodes.get(path, targetRoot)?.[0];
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
    insertCopy: (
      slice: ContentSlice,
      {
        board,
        place,
      }: Readonly<{ board: NodeKey | string; place?: BoardPlace }>
    ): string[] | undefined => {
      const root = boardShapesRootOf(txState, board);
      const normalized = ContentSlice.fromJSON(slice);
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
      const count = readTxRootChildren(tx, root).length;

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
        !tx.slice.replace(sliceToInsert, {
          at: { kind: 'node', paths: [], root },
          root,
        })
      ) {
        return undefined;
      }
      const inserted = readTxRootChildren(tx, root)
        .slice(count)
        .filter(isElementNode);
      const paths = inserted.map((_, offset) => [count + offset] as Path);

      tx.selection.setNodes(paths, {
        mode: shapeSelectionMode(tx.schema, landed),
        root,
      });

      return inserted.map((node) => shapeIdOf(node));
    },
    move: (ids: readonly string[], delta: BoardPlace): boolean => {
      const shift = ({ x, y }: BoardPlace) => ({
        x: x + delta.x,
        y: y + delta.y,
      });
      const entries = entriesOf(ids);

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
          tx.setNodeProps(
            entry.path,
            {
              place: {
                ...shift(entry.place),
                origin: shift(entry.origin),
              },
            },
            entry.root
          );
        } else if (entry.kind === 'shape') {
          if (entry.frame !== undefined && moved.has(entry.frame)) continue;
          const current = entry.node.place as BoardShapePlace | undefined;

          tx.setNodeProps(
            entry.path,
            {
              place: placeAmong(
                framesAfter.get(entry.root) ?? [],
                { place: shift(entry.place), size: entry.size },
                { current: isBoardShapePlace(current) ? current : undefined }
              ),
            },
            entry.root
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
            tx.setNodeProps(entry.path, ends, entry.root);
          }
        }
      }

      return true;
    },
    moveCard: (boardId: string, cardId: string, x: number, y: number) => {
      const existing = editor.read.record(`board:${boardId}`, cardId) as
        | BoardCard
        | undefined;

      if (!existing) return;
      tx.setRecord(`board:${boardId}`, cardId, { ...existing, x, y });
    },
    remove: (ids: readonly string[]): boolean => {
      const removed = entriesOf(ids);

      if (removed.length === 0) return false;
      const held = removed.flatMap((entry) =>
        entry.kind === 'frame' ? membersOf(entry) : []
      );

      removeEntries([
        ...new Map(
          [...removed, ...held].map((entry) => [entry.id, entry])
        ).values(),
      ]);

      return true;
    },
    removeFrame: (id: string): boolean => {
      const [frame] = entriesOf([id]);

      if (frame?.kind !== 'frame') return false;
      for (const member of membersOf(frame)) {
        tx.setNodeProps(member.path, { place: member.place }, member.root);
      }
      removeEntries([frame]);

      return true;
    },
    resize: (
      id: string,
      rect: Readonly<{ height: number; width: number; x?: number; y?: number }>
    ): boolean => {
      const [entry] = entriesOf([id]);

      if (!entry || entry.kind === 'arrow') return false;
      const box = {
        place: { x: rect.x ?? entry.place.x, y: rect.y ?? entry.place.y },
        size: { height: rect.height, width: rect.width },
      };

      if (entry.kind === 'shape') {
        const shape = keepsRatio(entry.node)
          ? {
              ...box,
              size: flooredSizeKeepingRatio(entry.size, 'width', rect.width),
            }
          : box;
        const current = entry.node.place as BoardShapePlace | undefined;

        tx.setNodeProps(
          entry.path,
          {
            ...(isAutoSizeBoardText(entry.node, types.text())
              ? { autoSize: false }
              : {}),
            place: placeAmong(members.framesIn(entry.root), shape, {
              current: isBoardShapePlace(current) ? current : undefined,
            }),
            size: shape.size,
          },
          entry.root
        );

        return true;
      }

      tx.setNodeProps(
        entry.path,
        {
          place: { ...box.place, origin: entry.origin },
          size: box.size,
        },
        entry.root
      );
      for (const member of membersOf(entry)) {
        if (!boxesOverlap(box, member)) {
          tx.setNodeProps(member.path, { place: member.place }, member.root);
        }
      }

      return true;
    },
    restack: (
      ids: readonly string[],
      direction: BoardRestackDirection
    ): boolean => {
      const byRoot = new Map<string, Set<string>>();

      for (const entry of entriesOf(ids)) {
        let group = byRoot.get(entry.root);

        if (!group) {
          group = new Set();
          byRoot.set(entry.root, group);
        }
        group.add(entry.id);
      }
      let changed = false;

      for (const [root, targetIds] of byRoot) {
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
            tx.setNodeProps(path, { zIndex }, root);
            changed = true;
          }
        }
      }

      return changed;
    },
    shape: (id: string): BoardMemberEntry | null => members.member(id),
    shapes: (board: NodeKey | string): BoardMemberEntry[] =>
      boardShapesOf(txState, members, board),
    upsertCard: (boardId: string, card: BoardCard) => {
      tx.setRecord(`board:${boardId}`, card.id, card);
    },
  };
};

const boardShapePlugins = [
  BaseBoardNotePlugin,
  BaseBoardTextPlugin,
  BaseBoardGeoPlugin,
  BaseBoardImagePlugin,
  BaseBoardArrowPlugin,
  BaseBoardFramePlugin,
  BaseBoardStrokePlugin,
];

/**
 * A board: a void block that owns one content root (`shapes`), whose top-level
 * blocks are its shapes. Each shape holds a document-wide unique `shapeId` and
 * paints by its `zIndex`, a fractional key.
 */
export const BaseBoardPlugin: PluginHandle<
  'board',
  BoardPluginOptions,
  BoardElement,
  BoardPluginCommands,
  BoardPluginApi
> = definePlugin<
  'board',
  BoardPluginOptions,
  BoardElement,
  BoardPluginCommands,
  BoardPluginApi
>({
  api: ({ editor }) => makeBoardReader(editor),
  contributions: [
    Object.freeze({
      point: TRANSFER_VETO_POINT,
      value: staticMoveTouchesShape,
    }),
    Object.freeze({
      point: NODE_WRITE_VETO_POINT,
      value: staticVetoBoardWrite,
    }),
    Object.freeze({
      point: SLICE_TRANSFORM_POINT,
      value: boardSliceTransform,
    }),
  ],
  commands: ({ editor }) => {
    const ed = editor;

    return {
      insert: (props, opts) => {
        let result: NodeKey | null = null;
        ed.tx((tx) => {
          result = makeBoardTxOps(ed, tx).insert(props, opts);
        });

        return result;
      },
      insertCopy: (slice, options) => {
        let result: string[] | undefined;
        ed.tx((tx) => {
          result = makeBoardTxOps(ed, tx).insertCopy(slice, options);
        });

        return result;
      },
      move: (ids, delta) => {
        let changed = false;
        ed.tx((tx) => {
          changed = makeBoardTxOps(ed, tx).move(ids, delta);
        });

        return changed;
      },
      moveCard: (boardId, cardId, x, y) => {
        ed.tx((tx) => {
          makeBoardTxOps(ed, tx).moveCard(boardId, cardId, x, y);
        });
      },
      remove: (ids) => {
        let changed = false;
        ed.tx((tx) => {
          changed = makeBoardTxOps(ed, tx).remove(ids);
        });

        return changed;
      },
      removeFrame: (frameId) => {
        let changed = false;
        ed.tx((tx) => {
          changed = makeBoardTxOps(ed, tx).removeFrame(frameId);
        });

        return changed;
      },
      resize: (id, rect) => {
        let changed = false;
        ed.tx((tx) => {
          changed = makeBoardTxOps(ed, tx).resize(id, rect);
        });

        return changed;
      },
      restack: (ids, direction) => {
        let changed = false;
        ed.tx((tx) => {
          changed = makeBoardTxOps(ed, tx).restack(ids, direction);
        });

        return changed;
      },
      shape: (id) => makeBoardReader(ed).shape(id),
      shapes: (board) => makeBoardReader(ed).shapes(board),
      upsertCard: (boardId, card) => {
        ed.tx((tx) => {
          makeBoardTxOps(ed, tx).upsertCard(boardId, card);
        });
      },
    };
  },
  dom: {
    element: () => ({
      foreignSurface: 'foreign-widget',
      tag: 'div',
      void: true,
      widget: true,
    }),
  },
  key: 'board',
  node: {
    contentRoots: {
      [BOARD_SHAPES_SLOT]: {
        ownership: 'exclusive',
        structure: { kind: 'set' },
      },
    },
    properties: {
      height: {
        default: 480,
        kind: 'number',
        validate: (value: unknown) =>
          typeof value === 'number' && Number.isFinite(value) && value > 0,
      },
    },
    type: 'board',
    void: true,
  },
  schema: ({
    options,
    plugins,
  }: {
    options: { targetPlugins?: ReadonlyArray<string | { key: string }> };
    plugins: { targetType: (key: string) => string | undefined };
  }) => {
    registerStorageContractBuilder(setRootStorageContract);
    const members = (options.targetPlugins ?? boardShapePlugins).flatMap(
      (target) =>
        plugins.targetType(typeof target === 'string' ? target : target.key) ??
        []
    );
    const arrow = plugins.targetType('boardArrow');
    const frame = plugins.targetType('boardFrame');
    const boxes = members.filter((type) => type !== arrow);
    const property = (types: readonly string[], value: unknown) => ({
      placement: 'element',
      target: { kind: 'types', types },
      typeChange: 'preserve-if-allowed',
      value,
    });
    return {
      element: {
        contentRoots: {
          [BOARD_SHAPES_SLOT]: {
            content: { allowed: { kind: 'types', types: members }, min: 0 },
            ownership: 'exclusive',
            structure: { kind: 'set' },
          },
        },
      },
      properties: {
        place: property(
          boxes.filter((type) => type !== frame),
          {
            kind: 'json',
            required: true,
            validate: isBoardShapePlace,
            validationVersion: 2,
          }
        ),
        ...(frame && members.includes(frame)
          ? {
              framePlace: {
                ...property([frame], {
                  kind: 'json',
                  required: true,
                  validate: isBoardFramePlace,
                  validationVersion: 1,
                }),
                key: 'place',
              },
            }
          : {}),
        shapeId: {
          ...property(members, { kind: 'string', generate: nanoid }),
          landing: 'preserve',
          role: 'metadata',
          unique: true,
        },
        size: property(boxes, {
          kind: 'json',
          required: true,
          validate: isBoardSize,
          validationVersion: 1,
        }),
        zIndex: property(members, {
          kind: 'string',
          required: true,
          validate: isStackingKey,
          validationVersion: 1,
        }),
      },
    };
  },
  options: defaultBoardOptions,
  read: ({ editor }) => makeBoardReader(editor),
  readMiddleware: ({ around }: any) => [
    around('slice.export', ({ editor, next }: any) => {
      const ed = editor as Editor;
      const base = next() as ContentSlice | undefined;

      if (!base || typeof base !== 'object') return base;
      const types = boardTypesOf(ed);
      const resolvedTypes = { arrow: types.arrow(), frame: types.frame() };
      const memberTypeSet = new Set(getBoardMemberTypes(ed));
      const isShape = (node: Descendant | undefined): node is ElementNode =>
        !!node && isElementNode(node) && memberTypeSet.has(node.type);

      const state: BoardStateLike = {
        key: (node) => ed.key(node),
        nodes: ed.read.nodes,
        root: (name) => ed.read.root(name),
        schema: ed.read.schema,
        value: () => ed.read.value(),
      };
      const members = boardMembersOf(state, resolvedTypes);
      const sel = ed.read.selection();
      let exported = ContentSlice.fromJSON(base);

      if (sel?.kind === 'node' && sel.root) {
        const rootNodes = ed.read.root(sel.root);
        const pickedNodes = sel.paths
          .map((p) => (p.length === 1 ? rootNodes[p[0]] : undefined))
          .filter((n): n is ElementNode => isShape(n));
        const picked = pickedNodes.flatMap((node) => {
          const entry = members.member(shapeIdOf(node));

          return entry && entry.root === sel.root ? [entry] : [];
        });

        if (picked.length > 0 && picked.length === sel.paths.length) {
          const frames = new Set(
            picked.flatMap((m) => (m.kind === 'frame' ? [m.id] : []))
          );
          const pickedIds = new Set(picked.map(({ id }) => id));
          const held =
            frames.size > 0
              ? members
                  .membersIn(sel.root)
                  .filter(
                    (m) =>
                      m.kind === 'shape' &&
                      m.frame !== undefined &&
                      frames.has(m.frame) &&
                      !pickedIds.has(m.id)
                  )
              : [];
          const sources =
            held.length > 0
              ? [...picked, ...held].toSorted((a, b) => a.path[0] - b.path[0])
              : picked;
          const nodes = sources.map(({ node }) => node);

          exported = withSourcePaintOrder(
            withSliceContent(exported, nodes),
            nodes,
            sources,
            members.arrowEnds,
            resolvedTypes
          );
        }
      }

      return withCarriedRootSlots(
        exported,
        isShape,
        members.membersIn,
        members.arrowEnds,
        resolvedTypes
      );
    }),
  ],
  formats: {
    html: createBoardHtmlCodec(),
    markdown: {
      encode: (context: unknown) => {
        const { contentRoot, encodeFlow, report } = context as {
          contentRoot: (slot: string) => readonly Descendant[];
          encodeFlow: (children: readonly Descendant[]) => unknown[];
          report: (diagnostic: {
            action: 'dropped';
            kind: 'property';
            message: string;
            nodeType: string;
          }) => void;
        };
        return contentRoot(BOARD_SHAPES_SLOT).flatMap((shape) => {
          if (!isElementNode(shape)) return [];
          const dropped = Object.keys(shape)
            .filter(
              (key) => key !== 'children' && key !== 'id' && key !== 'type'
            )
            .sort();
          if (dropped.length) {
            report({
              action: 'dropped',
              kind: 'property',
              message: `Board Markdown omitted ${dropped.map((key) => `"${key}"`).join(', ')} of a "${shape.type}" shape.`,
              nodeType: shape.type,
            });
          }
          return encodeFlow(shape.children);
        });
      },
    },
  },
  invariants: [
    {
      check: (ctx: {
        readonly editor: Editor;
        readonly after?: {
          readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
        };
        readonly before?: {
          readonly children?: readonly Descendant[];
          readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
        };
        readonly steps?: ReadonlyArray<{
          readonly insert?: readonly Descendant[];
          readonly kind?: string;
          readonly next?: Readonly<Record<string, unknown>>;
          readonly path?: Path;
          readonly prev?: Readonly<Record<string, unknown>>;
          readonly removed?: readonly Descendant[];
          readonly root?: string;
        }>;
      }) => {
        if (!Array.isArray(ctx.steps)) return true;
        const frameType = boardTypesOf(ctx.editor).frame();
        const touchedRoots = new Set(
          ctx.steps.flatMap((step) => (step.root ? [step.root] : []))
        );
        for (const root of touchedRoots) {
          const afterRoot =
            ctx.after?.roots && Object.hasOwn(ctx.after.roots, root)
              ? ctx.after.roots[root]
              : undefined;
          if (afterRoot && findBoardRootParentCycle(afterRoot)) {
            return { allow: false, reason: 'board-parent-cycle' };
          }
        }
        if (frameType && ctx.editor.kit.pluginsByKey.has('lock')) {
          const touched = new Set(
            ctx.steps.flatMap((step) => (step.root ? [step.root] : []))
          );
          for (const root of touched) {
            const before =
              ctx.before?.roots && Object.hasOwn(ctx.before.roots, root)
                ? ctx.before.roots[root]
                : [];
            const after =
              ctx.after?.roots && Object.hasOwn(ctx.after.roots, root)
                ? ctx.after.roots[root]
                : [];
            const held = new Set(
              after.flatMap((node) =>
                isElementNode(node) &&
                node.locked === true &&
                isBoardShapePlace(node.place) &&
                'frame' in node.place
                  ? [node.place.frame]
                  : []
              )
            );
            if (!held.size) continue;
            for (const node of before) {
              if (
                !isElementNode(node) ||
                node.type !== frameType ||
                !held.has(shapeIdOf(node)) ||
                !isBoardFramePlace(node.place)
              ) {
                continue;
              }
              const next = after.find(
                (child) =>
                  child.type === frameType && child.shapeId === node.shapeId
              );
              if (
                !next ||
                !isBoardFramePlace(next.place) ||
                next.place.origin.x !== node.place.origin.x ||
                next.place.origin.y !== node.place.origin.y
              ) {
                return { allow: false, reason: 'block-locked' };
              }
            }
          }
        }
        const removedBoardRoots = new Set<string>();
        const insertedNestedBoardRoots = new Set<string>();
        const collectNestedBoardRoots = (
          nodes: readonly Descendant[],
          nested: boolean
        ) => {
          for (const node of nodes) {
            if (!isElementNode(node)) continue;
            if (nested && node.type === 'board') {
              const root = node.childRoots?.[BOARD_SHAPES_SLOT];
              if (typeof root === 'string') insertedNestedBoardRoots.add(root);
            }
            if (node.children.length > 0) {
              collectNestedBoardRoots(node.children, true);
            }
          }
        };
        for (const step of ctx.steps) {
          if (step.kind === 'spliceChildren') {
            for (const node of step.removed ?? []) {
              if (isElementNode(node) && node.type === 'board') {
                const root = node.childRoots?.[BOARD_SHAPES_SLOT];
                if (typeof root === 'string') removedBoardRoots.add(root);
              }
            }
            if (step.insert?.length) {
              collectNestedBoardRoots(step.insert, false);
            }
            continue;
          }
          if (step.kind !== 'setProps') continue;
          const nextType = step.next?.type;
          if (typeof nextType !== 'string') continue;
          if (step.root && step.root !== 'main' && step.path?.length === 1) {
            const members = getBoardMemberTypes(ctx.editor);
            if (
              typeof step.prev?.type === 'string' &&
              members.includes(step.prev.type) &&
              !members.includes(nextType)
            ) {
              return { allow: false, reason: 'invalid-board-member' };
            }
          }
          if (nextType === 'board') continue;
          if (step.prev?.type === 'board') {
            return { allow: false, reason: 'board-type-immutable' };
          }
          if (!ctx.before || !Array.isArray(step.path)) continue;
          const rootChildren =
            step.root && step.root !== 'main'
              ? ctx.before.roots && Object.hasOwn(ctx.before.roots, step.root)
                ? ctx.before.roots[step.root]
                : undefined
              : ctx.before.children;
          let cur: Descendant | undefined;
          let list = rootChildren;
          for (const idx of step.path) {
            cur = list?.[idx];
            if (!cur) break;
            list = isElementNode(cur) ? cur.children : undefined;
          }
          if (isElementNode(cur) && cur.type === 'board') {
            return { allow: false, reason: 'board-type-immutable' };
          }
        }
        for (const root of removedBoardRoots) {
          if (insertedNestedBoardRoots.has(root)) {
            return { allow: false, reason: 'node-write-veto' };
          }
        }
        return true;
      },
    },
  ],
  renderStatic: (node) => {
    const { id } = node as Record<string, unknown>;

    return `<div data-board-id="${escapeHtmlAttr(typeof id === 'string' ? id : '')}"></div>`;
  },
  targetPlugins: boardShapePlugins,
  update: ({ editor, schema, tx }) => {
    const type =
      typeof (schema as { readonly type?: unknown } | undefined)?.type ===
      'string'
        ? (schema as { readonly type: string }).type
        : 'board';

    return makeBoardTxOps(editor as Editor, tx as Transaction, type);
  },
}).extend(({ editor }) => {
  const ed = editor;
  const types = boardTypesOf(ed);
  const memberTypes = () => ({ arrow: types.arrow(), frame: types.frame() });
  const isShape = (node: Descendant | undefined): node is ElementNode =>
    !!node &&
    isElementNode(node) &&
    getBoardMemberTypes(ed).includes(node.type);
  const moveTouchesShape = ({
    intent,
    payload,
  }: TransferVetoLikeInput): boolean =>
    intent === 'move' &&
    payload?.kind === 'nodes' &&
    Array.isArray(payload.nodes) &&
    payload.nodes.some(isShape);

  const vetoBoardWrite = (write: NodeWriteVetoLikeInput): boolean =>
    !!write.node &&
    isElementNode(write.node) &&
    (write.node.type === 'board' ||
      (write.kind === 'retype' &&
        isShape(write.node) &&
        typeof write.type === 'string' &&
        !getBoardMemberTypes(ed).includes(write.type)));

  return {
    contributions: [
      Object.freeze({
        point: TRANSFER_VETO_POINT,
        value: moveTouchesShape,
      }),
      Object.freeze({
        point: NODE_WRITE_VETO_POINT,
        value: vetoBoardWrite,
      }),
    ],
    commands: ({ around }: any) => [
      around('insertData', ({ input, next }: any) => {
        const html = input?.getData?.('text/html');
        if (!html || !html.includes('data-editor-html-board')) return next();
        const transfer = ed.api.dom.clipboard.readSlice(input);
        if (transfer.kind !== 'html') return next();
        const parsed = ed.api.html?.parseSlice(html);
        if (!parsed?.ok) return false;
        return ed.update.slice.replace(parsed.slice) !== null;
      }),
      around('replaceSlice', ({ input, next }: any) => {
        const rawSlice = input?.slice;

        if (!rawSlice || typeof rawSlice !== 'object') return next();
        const slice = ContentSlice.fromJSON(rawSlice);
        const resolvedTypes = memberTypes();
        const shapes =
          isClosedSlice(slice) &&
          slice.content.length > 0 &&
          slice.content.every(isShape)
            ? [...slice.content]
            : null;

        if (shapes) {
          const at = input.at ?? ed.read.selection();
          const resolveBoardRoot = () => {
            if (typeof at === 'string') {
              const target = ed.read.nodes.get(at)?.[0];
              if (!isElementNode(target)) return undefined;
              if (target.type === 'board') {
                return target.childRoots?.[BOARD_SHAPES_SLOT];
              }
              return isShape(target)
                ? makeBoardReader(ed).shape(shapeIdOf(target))?.root
                : undefined;
            }
            if (at?.kind === 'node' && at.paths.length === 1) {
              const selected = ed.read.node(at.paths[0], at.root);
              if (isElementNode(selected) && selected.type === 'board') {
                return selected.childRoots?.[BOARD_SHAPES_SLOT];
              }
            }
            return input.root ?? SelectionApi.root(at);
          };
          const boardRoot = resolveBoardRoot();
          if (
            boardRoot &&
            ed.read
              .roots()
              .some(
                ({ root, owners }) =>
                  root === boardRoot &&
                  owners.some(
                    ({ slot, root: ownerRoot, path }) =>
                      slot === BOARD_SHAPES_SLOT &&
                      ed.read.node(path, ownerRoot)?.type === 'board'
                  )
              )
          ) {
            ed.tx((tx) => {
              const ops = makeBoardTxOps(ed, tx);

              ops.insertCopy(slice, { board: boardRoot });
            });

            return true;
          }
        }

        if (slice.roots) {
          const invalidBoard = (node: Descendant): boolean => {
            if (!isElementNode(node)) return false;
            if (node.type !== 'board') return node.children.some(invalidBoard);
            const root = node.childRoots?.[BOARD_SHAPES_SLOT];
            if (!root || !slice.roots || !Object.hasOwn(slice.roots, root)) {
              return true;
            }
            return slice.roots[root].some((member) => !isShape(member));
          };
          if (slice.content.some(invalidBoard)) return false;
          const freshened = withFreshRootShapeIds(
            slice,
            isShape,
            resolvedTypes
          );

          if (freshened !== slice) {
            return next({ ...input, slice: freshened });
          }
        }

        return next();
      }),
    ],
  };
}) as unknown as PluginHandle<
  'board',
  BoardPluginOptions,
  BoardElement,
  BoardPluginCommands,
  BoardPluginApi
>;

export { BaseBoardPlugin as BoardPlugin };
export { findUniqueShapeHolder };

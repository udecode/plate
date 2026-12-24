import {
  blocksInsert,
  componentFacet,
  type ContentSlice,
  contentSliceFromJSON,
  contributionFacet,
  type Descendant,
  domElementSpecFacet,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  hasPlugin,
  htmlParseSlice,
  htmlRule,
  InsertData,
  invariantFacet,
  isElementNode,
  markdownRule,
  nodeGet,
  type NodeKey,
  nodesGet,
  nodesReplaceChildren,
  nodesSet,
  nodeWriteVeto,
  override,
  type Path,
  type Plugin,
  type PluginHandle,
  type PluginNode,
  provide,
  readClipboardSlice,
  recordGet,
  recordsGet,
  renderStaticFacet,
  ReplaceSlice,
  rootGet,
  rootsGet,
  schemaContribution,
  selectionGet,
  selectionRoot,
  selectionSetNodes,
  sliceExportFacet,
  sliceReplace,
  type Transaction,
  transferVeto,
  valueGet,
} from '../../core';
import { collectNodeText } from '../../core/node-query';
import { defineBuiltinPlugin } from '../../core/plugin';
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
  boardStrokePath as computeBoardStrokePath,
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
  readInstalledBoardNodeType,
  readTxRootChildren,
  resolveBoardTarget,
  withSliceContent,
} from './vnextBoardCore.internal';

export type { BoardArrowEnds } from './boardArrow.internal';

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
export { boardShapeInsert, defineBoardShape } from './boardShape.internal';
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

const defaultBoardOptions: BoardPluginOptions = {
  targetPlugins: undefined,
};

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
    if (!hasPlugin(editor, 'board')) return undefined;
    const slice = boardSlice(
      editor,
      nodes.map((n) => String((n as ElementNode).shapeId))
    );
    if (!slice) return undefined;
    const at = readTxRootChildren(tx, root).length;
    return boardInsertCopy(tx, slice, { board: root })?.length ? [at] : false;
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

const isBoardMemberNode = (
  node: Descendant | undefined,
  memberTypes: ReadonlySet<string> = DEFAULT_BOARD_MEMBER_TYPES
): boolean =>
  !!node &&
  isElementNode(node) &&
  (memberTypes.has(node.type) ||
    (typeof node.shapeId === 'string' && node.shapeId.length > 0));

const makeBoardReader = (
  editor: Editor,
  viewEditor: Editor = editor
): BoardPluginApi => {
  const types = boardTypesOf(editor);
  const memberTypes = () => ({ arrow: types.arrow(), frame: types.frame() });
  const makeState = (): BoardStateLike => ({
    key: (node) => viewEditor.key(node),
    nodes: {
      get: (target) => nodesGet(viewEditor, target),
    },
    root: (name) => rootGet(viewEditor, name) ?? [],
    schema: viewEditor.state.schema,
    value: () => valueGet(viewEditor),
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
      const recs = recordsGet(viewEditor);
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
          const children = rootGet(viewEditor, childRoot) ?? [];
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
        ? computeBoardStrokePath(points, entry.size, boardStrokeWidthOf(entry))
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
    nodes: {
      get: (target) => nodesGet(tx, target),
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
    const byRoot = new Map<string, BoardMemberEntry[]>();

    for (const entry of removed) {
      const list = byRoot.get(entry.root) ?? [];

      list.push(entry);
      byRoot.set(entry.root, list);
    }
    for (const [root, list] of byRoot) {
      const sorted = [...list].sort((a, b) => b.path[0] - a.path[0]);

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
    insertCopy: (
      slice: ContentSlice,
      {
        board,
        place,
      }: Readonly<{ board: NodeKey | string; place?: BoardPlace }>
    ): string[] | undefined => {
      const root = boardShapesRootOf(txState, board);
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
        !sliceReplace(tx, sliceToInsert, {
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

      selectionSetNodes(tx, paths, {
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
    moveCard: (boardId: string, cardId: string, x: number, y: number) => {
      const existing = recordGet(editor, `board:${boardId}`, cardId) as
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
        nodesSet(
          tx,
          { place: member.place },
          { at: member.path, root: member.root }
        );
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
      for (const member of membersOf(entry)) {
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
            nodesSet(tx, { zIndex }, { at: path, root });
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
export const BaseBoardPlugin: PluginNode & PluginHandle<BoardPluginOptions> =
  defineBuiltinPlugin<BoardPluginOptions>({
    build({ options }) {
      const configuredTargets = options.targetPlugins ?? boardShapePlugins;
      const configuredMemberKeys = new Set(
        configuredTargets.flatMap((target) => {
          const key =
            typeof target === 'string'
              ? target
              : (target as { readonly key?: string })?.key;
          return key ? [key] : [];
        })
      );

      const moveTouchesShape = (
        input: TransferVetoLikeInput,
        ed?: Editor
      ): boolean => {
        if (
          input.intent !== 'move' ||
          input.payload?.kind !== 'nodes' ||
          !Array.isArray(input.payload.nodes)
        ) {
          return false;
        }
        const memberSet = ed
          ? new Set(getBoardMemberTypes(ed))
          : configuredMemberKeys;
        return input.payload.nodes.some((node) =>
          isBoardMemberNode(node, memberSet)
        );
      };

      const vetoBoardWrite = (write: NodeWriteVetoLikeInput): boolean =>
        !!write.node &&
        isElementNode(write.node) &&
        (write.node.type === 'board' ||
          (write.kind === 'retype' &&
            isBoardMemberNode(write.node, configuredMemberKeys) &&
            typeof write.type === 'string' &&
            !configuredMemberKeys.has(write.type) &&
            !DEFAULT_BOARD_MEMBER_TYPES.has(write.type)));

      const items: Plugin[] = [
        schemaContribution(
          ({
            plugins,
          }: {
            plugins: { targetType: (key: string) => string | undefined };
          }) => {
            const members = configuredTargets.flatMap(
              (target) =>
                plugins.targetType(
                  typeof target === 'string'
                    ? target
                    : (target as { readonly key: string }).key
                ) ?? []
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
                    content: {
                      allowed: { kind: 'types', types: members },
                      min: 0,
                    },
                    ownership: 'exclusive',
                    structure: { kind: 'set' },
                  },
                },
                properties: {
                  height: {
                    default: 480,
                    kind: 'number',
                    validate: (value: unknown) =>
                      typeof value === 'number' &&
                      Number.isFinite(value) &&
                      value > 0,
                  },
                },
                type: 'board',
                void: true,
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
          'board'
        ),
        transferVeto.of(moveTouchesShape),
        nodeWriteVeto.of(vetoBoardWrite),
        provide(contributionFacet, {
          id: 'slice.transform',
          pluginKey: 'board',
          value: boardSliceTransform,
        }),
        provide(domElementSpecFacet, {
          renderer: () => ({
            foreignSurface: 'foreign-widget',
            tag: 'div',
            void: true,
            widget: true,
          }),
          type: 'board',
        }),
        provide(renderStaticFacet, {
          options,
          render: (node) => {
            const { id } = node as Record<string, unknown>;

            return `<div data-board-id="${escapeHtmlAttr(typeof id === 'string' ? id : '')}"></div>`;
          },
          type: 'board',
        }),
        htmlRule('board', createBoardHtmlCodec()),
        markdownRule('board', {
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
        }),
        provide(sliceExportFacet, ({ editor, next }) => {
          const base = next() as ContentSlice | undefined;

          if (!base || typeof base !== 'object') return base;
          const types = boardTypesOf(editor);
          const resolvedTypes = { arrow: types.arrow(), frame: types.frame() };
          const memberTypeSet = new Set(getBoardMemberTypes(editor));
          const isShape = (node: Descendant | undefined): node is ElementNode =>
            !!node && isElementNode(node) && memberTypeSet.has(node.type);

          const state: BoardStateLike = {
            key: (node) => editor.key(node),
            nodes: {
              get: (target) => nodesGet(editor, target),
            },
            root: (name) => rootGet(editor, name) ?? [],
            schema: editor.state.schema,
            value: () => valueGet(editor),
          };
          const members = boardMembersOf(state, resolvedTypes);
          const sel = selectionGet(editor);
          let exported = contentSliceFromJSON(base);

          if (sel?.kind === 'node' && sel.root) {
            const rootNodes = rootGet(editor, sel.root) ?? [];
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
                  ? [...picked, ...held].toSorted(
                      (a, b) => a.path[0] - b.path[0]
                    )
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
        provide(invariantFacet, {
          check: (ctx) => {
            if (!Array.isArray(ctx.steps)) return true;
            const frameType = boardTypesOf(ctx.editor).frame();
            const touchedRoots = new Set(
              ctx.steps.flatMap((step) =>
                'root' in step && typeof step.root === 'string'
                  ? [step.root]
                  : []
              )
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
            if (frameType && hasPlugin(ctx.editor, 'lock')) {
              const touched = new Set(
                ctx.steps.flatMap((step) =>
                  'root' in step && typeof step.root === 'string'
                    ? [step.root]
                    : []
                )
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
                      isElementNode(child) &&
                      child.type === frameType &&
                      child.shapeId === node.shapeId
                  );
                  if (
                    !next ||
                    !isElementNode(next) ||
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
                  if (typeof root === 'string') {
                    insertedNestedBoardRoots.add(root);
                  }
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
              if (
                step.root &&
                step.root !== 'main' &&
                step.path?.length === 1
              ) {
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
                  ? ctx.before.roots &&
                    Object.hasOwn(ctx.before.roots, step.root)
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
          pluginKey: 'board',
        }),
        override(InsertData, ({ input, next, tx }) => {
          const html = input?.getData?.('text/html');
          if (!html || !html.includes('data-editor-html-board')) return next();
          const { editor: ed } = resolveBoardTarget(tx);
          const transfer = readClipboardSlice(ed, input);
          if (transfer.kind !== 'html') return next();
          const parsed = htmlParseSlice(ed, html);
          if (!parsed?.ok) return false;
          return Boolean(tx.run(ReplaceSlice, { slice: parsed.slice }));
        }),
        override(ReplaceSlice, ({ input, next, tx }) => {
          const rawSlice = input?.slice;

          if (!rawSlice || typeof rawSlice !== 'object') return next();
          const { editor: ed } = resolveBoardTarget(tx);
          const types = boardTypesOf(ed);
          const resolvedTypes = { arrow: types.arrow(), frame: types.frame() };
          const memberTypes = getBoardMemberTypes(ed);
          const isShape = (node: Descendant | undefined): node is ElementNode =>
            !!node && isElementNode(node) && memberTypes.includes(node.type);

          const slice = contentSliceFromJSON(rawSlice as ContentSlice);
          const shapes =
            isClosedSlice(slice) &&
            slice.content.length > 0 &&
            slice.content.every(isShape)
              ? [...slice.content]
              : null;

          if (shapes) {
            const at = input.at ?? tx.selection() ?? selectionGet(ed);
            const resolveBoardRoot = () => {
              if (typeof at === 'string') {
                const target = nodesGet(tx, at)?.[0] ?? nodesGet(ed, at)?.[0];
                if (!isElementNode(target)) return undefined;
                if (target.type === 'board') {
                  return target.childRoots?.[BOARD_SHAPES_SLOT];
                }
                return isShape(target)
                  ? makeBoardTxOps(ed, tx).shape(shapeIdOf(target))?.root
                  : undefined;
              }
              if (
                at &&
                typeof at === 'object' &&
                'kind' in at &&
                at.kind === 'node' &&
                'paths' in at &&
                Array.isArray(at.paths) &&
                at.paths.length === 1
              ) {
                const selected = nodeGet(
                  tx,
                  at.paths[0] as Path,
                  'root' in at && typeof at.root === 'string'
                    ? at.root
                    : undefined
                );
                if (isElementNode(selected) && selected.type === 'board') {
                  return selected.childRoots?.[BOARD_SHAPES_SLOT];
                }
              }
              return (
                input.root ??
                (at && typeof at === 'object'
                  ? selectionRoot(at as any)
                  : undefined)
              );
            };
            const boardRoot = resolveBoardRoot();
            if (
              boardRoot &&
              rootsGet(tx).some(
                ({ root, owners }) =>
                  root === boardRoot &&
                  owners.some(
                    ({ slot, root: ownerRoot, path }) =>
                      slot === BOARD_SHAPES_SLOT &&
                      nodeGet(tx, path, ownerRoot)?.type === 'board'
                  )
              )
            ) {
              makeBoardTxOps(ed, tx).insertCopy(slice, { board: boardRoot });

              return true;
            }
          }

          if (slice.roots) {
            const invalidBoard = (node: Descendant): boolean => {
              if (!isElementNode(node)) return false;
              if (node.type !== 'board') {
                return node.children.some(invalidBoard);
              }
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
      ];

      if (options.component != null) {
        items.push(
          provide(componentFacet, {
            component: options.component,
            pluginKey: 'board',
            type: 'board',
          })
        );
      }

      return items;
    },
    key: 'board',
    options: defaultBoardOptions,
  });

export { BaseBoardPlugin as BoardPlugin };
export { findUniqueShapeHolder };

/** Resolves the drawn start and end coordinates of board arrow `id` on `editor`. */
export const boardArrowEnds = (
  editor: Editor,
  id: string
): BoardArrowEnds | null => makeBoardReader(editor).arrowEnds(id);

/** Lists all stored board card records for `boardId` on `editor`. */
export const boardListCards = (editor: Editor, boardId: string): BoardCard[] =>
  makeBoardReader(editor).listCards(boardId);

/** Looks up a board member (shape, frame, or arrow) by `shapeId` on `target`. */
export const boardShape = (
  target: Editor | Transaction,
  id: string
): BoardMemberEntry | null => {
  const { editor, tx } = resolveBoardTarget(target);
  return tx
    ? makeBoardTxOps(editor, tx).shape(id)
    : makeBoardReader(editor).shape(id);
};

/** Lists all members belonging to `board` (key or root name) on `target`. */
export const boardShapes = (
  target: Editor | Transaction,
  board: NodeKey | string
): BoardMemberEntry[] => {
  const { editor, tx } = resolveBoardTarget(target);
  return tx
    ? makeBoardTxOps(editor, tx).shapes(board)
    : makeBoardReader(editor).shapes(board);
};

/** Builds a closed transferable `ContentSlice` containing the board shapes with `ids` on `editor`. */
export const boardSlice = (
  editor: Editor,
  ids: readonly string[]
): ContentSlice | null => makeBoardReader(editor).slice(ids);

/** Computes the rendered SVG stroke outline path for board stroke shape `id` on `editor`. */
export const boardStrokePath = (
  editor: Editor,
  id: string
): BoardStrokePath | null => makeBoardReader(editor).strokePath(id);

/** Inserts a new board block and its exclusive shapes root into `target` and returns its node key. */
export const boardInsert = (
  target: Editor | Transaction,
  props?: Readonly<{ height?: number; id?: string; [key: string]: unknown }>,
  opts?: Readonly<{ at?: Path; root?: string; select?: boolean }>
): NodeKey | null => {
  const { editor, tx } = resolveBoardTarget(target);
  const type = readInstalledBoardNodeType(editor, 'board') ?? 'board';
  if (tx) return makeBoardTxOps(editor, tx, type).insert(props, opts);
  let result: NodeKey | null = null;
  editor.tx((innerTx) => {
    result = makeBoardTxOps(editor, innerTx, type).insert(props, opts);
  });
  return result;
};

/** Inserts copies of board shapes from `slice` onto `options.board` on `target`, returning fresh shape IDs. */
export const boardInsertCopy = (
  target: Editor | Transaction,
  slice: ContentSlice,
  options: Readonly<{ board: NodeKey | string; place?: BoardPlace }>
): string[] | undefined => {
  const { editor, tx } = resolveBoardTarget(target);
  if (tx) return makeBoardTxOps(editor, tx).insertCopy(slice, options);
  let result: string[] | undefined;
  editor.tx((innerTx) => {
    result = makeBoardTxOps(editor, innerTx).insertCopy(slice, options);
  });
  return result;
};

/** Translates the board members identified by `ids` by `delta` on `target`. */
export const boardMove = (
  target: Editor | Transaction,
  ids: readonly string[],
  delta: BoardPlace
): boolean => {
  const { editor, tx } = resolveBoardTarget(target);
  if (tx) return makeBoardTxOps(editor, tx).move(ids, delta);
  let changed = false;
  editor.tx((innerTx) => {
    changed = makeBoardTxOps(editor, innerTx).move(ids, delta);
  });
  return changed;
};

/** Updates the `(x, y)` coordinates of a stored card record on `boardId` in `target`. */
export const boardMoveCard = (
  target: Editor | Transaction,
  boardId: string,
  cardId: string,
  x: number,
  y: number
): void => {
  const { editor, tx } = resolveBoardTarget(target);
  if (tx) {
    makeBoardTxOps(editor, tx).moveCard(boardId, cardId, x, y);
    return;
  }
  editor.tx((innerTx) => {
    makeBoardTxOps(editor, innerTx).moveCard(boardId, cardId, x, y);
  });
};

/** Removes the board members identified by `ids` (and any shapes held by removed frames) on `target`. */
export const boardRemove = (
  target: Editor | Transaction,
  ids: readonly string[]
): boolean => {
  const { editor, tx } = resolveBoardTarget(target);
  if (tx) return makeBoardTxOps(editor, tx).remove(ids);
  let changed = false;
  editor.tx((innerTx) => {
    changed = makeBoardTxOps(editor, innerTx).remove(ids);
  });
  return changed;
};

/** Removes board frame `frameId` on `target` while releasing its held shapes to board coordinates. */
export const boardRemoveFrame = (
  target: Editor | Transaction,
  frameId: string
): boolean => {
  const { editor, tx } = resolveBoardTarget(target);
  if (tx) return makeBoardTxOps(editor, tx).removeFrame(frameId);
  let changed = false;
  editor.tx((innerTx) => {
    changed = makeBoardTxOps(editor, innerTx).removeFrame(frameId);
  });
  return changed;
};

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
): boolean => {
  const { editor, tx } = resolveBoardTarget(target);
  if (tx) return makeBoardTxOps(editor, tx).resize(id, rect);
  let changed = false;
  editor.tx((innerTx) => {
    changed = makeBoardTxOps(editor, innerTx).resize(id, rect);
  });
  return changed;
};

/** Reorders the z-index stacking order of board members `ids` in `direction` on `target`. */
export const boardRestack = (
  target: Editor | Transaction,
  ids: readonly string[],
  direction: BoardRestackDirection
): boolean => {
  const { editor, tx } = resolveBoardTarget(target);
  if (tx) return makeBoardTxOps(editor, tx).restack(ids, direction);
  let changed = false;
  editor.tx((innerTx) => {
    changed = makeBoardTxOps(editor, innerTx).restack(ids, direction);
  });
  return changed;
};

/** Inserts or updates a stored `BoardCard` record on `boardId` in `target`. */
export const boardUpsertCard = (
  target: Editor | Transaction,
  boardId: string,
  card: BoardCard
): void => {
  const { editor, tx } = resolveBoardTarget(target);
  if (tx) {
    makeBoardTxOps(editor, tx).upsertCard(boardId, card);
    return;
  }
  editor.tx((innerTx) => {
    makeBoardTxOps(editor, innerTx).upsertCard(boardId, card);
  });
};

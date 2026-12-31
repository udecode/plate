import {
  BASE_62_DIGITS,
  generateKeyBetween,
  generateNKeysBetween,
} from 'fractional-indexing';

import {
  byId,
  type DocumentJSON,
  type Editor,
  editorOf,
  type EditorState,
  type ElementNode,
  hasPlugin,
  isElementNode,
  isTextNode,
  type Json,
  type NodeJSON,
  type NodeKey,
  nodeOf,
  pluginElementType,
  pluginOptions,
  type Reader,
  replace,
  span,
  stateOf,
  type Transaction,
  valueOf,
  widthOf,
} from '../core';

/** A point on a board, in board coordinates. */
export type BoardPlace = Readonly<{ x: number; y: number }>;

/** A shape's size on its board. */
export type BoardSize = Readonly<{ height: number; width: number }>;

/** Where `restack` moves shapes in paint order. */
export type BoardRestackDirection = 'back' | 'backward' | 'forward' | 'front';

export const BOARD_SHAPES_SLOT = 'shapes';

export const BOARD_NOTE_SIZE: BoardSize = { height: 200, width: 200 };

export const BOARD_TEXT_TYPE = 'boardText';

export const BOARD_TEXT_SIZE: BoardSize = { height: 32, width: 24 };

export const BOARD_GEO_TYPE = 'boardGeo';

export const BOARD_GEO_SIZE: BoardSize = { height: 100, width: 160 };

export const BOARD_GEO_DEFAULT = 'rectangle';

export const BOARD_GEOS = [
  'diamond',
  'ellipse',
  BOARD_GEO_DEFAULT,
  'triangle',
] as const;

export const isBoardGeo = (
  value: unknown
): value is (typeof BOARD_GEOS)[number] =>
  BOARD_GEOS.some((geo) => geo === value);

/** Frames paint behind every other member: layer 0 holds frames, 1 the rest. */
export const boardLayerOf = (
  type: string,
  frameType: string | undefined
): 0 | 1 => (frameType !== undefined && type === frameType ? 0 : 1);

export const collectNodeText = (node: NodeJSON): string => {
  if (isTextNode(node)) return node.text;
  if (isElementNode(node)) {
    return node.children.map(collectNodeText).join('');
  }
  return '';
};

export const boardRootChildren = (
  reader: Reader,
  root: string
): readonly NodeJSON[] =>
  boardRootEntries(reader, root).map((entry) => entry[2]);

export const boardRootEntries = (
  reader: Reader,
  root: string
): Array<readonly [NodeKey, number, ElementNode]> => {
  const state = stateOf(reader);
  const { doc } = state;
  if (!doc.roots().includes(root)) return [];
  const size = doc.size(root);
  if (size <= 0) return [];
  const out: Array<readonly [NodeKey, number, ElementNode]> = [];
  let nextPos = 0;
  let index = 0;
  for (const [key, at, node] of doc.nodes(span(0, size, root))) {
    if (at.pos !== nextPos) continue;
    if (isElementNode(node)) {
      out.push([key, index, node] as const);
    }
    nextPos = at.pos + widthOf(state, node);
    index += 1;
  }
  return out;
};

/**
 * How a selection of board members selects them. An object selection applies
 * to a single non-void object node; otherwise a block selection is used.
 */
export const shapeSelectionMode = (
  state: EditorState,
  nodes: readonly NodeJSON[]
) => {
  const first = nodes[0];

  return nodes.length === 1 &&
    isElementNode(first) &&
    state.schema.nodes[first.type]?.void !== true
    ? ('object' as const)
    : ('block' as const);
};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export const definedProps = (props: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(
    Object.entries(props).filter(([, value]) => value !== undefined)
  );

const hasOnlyKeys = (value: object, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));

export const isBoardPlace = (value: unknown): value is BoardPlace =>
  typeof value === 'object' &&
  value !== null &&
  hasOnlyKeys(value, ['x', 'y']) &&
  isFiniteNumber((value as BoardPlace).x) &&
  isFiniteNumber((value as BoardPlace).y);

export const isBoardSize = (value: unknown): value is BoardSize =>
  typeof value === 'object' &&
  value !== null &&
  hasOnlyKeys(value, ['height', 'width']) &&
  isFiniteNumber((value as BoardSize).height) &&
  isFiniteNumber((value as BoardSize).width) &&
  (value as BoardSize).height > 0 &&
  (value as BoardSize).width > 0;

const shapesSlotOf = (node: NodeJSON): string | undefined => {
  if (!isElementNode(node)) return undefined;

  const slot = node.childRoots?.[BOARD_SHAPES_SLOT];

  return typeof slot === 'string' &&
    slot.length > 0 &&
    slot !== BOARD_SHAPES_SLOT
    ? slot
    : undefined;
};

const scanDocShapesRoot = (
  doc: DocumentJSON,
  matches: (node: ElementNode, slot: string) => boolean
): string | undefined => {
  const visit = (nodes: readonly NodeJSON[]): string | undefined => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;

      const slot = shapesSlotOf(node);

      if (slot && matches(node, slot)) return slot;
      if (node.children.length > 0) {
        const hit = visit(node.children);

        if (hit) return hit;
      }
    }

    return undefined;
  };

  const mainHit = visit(doc.children);

  if (mainHit) return mainHit;
  if (doc.roots) {
    for (const nodes of Object.values(doc.roots)) {
      const rootHit = visit(nodes);

      if (rootHit) return rootHit;
    }
  }

  return undefined;
};

/** The content root that holds the members of the board block `board`. */
export const boardShapesRootOf = (
  reader: Reader,
  board: NodeKey | string
): string | undefined => {
  const target = String(board);
  const state = stateOf(reader);
  const owner = nodeOf(state, board as NodeKey);
  const ownerSlot = owner ? shapesSlotOf(owner) : undefined;

  if (ownerSlot) return ownerSlot;

  if (state.doc.roots().includes(target)) {
    return target;
  }

  const keyById = byId(state, target);
  if (keyById) {
    const idNode = nodeOf(state, keyById);
    const idSlot = idNode ? shapesSlotOf(idNode) : undefined;
    if (idSlot) return idSlot;
  }

  const json = valueOf(state);
  return scanDocShapesRoot(
    json,
    (node, slot) => node.id === target || slot === target
  );
};

/** Add `node` after the last member of the board root `root`. */
export const appendBoardMember = (
  tx: Transaction,
  root: string,
  node: ElementNode
) => {
  const end = tx.state.doc.size(root);

  replace(tx, end, end, root, [node]);
};

export const createBoardNode = (
  state: EditorState,
  type: string,
  props: Readonly<Record<string, unknown>>,
  children?: readonly NodeJSON[]
): ElementNode => {
  const elDef = state.schema.nodes[type];
  const defaults: Record<string, Json> = {};

  for (const [key, def] of Object.entries(elDef?.defaults ?? {})) {
    if (props[key] === undefined && def !== undefined) {
      defaults[key] = def;
    }
  }

  return {
    ...defaults,
    ...(props as Readonly<Record<string, Json | undefined>>),
    children:
      children && children.length > 0
        ? [...children]
        : elDef?.void === true
          ? [{ text: '' }]
          : [{ children: [{ text: '' }], type: 'paragraph' }],
    type,
  };
};

export const resolveBoardTarget = (
  target: Editor | Transaction
): { readonly editor: Editor; readonly tx?: Transaction } =>
  'step' in target
    ? { editor: editorOf(target), tx: target }
    : { editor: target };

export const DEFAULT_BOARD_MEMBER_KEYS = [
  'boardNote',
  'boardText',
  'boardGeo',
  'boardImage',
  'boardArrow',
  'boardFrame',
  'boardStroke',
] as const;

export const readInstalledBoardNodeType = (
  editor: Editor,
  key: string
): string | undefined => {
  if (!hasPlugin(editor, key)) return undefined;
  return pluginElementType(editor, key);
};

export const getBoardMemberTypes = (editor: Editor): readonly string[] => {
  if (!hasPlugin(editor, 'board')) return [];
  const opts = pluginOptions<{ readonly targetPlugins?: readonly unknown[] }>(
    editor,
    'board'
  );
  const rawTargets = opts?.targetPlugins ?? DEFAULT_BOARD_MEMBER_KEYS;
  return rawTargets.flatMap((target) => {
    const name =
      typeof target === 'string'
        ? target
        : ((target as { readonly key?: string; readonly name?: string })?.key ??
          (target as { readonly name?: string })?.name);
    if (!name) return [];
    const type = readInstalledBoardNodeType(editor, name);
    return type ? [type] : [];
  });
};

const BASE_62 = /^[\dA-Za-z]+$/;
const SMALLEST_KEY = `A${'0'.repeat(26)}`;

const integerLength = (head: string) => {
  if (head >= 'a' && head <= 'z') return head.charCodeAt(0) - 95;
  if (head >= 'A' && head <= 'Z') return 92 - head.charCodeAt(0);

  return 0;
};

/**
 * Whether `value` is a fractional-indexing key: a head letter, the integer
 * digits its head counts, then fraction digits that do not end in `0`, all
 * base 62.
 */
export const isStackingKey = (value: unknown): value is string => {
  if (typeof value !== 'string' || !BASE_62.test(value)) return false;

  const length = integerLength(value[0]);

  return (
    length > 0 &&
    value.length >= length &&
    !value.slice(length).endsWith('0') &&
    value !== SMALLEST_KEY
  );
};

const randomDigit = (from: number, to: number) =>
  BASE_62_DIGITS[from + Math.floor(Math.random() * (to - from))];

const prefixBelowExtension = (key: string, upper: string) => {
  const rest = upper.slice(key.length);
  const zeros = rest.length - rest.replace(/^0+/, '').length;

  if (zeros >= rest.length) return key;

  const limit = BASE_62_DIGITS.indexOf(rest[zeros]);

  if (limit <= 0) return `${key}${rest.slice(0, zeros)}0`;

  return `${key}${rest.slice(0, zeros)}${randomDigit(0, limit)}`;
};

const distinctPeerKey = (key: string, upper: string | null) => {
  const tail = `${randomDigit(0, 62)}${randomDigit(0, 62)}${randomDigit(
    1,
    62
  )}`;

  return upper?.startsWith(key)
    ? prefixBelowExtension(key, upper) + tail
    : key + tail;
};

export const stackingKeysBetween = (
  lower: string | null,
  upper: string | null,
  count: number
) => {
  const keys = generateNKeysBetween(lower, upper, count);

  return keys.map((key, index) =>
    distinctPeerKey(key, keys[index + 1] ?? upper)
  );
};

const topKeyInLayer = (
  members: readonly NodeJSON[],
  layer: 0 | 1,
  frameType: string | undefined
) => {
  let top: string | null = null;

  for (const member of members) {
    if (!isElementNode(member)) continue;
    const { zIndex } = member;

    if (
      boardLayerOf(member.type, frameType) === layer &&
      typeof zIndex === 'string' &&
      (top === null || zIndex > top)
    ) {
      top = zIndex;
    }
  }

  return top;
};

/** A stacking key above every member of `members` that paints in `layer`. */
export const stackingKeyAboveLayer = (
  members: readonly NodeJSON[],
  layer: 0 | 1,
  frameType: string | undefined
) =>
  distinctPeerKey(
    generateKeyBetween(topKeyInLayer(members, layer, frameType), null),
    null
  );

/**
 * New stacking keys for the `moving` members of one paint layer `group`,
 * sorted in paint order, that move them `direction` and keep their order
 * among themselves. Empty when they cannot move that way.
 */
export const restackKeys = <T extends Readonly<{ id: string; zIndex: string }>>(
  group: readonly T[],
  moving: ReadonlySet<string>,
  direction: BoardRestackDirection
): Array<readonly [T, string]> => {
  const stacked = group.filter(({ id }) => moving.has(id));
  const others = group.filter(({ id }) => !moving.has(id));
  const lowest = others[0];
  const highest = others.at(-1);

  if (stacked.length === 0 || !lowest || !highest) return [];

  let bounds: readonly [string | null, string | null] | null = null;

  if (direction === 'front') {
    bounds = [highest.zIndex, null];
  } else if (direction === 'back') {
    bounds = [null, lowest.zIndex];
  } else if (direction === 'forward') {
    const top = group.findLastIndex(({ id }) => moving.has(id));
    const next = group.slice(top + 1).find(({ id }) => !moving.has(id));

    if (next) {
      bounds = [
        next.zIndex,
        others.find(({ zIndex }) => zIndex > next.zIndex)?.zIndex ?? null,
      ];
    }
  } else {
    const bottom = group.findIndex(({ id }) => moving.has(id));
    const previous = group
      .slice(0, bottom)
      .findLast(({ id }) => !moving.has(id));

    if (previous) {
      bounds = [
        others.findLast(({ zIndex }) => zIndex < previous.zIndex)?.zIndex ??
          null,
        previous.zIndex,
      ];
    }
  }
  if (!bounds) return [];

  const keys = stackingKeysBetween(...bounds, stacked.length);

  return stacked.map((member, index) => [member, keys[index]] as const);
};

export const writeBoard = <T>(
  target: Editor | Transaction,
  change: (editor: Editor, tx: Transaction, type: string) => T,
  fallback: T,
  key?: string
): T => {
  const { editor, tx } = resolveBoardTarget(target);
  const type = key ? (readInstalledBoardNodeType(editor, key) ?? key) : 'board';
  if (tx) return change(editor, tx, type);
  let result = fallback;
  const commit = editor.updateResult((inner) => {
    result = change(editor, inner, type);
  });
  return commit.status === 'committed' ? result : fallback;
};

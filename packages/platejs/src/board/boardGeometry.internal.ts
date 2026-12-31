import {
  byId,
  type Editor,
  editorOf,
  type EditorState,
  transferFacet,
  type ElementNode,
  hasPlugin,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  nodeOf,
  pluginElementType,
  pluginOptions,
  type Reader,
  span,
  stateOf,
  type Transaction,
} from '../core';

/** A point on a board, in board coordinates. */
export type BoardPlace = Readonly<{ x: number; y: number }>;

/** A shape's size on its board. */
export type BoardSize = Readonly<{ height: number; width: number }>;

/** Where `restack` moves shapes in paint order. */
export type BoardRestackDirection = 'back' | 'backward' | 'forward' | 'front';

export function boardLocked(
  editor: Editor,
  key: NodeKey,
  state = editor.state
) {
  if (!hasPlugin(editor, 'lock')) return false;
  const entry = state.doc.node(key);
  if (!entry) return false;
  if (isElementNode(entry.value) && entry.value.locked === true) return true;
  const { pos, root } = entry.at;
  const rule = editor.plugins
    .getFacet(transferFacet)
    .find((entryRule) => entryRule.pluginKey === 'lock');
  return rule?.allow?.('cut', span(pos, pos + 1, root), state) === false;
}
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
  const nodes = doc.nodes(span(0, size, root))[Symbol.iterator]();
  for (let item = nodes.next(); !item.done; item = nodes.next(true)) {
    const [key, , node] = item.value;
    if (isElementNode(node)) out.push([key, out.length, node]);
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

export function resolveBoardElementRoot(element: ElementNode) {
  const fallback = element.contentRoots as Record<string, unknown> | undefined;
  const root =
    element.childRoots?.[BOARD_SHAPES_SLOT] || fallback?.[BOARD_SHAPES_SLOT];
  return typeof root === 'string' ? root : '';
}

export function boardOwnerOf(
  { doc }: EditorState,
  root: string,
  shown?: ElementNode
) {
  for (const name of [undefined, ...doc.roots()]) {
    if (shown && name === root) continue;
    const size = doc.size(name);
    if (!size) continue;
    for (const [key, , node] of doc.nodes(span(0, size, name))) {
      if (!isElementNode(node)) continue;
      if (
        shown
          ? (root && resolveBoardElementRoot(node) === root) ||
            (shown.id && node.id === shown.id)
          : node.type === 'board' &&
            node.childRoots?.[BOARD_SHAPES_SLOT] === root
      ) {
        return key;
      }
    }
  }
  return undefined;
}

const shapesSlotOf = (node: NodeJSON): string | undefined => {
  if (!isElementNode(node)) return undefined;

  const slot = node.childRoots?.[BOARD_SHAPES_SLOT];

  return typeof slot === 'string' &&
    slot.length > 0 &&
    slot !== BOARD_SHAPES_SLOT
    ? slot
    : undefined;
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

  return undefined;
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

export const resolveMemberTypes = (
  targets: readonly unknown[],
  read: (key: string) => string | undefined
) =>
  targets.flatMap((target) => {
    const plugin = target as { key?: string; name?: string } | undefined;
    const key =
      typeof target === 'string' ? target : (plugin?.key ?? plugin?.name);
    return key ? (read(key) ?? []) : [];
  });

export const getBoardMemberTypes = (editor: Editor): readonly string[] => {
  if (!hasPlugin(editor, 'board')) return [];
  const opts = pluginOptions<{ readonly targetPlugins?: readonly unknown[] }>(
    editor,
    'board'
  );
  const rawTargets = opts?.targetPlugins ?? DEFAULT_BOARD_MEMBER_KEYS;
  return resolveMemberTypes(rawTargets, (key) =>
    readInstalledBoardNodeType(editor, key)
  );
};

const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const floor = `A${'0'.repeat(26)}`;
const integerLength = (key: string) =>
  key[0] < 'a' ? 92 - key.charCodeAt(0) : key.charCodeAt(0) - 95;

export const isStackingKey = (key: unknown): key is string =>
  typeof key === 'string' &&
  /^[a-zA-Z][\da-zA-Z]+$/.test(key) &&
  key !== floor &&
  key.length >= integerLength(key) &&
  !key.slice(integerLength(key)).endsWith('0');

function stepInteger(key: string, direction: 1 | -1) {
  const fill = direction === 1 ? '0' : 'z';
  for (let i = key.length - 1; i > 0; i -= 1) {
    const next = digits[digits.indexOf(key[i]) + direction];
    if (next) return key.slice(0, i) + next + fill.repeat(key.length - i - 1);
  }
  const head = digits[digits.indexOf(key[0]) + direction];
  return !head || head < 'A'
    ? null
    : head + fill.repeat(integerLength(head) - 1);
}

function midpoint(a: string, b: string | null): string {
  let i = 0;
  while ((a[i] ?? '0') === b?.[i]) i += 1;
  const prefix = b?.slice(0, i) ?? '';
  const lo = digits.indexOf(a[i] ?? '0');
  const hi = b ? digits.indexOf(b[i]) : 62;
  if (hi - lo > 1) return prefix + digits[Math.round((lo + hi) / 2)];
  if (b && b.length > i + 1) return b.slice(0, i + 1);
  // A run of maximal digits can grow arbitrarily long at the top of a layer.
  let j = i + 1;
  while (a[j] === 'z') j += 1;
  const mid = Math.round((digits.indexOf(a[j] ?? '0') + 62) / 2);
  return prefix + digits[lo] + a.slice(i + 1, j) + digits[mid];
}

function generateKeyBetween(a: string | null, b: string | null) {
  if (!a) {
    if (!b) return 'a0';
    const upper = b.slice(0, integerLength(b));
    if (upper === floor) return floor + midpoint('', b.slice(upper.length));
    if (upper !== b) return upper;
    const prev = stepInteger(upper, -1);
    return !prev || prev === floor ? floor + digits[31] : prev;
  }
  const lower = a.slice(0, integerLength(a));
  const next = stepInteger(lower, 1);
  if (next && (!b || next < b)) return next;
  return (
    lower +
    midpoint(
      a.slice(lower.length),
      b?.startsWith(lower) ? b.slice(lower.length) : null
    )
  );
}

function generateNKeysBetween(
  a: string | null,
  b: string | null,
  n: number
): string[] {
  const keys: string[] = [];
  if (a && b) {
    if (n === 0) return [];
    const key = generateKeyBetween(a, b);
    const mid = n >>> 1;
    return [
      ...generateNKeysBetween(a, key, mid),
      key,
      ...generateNKeysBetween(key, b, n - mid - 1),
    ];
  }
  let edge = a ?? b;
  for (let i = 0; i < n; i += 1) {
    edge = b ? generateKeyBetween(null, edge) : generateKeyBetween(edge, null);
    keys.push(edge);
  }
  return b ? keys.reverse() : keys;
}

function distinctPeerKey(key: string, upper: string | null) {
  const random = (from: number, to = 62) =>
    digits[from + Math.floor(Math.random() * (to - from))];
  const rest = upper?.startsWith(key) ? upper.slice(key.length) : '';
  const at = rest.search(/[^0]/);
  const prefix =
    at < 0 ? '' : rest.slice(0, at) + random(0, digits.indexOf(rest[at]));
  return key + prefix + random(0) + random(0) + random(1);
}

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

/** Generate one key above the last member on the same paint layer. */
export function stackingKeyAboveLayer(
  members: readonly NodeJSON[],
  layer: 0 | 1,
  frameType?: string
) {
  let top: string | null = null;
  for (const node of members) {
    const z = node.zIndex;
    if (
      isElementNode(node) &&
      boardLayerOf(node.type, frameType) === layer &&
      typeof z === 'string' &&
      (!top || z > top)
    ) {
      top = z;
    }
  }
  return distinctPeerKey(generateKeyBetween(top, null), null);
}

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
  const chosen = ({ id }: T) => moving.has(id);
  const stacked = group.filter(chosen);
  const others = group.filter((item) => !chosen(item));
  if (!stacked.length || !others.length) return [];
  const up = direction === 'front' || direction === 'forward';
  const pivot =
    direction === 'front'
      ? others.at(-1)
      : direction === 'back'
        ? others[0]
        : up
          ? group[group.findLastIndex(chosen) + 1]
          : group[group.findIndex(chosen) - 1];
  if (!pivot) return [];
  const lower = up
    ? pivot
    : others.findLast((item) => item.zIndex < pivot.zIndex);
  const upper = up ? others.find((item) => item.zIndex > pivot.zIndex) : pivot;
  const keys = stackingKeysBetween(
    lower?.zIndex ?? null,
    upper?.zIndex ?? null,
    stacked.length
  );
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
  const commit = editor.updateResult((inner) => change(editor, inner, type));
  return commit.status === 'committed' ? commit.value : fallback;
};

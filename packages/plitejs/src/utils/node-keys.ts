import type { Descendant, NodeKey } from '../interfaces';
import type { AnyEditor as Editor } from '../interfaces/editor';

export type ProjectionLane = 'stored' | 'accepted' | 'proposed' | 'document';

type NonStoredProjectionLane = Exclude<ProjectionLane, 'stored'>;

const NODE_OWNERS = new WeakMap<object, Editor>();
const NODE_KEYS = new WeakMap<object, WeakMap<Editor, NodeKey>>();
const PROJECTION_NODE_KEYS = new WeakMap<
  object,
  WeakMap<Editor, Map<NonStoredProjectionLane, NodeKey>>
>();
const NODE_KEY_SCOPES = new WeakMap<Editor, string>();
const NEXT_NODE_KEY = new WeakMap<Editor, number>();
let nextNodeKeyScope = 0;
let nextPreparedNodeKeyOrdinal = 0;

export type PreparedNodeKeyRange = Readonly<{
  from: number;
  to: number;
}>;

const getNodeKeyScope = (editor: Editor) => {
  const existing = NODE_KEY_SCOPES.get(editor);

  if (existing) return existing;
  const scope = `r${nextNodeKeyScope.toString(36)}`;

  nextNodeKeyScope += 1;

  NODE_KEY_SCOPES.set(editor, scope);
  return scope;
};

const getLiveNodeKeyPrefix = (editor: Editor) => `${getNodeKeyScope(editor)}:n`;

const allocateNodeKey = (editor: Editor): NodeKey => {
  const next = NEXT_NODE_KEY.get(editor) ?? 0;
  NEXT_NODE_KEY.set(editor, next + 1);
  return `${getLiveNodeKeyPrefix(editor)}${next}` as NodeKey;
};

export const getNodeKeyMark = (editor: Editor) =>
  NEXT_NODE_KEY.get(editor) ?? 0;

const liveNodeKeyOrdinal = (editor: Editor, nodeKey: NodeKey) => {
  const prefix = getLiveNodeKeyPrefix(editor);

  return nodeKey.startsWith(prefix)
    ? Number.parseInt(nodeKey.slice(prefix.length), 10)
    : null;
};

export const wasNodeKeyMintedSince = (
  editor: Editor,
  nodeKey: NodeKey,
  mark: number
) => {
  const ordinal = liveNodeKeyOrdinal(editor, nodeKey);

  return ordinal !== null && ordinal >= mark;
};

/**
 * Return the deterministic editor-local token rendered during SSR.
 *
 * @internal
 */
export const getNodeKeyDOMValue = (nodeKey: NodeKey): string => {
  if (!nodeKey.startsWith('r')) return nodeKey;
  const separator = nodeKey.indexOf(':n', 1);

  return separator > 1 ? nodeKey.slice(separator + 1) : nodeKey;
};

const getNodeKeys = (node: object) => {
  let nodeKeys = NODE_KEYS.get(node);

  if (!nodeKeys) {
    nodeKeys = new WeakMap();
    NODE_KEYS.set(node, nodeKeys);
  }

  return nodeKeys;
};

const getProjectionNodeKeys = (node: object, editor: Editor) => {
  let byEditor = PROJECTION_NODE_KEYS.get(node);

  if (!byEditor) {
    byEditor = new WeakMap();
    PROJECTION_NODE_KEYS.set(node, byEditor);
  }

  let byLane = byEditor.get(editor);

  if (!byLane) {
    byLane = new Map();
    byEditor.set(editor, byLane);
  }

  return byLane;
};

export const getOwnNodeKeyForLane = (
  node: object,
  editor: Editor,
  lane: ProjectionLane = 'stored'
): NodeKey | null =>
  lane === 'stored'
    ? (NODE_KEYS.get(node)?.get(editor) ?? null)
    : (PROJECTION_NODE_KEYS.get(node)?.get(editor)?.get(lane) ?? null);

export const getNodeKeyForNode = (
  node: object,
  editor: Editor,
  lane: ProjectionLane = 'stored'
): NodeKey | null => {
  if (lane !== 'stored') {
    const projected = PROJECTION_NODE_KEYS.get(node)?.get(editor)?.get(lane);

    if (projected) return projected;
  }

  const existing = NODE_KEYS.get(node)?.get(editor);

  if (existing) return existing;
  return null;
};

/**
 * Reserve query-order-independent identities for one prepared forest.
 *
 * @internal
 */
export const reservePreparedNodeKeyRange = (
  span: number
): PreparedNodeKeyRange => {
  if (!Number.isSafeInteger(span) || span < 0) {
    throw new RangeError(`Invalid prepared node-key range span ${span}.`);
  }

  const from = nextPreparedNodeKeyOrdinal;
  const to = from + span;

  if (!Number.isSafeInteger(to)) {
    throw new RangeError('Prepared node-key range exceeds safe integer space.');
  }
  nextPreparedNodeKeyOrdinal = to;

  return Object.freeze({ from, to });
};

/**
 * Resolve the opaque identity reserved for one node-open offset.
 *
 * @internal
 */
export const preparedNodeKeyAt = (
  range: PreparedNodeKeyRange,
  offset: number
): NodeKey | null =>
  Number.isSafeInteger(offset) && offset >= 0 && range.from + offset < range.to
    ? (`p${range.from + offset}` as NodeKey)
    : null;

/**
 * Resolve a prepared identity back to its node-open offset.
 *
 * @internal
 */
export const preparedNodeKeyOffset = (
  range: PreparedNodeKeyRange,
  nodeKey: NodeKey
) => {
  if (!nodeKey.startsWith('p')) return null;
  const ordinal = Number.parseInt(nodeKey.slice(1), 10);

  return Number.isSafeInteger(ordinal) &&
    nodeKey === `p${ordinal}` &&
    ordinal >= range.from &&
    ordinal < range.to
    ? ordinal - range.from
    : null;
};

const advanceNextNodeKey = (editor: Editor, nodeKey: NodeKey) => {
  const ordinal = liveNodeKeyOrdinal(editor, nodeKey);
  const next = NEXT_NODE_KEY.get(editor) ?? 0;

  if (ordinal !== null && ordinal >= next) {
    NEXT_NODE_KEY.set(editor, ordinal + 1);
  }
};

export const getOrCreateNodeKey = (
  node: object,
  owner?: Editor,
  lane: ProjectionLane = 'stored'
): NodeKey => {
  const editor = owner ?? NODE_OWNERS.get(node);

  if (!editor) {
    throw new Error('Missing node-key owner for node');
  }

  if (lane !== 'stored') {
    const existing = getNodeKeyForNode(node, editor, lane);

    if (existing) return existing;

    const nodeKey = allocateNodeKey(editor);

    getProjectionNodeKeys(node, editor).set(lane, nodeKey);
    return nodeKey;
  }

  const nodeKeys = getNodeKeys(node);
  const existing = nodeKeys.get(editor);

  if (existing) {
    NODE_OWNERS.set(node, editor);
    return existing;
  }

  const nodeKey = allocateNodeKey(editor);
  NODE_OWNERS.set(node, editor);
  nodeKeys.set(editor, nodeKey);
  return nodeKey;
};

export const setNodeKey = (
  node: object,
  editor: Editor,
  nodeKey: NodeKey,
  lane: ProjectionLane = 'stored'
) => {
  if (
    nodeKey.startsWith('r') &&
    !nodeKey.startsWith(getLiveNodeKeyPrefix(editor))
  ) {
    throw new Error(
      'Cannot assign a node key owned by another editor runtime.'
    );
  }
  if (lane !== 'stored') {
    getProjectionNodeKeys(node, editor).set(lane, nodeKey);
    advanceNextNodeKey(editor, nodeKey);
    return;
  }
  NODE_OWNERS.set(node, editor);
  getNodeKeys(node).set(editor, nodeKey);
  advanceNextNodeKey(editor, nodeKey);
};

export const bindNodeKeyOnce = (
  node: object,
  editor: Editor,
  nodeKey: NodeKey,
  lane: ProjectionLane = 'stored'
) => {
  const currentNodeKey = getOwnNodeKeyForLane(node, editor, lane);

  if (currentNodeKey === null) setNodeKey(node, editor, nodeKey, lane);

  return currentNodeKey === null || currentNodeKey === nodeKey;
};

const STORED_COPIES = new WeakMap<Editor, WeakMap<object, object>>();

export const recordStoredCopy = (
  node: object,
  editor: Editor,
  copy: object
) => {
  let copies = STORED_COPIES.get(editor);

  if (!copies) {
    copies = new WeakMap();
    STORED_COPIES.set(editor, copies);
  }

  copies.set(node, copy);
};

export const getStoredCopy = (node: object, editor: Editor) =>
  STORED_COPIES.get(editor)?.get(node);

export const assignFreshNodeKey = (
  node: object,
  editor: Editor,
  lane: ProjectionLane = 'stored'
): NodeKey => {
  const nodeKey = allocateNodeKey(editor);

  if (lane !== 'stored') {
    getProjectionNodeKeys(node, editor).set(lane, nodeKey);
    return nodeKey;
  }

  NODE_OWNERS.set(node, editor);
  getNodeKeys(node).set(editor, nodeKey);

  return nodeKey;
};

export const inheritNodeKey = (
  nextNode: object,
  previousNode: object,
  owner?: Editor,
  lane: ProjectionLane = 'stored'
) => {
  const editor = owner ?? NODE_OWNERS.get(previousNode);
  const nodeKey = editor ? getNodeKeyForNode(previousNode, editor, lane) : null;

  if (!nodeKey || !editor) {
    return;
  }

  setNodeKey(nextNode, editor, nodeKey, lane);
};

export const inheritNodeKeys = (
  nextNode: Descendant,
  previousNode: Descendant,
  editor: Editor,
  lane: ProjectionLane = 'stored'
) => {
  inheritNodeKey(nextNode, previousNode, editor, lane);

  if (
    !('children' in nextNode) ||
    !('children' in previousNode) ||
    !Array.isArray(nextNode.children) ||
    !Array.isArray(previousNode.children)
  ) {
    return;
  }

  for (let index = 0; index < previousNode.children.length; index += 1) {
    const nextChild = nextNode.children[index];
    const previousChild = previousNode.children[index];

    if (nextChild && previousChild) {
      inheritNodeKeys(nextChild, previousChild, editor, lane);
    }
  }
};

const DEFERRED_NODE_KEYS = new WeakMap<
  Editor,
  Map<object, Map<string, { settle: () => unknown; steps: number }>>
>();

export const MAX_DEFERRED_NODE_KEY_STEPS = 32;

export const deferNodeKeys = (
  editor: Editor,
  draft: object,
  root: string,
  settle: () => unknown
) => {
  let drafts = DEFERRED_NODE_KEYS.get(editor);

  if (!drafts) {
    drafts = new Map();
    DEFERRED_NODE_KEYS.set(editor, drafts);
  }

  let roots = drafts.get(draft);

  if (!roots) {
    roots = new Map();
    drafts.set(draft, roots);
  }

  const steps = (roots.get(root)?.steps ?? 0) + 1;

  if (steps < MAX_DEFERRED_NODE_KEY_STEPS) {
    roots.set(root, { settle, steps });
    return;
  }
  roots.delete(root);
  settle();
};

export const dropDeferredNodeKeys = (editor: Editor, draft: object) => {
  DEFERRED_NODE_KEYS.get(editor)?.delete(draft);
};

export const settleDeferredNodeKeys = (editor: Editor) => {
  const drafts = DEFERRED_NODE_KEYS.get(editor);
  const pending = [...(drafts?.values() ?? [])].flatMap((roots) => [
    ...roots.values(),
  ]);

  drafts?.clear();
  for (const { settle } of pending) settle();

  return pending.length;
};

export const mintNodeKeys = (
  nodes: readonly object[],
  editor: Editor,
  kind: 'live' | 'prepared',
  lane: ProjectionLane = 'stored'
) => {
  const range =
    kind === 'prepared' ? reservePreparedNodeKeyRange(nodes.length) : null;

  nodes.forEach((node, offset) => {
    const nodeKey = range
      ? preparedNodeKeyAt(range, offset)
      : allocateNodeKey(editor);

    if (!nodeKey) throw new Error('Missing prepared node key.');
    setNodeKey(node, editor, nodeKey, lane);
  });
};

import type { Descendant, NodeKey } from '../interfaces';
import type { AnyEditor as Editor } from '../interfaces/editor';

export type ProjectionLane = 'stored' | 'accepted' | 'proposed' | 'document';

type NonStoredProjectionLane = Exclude<ProjectionLane, 'stored'>;

const NON_STORED_PROJECTION_LANES: readonly NonStoredProjectionLane[] = [
  'document',
  'accepted',
  'proposed',
];

export type SpecNodeKeyOverlay = Readonly<{
  parent: SpecNodeKeyOverlay | null;
  projected: Map<object, Map<NonStoredProjectionLane, NodeKey>>;
  projectedOverwrites: Map<object, Set<NonStoredProjectionLane>>;
  stored: Map<object, NodeKey>;
  storedOverwrites: Set<object>;
}>;

const NODE_OWNERS = new WeakMap<object, Editor>();
const EDITOR_NODE_KEYS = new WeakMap<Editor, WeakMap<object, NodeKey>>();
const EDITOR_PROJECTION_NODE_KEYS = new WeakMap<
  Editor,
  WeakMap<object, Map<NonStoredProjectionLane, NodeKey>>
>();
const ACTIVE_SPEC_KEY_OVERLAY = new WeakMap<Editor, SpecNodeKeyOverlay>();
const NODE_KEY_SCOPES = new WeakMap<Editor, string>();
const NEXT_NODE_KEY = new WeakMap<Editor, number>();
let nextNodeKeyScope = 0;
let nextPreparedNodeKeyOrdinal = 0;

export const createSpecNodeKeyOverlay = (
  parent: SpecNodeKeyOverlay | null = null
): SpecNodeKeyOverlay => ({
  parent,
  projected: new Map(),
  projectedOverwrites: new Map(),
  stored: new Map(),
  storedOverwrites: new Set(),
});

const getActiveSpecNodeKeyOverlay = (
  editor: Editor
): SpecNodeKeyOverlay | null => ACTIVE_SPEC_KEY_OVERLAY.get(editor) ?? null;

export const hasActiveSpecNodeKeyOverlay = (editor: Editor): boolean =>
  ACTIVE_SPEC_KEY_OVERLAY.has(editor);

export const hasOverlayNodeKey = (
  node: object,
  editor: Editor,
  lane: ProjectionLane = 'stored'
): boolean => {
  const overlay = ACTIVE_SPEC_KEY_OVERLAY.get(editor) ?? null;

  if (!overlay) return false;
  if (lane !== 'stored') {
    if (getOverlayOwnNodeKey(overlay, node, lane) !== null) return true;
    if (EDITOR_PROJECTION_NODE_KEYS.get(editor)?.get(node)?.has(lane)) {
      return false;
    }
  }

  return getOverlayOwnNodeKey(overlay, node, 'stored') !== null;
};

export const setActiveSpecNodeKeyOverlay = (
  editor: Editor,
  overlay: SpecNodeKeyOverlay | null
) => {
  if (overlay) ACTIVE_SPEC_KEY_OVERLAY.set(editor, overlay);
  else ACTIVE_SPEC_KEY_OVERLAY.delete(editor);
};

export const withSpecNodeKeyOverlay = <T>(
  editor: Editor,
  overlay: SpecNodeKeyOverlay | null,
  fn: () => T
): T => {
  const previous = getActiveSpecNodeKeyOverlay(editor);

  setActiveSpecNodeKeyOverlay(editor, overlay);
  try {
    return fn();
  } finally {
    setActiveSpecNodeKeyOverlay(editor, previous);
  }
};

const getOverlayOwnNodeKey = (
  overlay: SpecNodeKeyOverlay | null,
  node: object,
  lane: ProjectionLane
): NodeKey | null => {
  for (let current = overlay; current; current = current.parent) {
    const found =
      lane === 'stored'
        ? current.stored.get(node)
        : current.projected.get(node)?.get(lane);

    if (found) return found;
  }

  return null;
};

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

export const adoptNodeKeyScope = (
  editor: Editor,
  scope: string,
  nextKeyId: number
): void => {
  NODE_KEY_SCOPES.set(editor, scope);
  const current = NEXT_NODE_KEY.get(editor) ?? 0;

  if (nextKeyId > current) {
    NEXT_NODE_KEY.set(editor, nextKeyId);
  } else if (!NEXT_NODE_KEY.has(editor)) {
    NEXT_NODE_KEY.set(editor, 0);
  }
};

export const allocateNodeKey = (editor: Editor): NodeKey => {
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

const getEditorNodeKeys = (editor: Editor) => {
  let nodeKeys = EDITOR_NODE_KEYS.get(editor);

  if (!nodeKeys) {
    nodeKeys = new WeakMap();
    EDITOR_NODE_KEYS.set(editor, nodeKeys);
  }

  return nodeKeys;
};

const getProjectionNodeKeys = (node: object, editor: Editor) => {
  let byNode = EDITOR_PROJECTION_NODE_KEYS.get(editor);

  if (!byNode) {
    byNode = new WeakMap();
    EDITOR_PROJECTION_NODE_KEYS.set(editor, byNode);
  }

  let byLane = byNode.get(node);

  if (!byLane) {
    byLane = new Map();
    byNode.set(node, byLane);
  }

  return byLane;
};

export const getOwnNodeKeyForLane = (
  node: object,
  editor: Editor,
  lane: ProjectionLane = 'stored'
): NodeKey | null => {
  const overlayKey = getOverlayOwnNodeKey(
    ACTIVE_SPEC_KEY_OVERLAY.get(editor) ?? null,
    node,
    lane
  );

  if (overlayKey) return overlayKey;

  return lane === 'stored'
    ? (EDITOR_NODE_KEYS.get(editor)?.get(node) ?? null)
    : (EDITOR_PROJECTION_NODE_KEYS.get(editor)?.get(node)?.get(lane) ?? null);
};

export const hasOtherProjectionLaneKey = (
  node: object,
  editor: Editor,
  lane: ProjectionLane
): boolean => {
  for (const other of NON_STORED_PROJECTION_LANES) {
    if (other === lane) continue;
    if (getOwnNodeKeyForLane(node, editor, other) !== null) return true;
  }

  return false;
};

export const getNodeKeyForNode = (
  node: object,
  editor: Editor,
  lane: ProjectionLane = 'stored'
): NodeKey | null => {
  if (lane !== 'stored') {
    const projected = getOwnNodeKeyForLane(node, editor, lane);

    if (projected) return projected;
  }

  return getOwnNodeKeyForLane(node, editor, 'stored');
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

// Reads any active spec overlay first, then mints stable base-node keys into the
// persistent map so `withContextsBelow` base-view reads see identical keys.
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

  const overlayExisting = getOverlayOwnNodeKey(
    ACTIVE_SPEC_KEY_OVERLAY.get(editor) ?? null,
    node,
    'stored'
  );

  if (overlayExisting) return overlayExisting;

  const editorNodeKeys = getEditorNodeKeys(editor);
  const existing = editorNodeKeys.get(node);

  if (existing) {
    NODE_OWNERS.set(node, editor);
    return existing;
  }

  const nodeKey = allocateNodeKey(editor);
  NODE_OWNERS.set(node, editor);
  editorNodeKeys.set(node, nodeKey);
  return nodeKey;
};

/**
 * Batch resolver for `getOrCreateNodeKey(node, editor, 'stored')` that hoists
 * editor-level WeakMap lookups and prefix formatting outside a tree walk.
 */
export const withStoredNodeKeyBatch = <T>(
  editor: Editor,
  run: (resolve: (node: object) => NodeKey) => T
): T => {
  const overlay = ACTIVE_SPEC_KEY_OVERLAY.get(editor) ?? null;

  if (overlay) {
    return run((node) => getOrCreateNodeKey(node, editor, 'stored'));
  }

  const editorNodeKeys = getEditorNodeKeys(editor);
  const prefix = getLiveNodeKeyPrefix(editor);
  const previousNext = NEXT_NODE_KEY.get(editor);
  const isFreshEditor = previousNext === undefined;
  let next = previousNext ?? 0;

  try {
    return run((node) => {
      if (!isFreshEditor) {
        const existing = editorNodeKeys.get(node);

        if (existing) {
          NODE_OWNERS.set(node, editor);
          return existing;
        }
      }

      const nodeKey = `${prefix}${next}` as NodeKey;

      next += 1;
      NODE_OWNERS.set(node, editor);
      editorNodeKeys.set(node, nodeKey);
      return nodeKey;
    });
  } finally {
    NEXT_NODE_KEY.set(editor, next);
  }
};

export const setNodeKey = (
  node: object,
  editor: Editor,
  nodeKey: NodeKey,
  lane: ProjectionLane = 'stored',
  overwrite = true
) => {
  if (
    nodeKey.startsWith('r') &&
    !nodeKey.startsWith(getLiveNodeKeyPrefix(editor))
  ) {
    throw new Error(
      'Cannot assign a node key owned by another editor runtime.'
    );
  }
  const overlay = ACTIVE_SPEC_KEY_OVERLAY.get(editor);

  if (overlay) {
    if (lane !== 'stored') {
      let byLane = overlay.projected.get(node);

      if (!byLane) {
        byLane = new Map();
        overlay.projected.set(node, byLane);
      }
      byLane.set(lane, nodeKey);
      if (overwrite) {
        let lanes = overlay.projectedOverwrites.get(node);

        if (!lanes) {
          lanes = new Set();
          overlay.projectedOverwrites.set(node, lanes);
        }
        lanes.add(lane);
      }
      advanceNextNodeKey(editor, nodeKey);
      return;
    }
    overlay.stored.set(node, nodeKey);
    if (overwrite) overlay.storedOverwrites.add(node);
    advanceNextNodeKey(editor, nodeKey);
    return;
  }
  if (lane !== 'stored') {
    getProjectionNodeKeys(node, editor).set(lane, nodeKey);
    advanceNextNodeKey(editor, nodeKey);
    return;
  }
  NODE_OWNERS.set(node, editor);
  getEditorNodeKeys(editor).set(node, nodeKey);
  if (!NEXT_NODE_KEY.has(editor)) {
    NEXT_NODE_KEY.set(editor, 0);
  }
  advanceNextNodeKey(editor, nodeKey);
};

export const bindNodeKeyOnce = (
  node: object,
  editor: Editor,
  nodeKey: NodeKey,
  lane: ProjectionLane = 'stored'
) => {
  const currentNodeKey = getOwnNodeKeyForLane(node, editor, lane);

  if (currentNodeKey === null) setNodeKey(node, editor, nodeKey, lane, false);

  return currentNodeKey === null || currentNodeKey === nodeKey;
};

export const promoteSpecNodeKeyOverlay = (
  editor: Editor,
  overlay: SpecNodeKeyOverlay
) => {
  for (const [node, nodeKey] of overlay.stored) {
    if (overlay.storedOverwrites.has(node)) {
      setNodeKey(node, editor, nodeKey, 'stored', true);
    } else {
      bindNodeKeyOnce(node, editor, nodeKey, 'stored');
    }
  }
  for (const [node, byLane] of overlay.projected) {
    const overwrites = overlay.projectedOverwrites.get(node);

    for (const [lane, nodeKey] of byLane) {
      if (overwrites?.has(lane)) {
        setNodeKey(node, editor, nodeKey, lane, true);
      } else {
        bindNodeKeyOnce(node, editor, nodeKey, lane);
      }
    }
  }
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

  setNodeKey(node, editor, nodeKey, lane, true);

  return nodeKey;
};

export const inheritNodeKey = (
  nextNode: object,
  previousNode: object,
  owner?: Editor,
  lane: ProjectionLane = 'stored',
  onRebind?: (previousKey: NodeKey, nextKey: NodeKey) => void
) => {
  const editor = owner ?? NODE_OWNERS.get(previousNode);
  const nodeKey = editor ? getNodeKeyForNode(previousNode, editor, lane) : null;

  if (!nodeKey || !editor) {
    return;
  }

  if (onRebind) {
    const existingKey = getNodeKeyForNode(nextNode, editor, lane);

    if (existingKey !== null && existingKey !== nodeKey) {
      onRebind(existingKey, nodeKey);
    }
  }

  setNodeKey(nextNode, editor, nodeKey, lane);
};

export const inheritNodeKeys = (
  nextNode: Descendant,
  previousNode: Descendant,
  editor: Editor,
  lane: ProjectionLane = 'stored',
  onRebind?: (previousKey: NodeKey, nextKey: NodeKey) => void
) => {
  inheritNodeKey(nextNode, previousNode, editor, lane, onRebind);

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
      inheritNodeKeys(nextChild, previousChild, editor, lane, onRebind);
    }
  }
};

const DEFERRED_NODE_KEYS = new WeakMap<
  Editor,
  Map<object, Map<string, { settle: () => unknown; steps: number }>>
>();
const DEFERRED_PROJECTION_KEYS = new WeakMap<
  Editor,
  Set<Readonly<{ ref: WeakRef<object>; settle: (document: object) => void }>>
>();
const REGISTERED_PROJECTION_DOCUMENTS = new WeakMap<
  Editor,
  WeakMap<object, Set<NonStoredProjectionLane>>
>();

const MAX_DEFERRED_NODE_KEY_STEPS = 32;

export const deferNodeKeys = (
  editor: Editor,
  draft: object,
  root: string,
  settle: () => unknown
) => {
  const overlay = getActiveSpecNodeKeyOverlay(editor);
  const runSettle = () => withSpecNodeKeyOverlay(editor, overlay, settle);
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
    roots.set(root, { settle: runSettle, steps });
    return;
  }
  roots.delete(root);
  runSettle();
};

export const deferProjectionNodeKeys = (
  editor: Editor,
  document: object,
  lane: NonStoredProjectionLane,
  settle: (document: object) => void
) => {
  let byDocument = REGISTERED_PROJECTION_DOCUMENTS.get(editor);

  if (!byDocument) {
    byDocument = new WeakMap();
    REGISTERED_PROJECTION_DOCUMENTS.set(editor, byDocument);
  }
  let lanes = byDocument.get(document);

  if (!lanes) {
    lanes = new Set();
    byDocument.set(document, lanes);
  }
  if (lanes.has(lane)) return;
  lanes.add(lane);

  let pending = DEFERRED_PROJECTION_KEYS.get(editor);

  if (!pending) {
    pending = new Set();
    DEFERRED_PROJECTION_KEYS.set(editor, pending);
  } else if (pending.size >= 32 && (pending.size & (pending.size - 1)) === 0) {
    for (const entry of pending) {
      if (entry.ref.deref() === undefined) pending.delete(entry);
    }
  }
  pending.add({ ref: new WeakRef(document), settle });
};

export const dropDeferredNodeKeys = (editor: Editor, draft: object) => {
  DEFERRED_NODE_KEYS.get(editor)?.delete(draft);
};

export const settleDeferredNodeKeys = (editor: Editor) => {
  const drafts = DEFERRED_NODE_KEYS.get(editor);
  const pending = [...(drafts?.values() ?? [])].flatMap((roots) => [
    ...roots.values(),
  ]);
  const projections = DEFERRED_PROJECTION_KEYS.get(editor);
  const pendingProjections = [...(projections ?? [])];

  drafts?.clear();
  projections?.clear();
  let settled = 0;

  for (const { settle } of pending) {
    settle();
    settled += 1;
  }
  for (const { ref, settle } of pendingProjections) {
    const document = ref.deref();

    if (!document) continue;
    withSpecNodeKeyOverlay(editor, null, () => settle(document));
    settled += 1;
  }

  return settled;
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

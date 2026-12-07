/** Constant synced block type used by the workspace synced block graph, projection, and voting engine. */
export const SYNCED_BLOCK_TYPE = 'synced_block' as const;

/** Constant synced component state type used by the workspace synced block graph, projection, and voting engine. */
export const SYNCED_COMPONENT_STATE_TYPE = 'synced_component_state' as const;

/** Constant synced root prefix used by the workspace synced block graph, projection, and voting engine. */
export const SYNCED_ROOT_PREFIX = 'synced:' as const;

/** Constant default max synced depth used by the workspace synced block graph, projection, and voting engine. */
export const DEFAULT_MAX_SYNCED_DEPTH = 2;

/** Constant hard max synced depth used by the workspace synced block graph, projection, and voting engine. */
export const HARD_MAX_SYNCED_DEPTH = 8;

/** Constant default max synced components used by the workspace synced block graph, projection, and voting engine. */
export const DEFAULT_MAX_SYNCED_COMPONENTS = 128;

/** Constant default max synced nodes used by the workspace synced block graph, projection, and voting engine. */
export const DEFAULT_MAX_SYNCED_NODES = 10_000;

/** Constant max voting options used by the workspace synced block graph, projection, and voting engine. */
export const MAX_VOTING_OPTIONS = 64;

/** Constant max voters per option used by the workspace synced block graph, projection, and voting engine. */
export const MAX_VOTERS_PER_OPTION = 512;

/** Constant max tracker items used by the workspace synced block graph, projection, and voting engine. */
export const MAX_TRACKER_ITEMS = 256;

/** Structured synced root key contract in the workspace synced block graph, projection, and voting engine. */
export type SyncedRootKey = `synced:${string}`;

/** Allowed synced component kind values ('portal' | 'status_tracker' | 'voting_table') in the workspace synced block graph, projection, and voting engine. */
export type SyncedComponentKind = 'portal' | 'status_tracker' | 'voting_table';

/** Allowed structured synced component kind values ('status_tracker' | 'voting_table') in the workspace synced block graph, projection, and voting engine. */
export type StructuredSyncedComponentKind = 'status_tracker' | 'voting_table';

/** Allowed voting mode values ('multi' | 'single') in the workspace synced block graph, projection, and voting engine. */
export type VotingMode = 'multi' | 'single';

/** Allowed status tracker status values ('blocked' | 'completed' | 'in_progress' | 'not_started') in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerStatus =
  | 'blocked'
  | 'completed'
  | 'in_progress'
  | 'not_started';

/** Structured voting table option contract in the workspace synced block graph, projection, and voting engine. */
export type VotingTableOption = Readonly<{
  cons?: string;
  id: string;
  label: string;
  owner?: string;
  pros?: string;
  votes: Readonly<Record<string, number>>;
}>;

/** Structured voting table data contract in the workspace synced block graph, projection, and voting engine. */
export type VotingTableData = Readonly<{
  closed: boolean;
  maxVotesPerActor: number;
  options: readonly VotingTableOption[];
  quorum: number;
  title: string;
  voteMode: VotingMode;
}>;

/** Structured status tracker item contract in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerItem = Readonly<{
  dueDate?: string;
  id: string;
  notes?: string;
  owner: string;
  status: StatusTrackerStatus;
  title: string;
}>;

/** Structured status tracker data contract in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerData = Readonly<{
  items: readonly StatusTrackerItem[];
  title: string;
}>;

/** Union of 2 synced component root state shapes in the workspace synced block graph, projection, and voting engine. */
export type SyncedComponentRootState =
  | Readonly<{
      componentData: VotingTableData;
      componentKind: 'voting_table';
    }>
  | Readonly<{
      componentData: StatusTrackerData;
      componentKind: 'status_tracker';
    }>;

/** Union of 7 vote mutation shapes in the workspace synced block graph, projection, and voting engine. */
export type VoteMutation =
  | Readonly<{
      actorId: string;
      optionId: string;
      type: 'toggle_vote';
    }>
  | Readonly<{
      actorId: string;
      optionId: string;
      type: 'set_vote';
      voted: boolean;
    }>
  | Readonly<{
      actorId: string;
      cons?: string;
      id: string;
      label: string;
      owner?: string;
      pros?: string;
      type: 'add_option';
    }>
  | Readonly<{
      actorId: string;
      canManageQuorum?: boolean;
      optionId: string;
      type: 'remove_option';
    }>
  | Readonly<{
      actorId: string;
      canManageQuorum?: boolean;
      closed: boolean;
      type: 'set_closed';
    }>
  | Readonly<{
      actorId: string;
      canManageQuorum?: boolean;
      quorum: number;
      type: 'set_quorum';
    }>
  | Readonly<{
      actorId: string;
      canManageQuorum?: boolean;
      title: string;
      type: 'set_title';
    }>;

/** Allowed vote mutation failure reason values ('duplicate-option-id' | 'invalid-actor' | 'invalid-option' | 'invalid-quorum' | 'invalid-title' (11 variants)) in the workspace synced block graph, projection, and voting engine. */
export type VoteMutationFailureReason =
  | 'duplicate-option-id'
  | 'invalid-actor'
  | 'invalid-option'
  | 'invalid-quorum'
  | 'invalid-title'
  | 'max-options-exceeded'
  | 'max-voters-exceeded'
  | 'quorum-management-denied'
  | 'unknown-option'
  | 'vote-limit-exceeded'
  | 'voting-closed';

/** Union of 2 vote mutation result shapes in the workspace synced block graph, projection, and voting engine. */
export type VoteMutationResult =
  | Readonly<{ data: VotingTableData; ok: true }>
  | Readonly<{ ok: false; reason: VoteMutationFailureReason }>;

/** Structured voting option summary contract in the workspace synced block graph, projection, and voting engine. */
export type VotingOptionSummary = Readonly<{
  count: number;
  id: string;
  label: string;
  voters: readonly string[];
}>;

/** Structured voting table summary contract in the workspace synced block graph, projection, and voting engine. */
export type VotingTableSummary = Readonly<{
  closed: boolean;
  leadingOptionIds: readonly string[];
  maxVotesPerActor: number;
  options: readonly VotingOptionSummary[];
  quorum: number;
  quorumReached: boolean;
  totalVotes: number;
  uniqueVoters: readonly string[];
  voteMode: VotingMode;
}>;

/** Structured voting transition options contract in the workspace synced block graph, projection, and voting engine. */
export type VotingTransitionOptions = Readonly<{
  canManageQuorum?: boolean;
}>;

/** Allowed voting transition failure reason values ('invalid-actor' | 'invalid-after-state' | 'other-actor-vote-modified' | 'quorum-management-denied' | 'vote-limit-exceeded' (6 variants)) in the workspace synced block graph, projection, and voting engine. */
export type VotingTransitionFailureReason =
  | 'invalid-actor'
  | 'invalid-after-state'
  | 'other-actor-vote-modified'
  | 'quorum-management-denied'
  | 'vote-limit-exceeded'
  | 'voting-closed';

/** Union of 2 voting transition validation result shapes in the workspace synced block graph, projection, and voting engine. */
export type VotingTransitionValidationResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; reason: VotingTransitionFailureReason }>;

/** Union of 5 status tracker mutation shapes in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerMutation =
  | Readonly<{
      dueDate?: string;
      id: string;
      notes?: string;
      owner: string;
      status?: StatusTrackerStatus;
      title: string;
      type: 'add_item';
    }>
  | Readonly<{
      dueDate?: string;
      id: string;
      notes?: string;
      owner?: string;
      status?: StatusTrackerStatus;
      title?: string;
      type: 'update_item';
    }>
  | Readonly<{
      id: string;
      type: 'cycle_status';
    }>
  | Readonly<{
      id: string;
      type: 'remove_item';
    }>
  | Readonly<{
      title: string;
      type: 'set_title';
    }>;

/** Allowed status tracker mutation failure reason values ('duplicate-item-id' | 'invalid-item' | 'invalid-title' | 'max-items-exceeded' | 'unknown-item') in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerMutationFailureReason =
  | 'duplicate-item-id'
  | 'invalid-item'
  | 'invalid-title'
  | 'max-items-exceeded'
  | 'unknown-item';

/** Union of 2 status tracker mutation result shapes in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerMutationResult =
  | Readonly<{ data: StatusTrackerData; ok: true }>
  | Readonly<{ ok: false; reason: StatusTrackerMutationFailureReason }>;

/** Structured status tracker summary contract in the workspace synced block graph, projection, and voting engine. */
export type StatusTrackerSummary = Readonly<{
  blockedCount: number;
  completedCount: number;
  completionPercent: number;
  counts: Readonly<Record<StatusTrackerStatus, number>>;
  inProgressCount: number;
  notStartedCount: number;
  totalItems: number;
}>;

/** Structured synced graph validation options contract in the workspace synced block graph, projection, and voting engine. */
export type SyncedGraphValidationOptions = Readonly<{
  maxComponents?: number;
  maxDepth?: number;
}>;

/** Union of 2 synced graph validation result shapes in the workspace synced block graph, projection, and voting engine. */
export type SyncedGraphValidationResult =
  | Readonly<{
      componentCount: number;
      maxObservedDepth: number;
      ok: true;
    }>
  | Readonly<{
      cyclePath?: readonly string[];
      depth?: number;
      invalidId?: string;
      maxComponents?: number;
      maxDepth?: number;
      ok: false;
      path?: readonly string[];
      reason:
        | 'cycle'
        | 'invalid-id'
        | 'max-components-exceeded'
        | 'max-depth-exceeded';
    }>;

/** Structured synced document like contract in the workspace synced block graph, projection, and voting engine. */
export type SyncedDocumentLike = Readonly<{
  children: readonly unknown[];
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

/** Structured flatten synced document options contract in the workspace synced block graph, projection, and voting engine. */
export type FlattenSyncedDocumentOptions = Readonly<{
  maxDepth?: number;
  maxTotalNodes?: number;
  paragraphType?: string;
  unavailableText?: string;
}>;

/** Structured flatten synced document result contract in the workspace synced block graph, projection, and voting engine. */
export type FlattenSyncedDocumentResult = Readonly<{
  children: ReadonlyArray<Record<string, unknown>>;
  cyclesDetected: readonly string[];
  depthExceeded: readonly string[];
  expandedCount: number;
  nodeLimitReached: boolean;
  roots?: Readonly<Record<string, readonly unknown[]>>;
  unavailableIds: readonly string[];
}>;

export const PROTOTYPE_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const SYNCED_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export const STATUS_ORDER: readonly StatusTrackerStatus[] = [
  'not_started',
  'in_progress',
  'blocked',
  'completed',
];

export const isPlainObject = (
  value: unknown
): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isSafeKey = (key: string): boolean =>
  key.length > 0 && key.length <= 128 && !PROTOTYPE_KEYS.has(key);

export const isValidActorId = (actorId: string): boolean =>
  isSafeKey(actorId) && actorId.trim() === actorId && !/\s/.test(actorId);

export const isValidStatus = (value: unknown): value is StatusTrackerStatus =>
  value === 'not_started' ||
  value === 'in_progress' ||
  value === 'blocked' ||
  value === 'completed';

export const clampInt = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.floor(value)));
};

export const createNullRecord = <V>(): Record<string, V> =>
  Object.create(null) as Record<string, V>;

export const cloneJsonValue = <T>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item)) as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (PROTOTYPE_KEYS.has(k)) continue;
      out[k] = cloneJsonValue(v);
    }
    return out as T;
  }
  return value;
};

/** Evaluates is valid synced id in the workspace synced block graph, projection, and voting engine. */
export function isValidSyncedId(id: string): boolean {
  if (typeof id !== 'string') return false;
  if (!SYNCED_ID_RE.test(id)) return false;
  if (PROTOTYPE_KEYS.has(id)) return false;
  if (id.includes(':')) return false;
  return true;
}

/** Evaluates to synced root key in the workspace synced block graph, projection, and voting engine. */
export function toSyncedRootKey(syncedId: string): SyncedRootKey {
  if (!isValidSyncedId(syncedId)) {
    throw new Error(
      `Invalid synced block id "${syncedId}": must match ${SYNCED_ID_RE.source} and contain no ":"`
    );
  }
  return `${SYNCED_ROOT_PREFIX}${syncedId}`;
}

/** Evaluates is synced root key in the workspace synced block graph, projection, and voting engine. */
export function isSyncedRootKey(rootKey: string): rootKey is SyncedRootKey {
  return parseSyncedRootKey(rootKey) !== null;
}

/** Evaluates parse synced root key in the workspace synced block graph, projection, and voting engine. */
export function parseSyncedRootKey(rootKey: string): string | null {
  if (typeof rootKey !== 'string') return null;
  if (!rootKey.startsWith(SYNCED_ROOT_PREFIX)) return null;
  const id = rootKey.slice(SYNCED_ROOT_PREFIX.length);
  if (!isValidSyncedId(id)) return null;
  return id;
}

const pushReverse = (stack: unknown[], items: readonly unknown[]): void => {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    stack.push(items[i]);
  }
};

export const readSyncedBlockIdFromNode = (
  node: Record<string, unknown>
): string | null => {
  if (node.type !== SYNCED_BLOCK_TYPE) return null;
  if (!isPlainObject(node.childRoots)) return null;
  const bodyKey = node.childRoots.body;
  return typeof bodyKey === 'string' ? parseSyncedRootKey(bodyKey) : null;
};

const collectIdsFromNodes = (
  nodes: readonly unknown[],
  ids: Set<string>
): void => {
  const stack: unknown[] = [];
  pushReverse(stack, nodes);

  while (stack.length > 0) {
    const current = stack.pop();
    if (!isPlainObject(current)) continue;

    const syncedId = readSyncedBlockIdFromNode(current);
    if (syncedId !== null) ids.add(syncedId);

    if (Array.isArray(current.children)) {
      pushReverse(stack, current.children);
    }
  }
};

export const unwrapDocumentTarget = (
  stored: unknown
): {
  children?: readonly unknown[];
  roots?: Readonly<Record<string, readonly unknown[]>>;
} | null => {
  if (Array.isArray(stored)) {
    return { children: stored };
  }
  if (!isPlainObject(stored)) return null;
  if (isPlainObject(stored.document)) {
    return {
      children: Array.isArray(stored.document.children)
        ? stored.document.children
        : undefined,
      roots: isPlainObject(stored.document.roots)
        ? (stored.document.roots as Readonly<
            Record<string, readonly unknown[]>
          >)
        : undefined,
    };
  }
  return {
    children: Array.isArray(stored.children) ? stored.children : undefined,
    roots: isPlainObject(stored.roots)
      ? (stored.roots as Readonly<Record<string, readonly unknown[]>>)
      : undefined,
  };
};

/** Evaluates extract synced block ids in the workspace synced block graph, projection, and voting engine. */
export function extractSyncedBlockIds(stored: unknown): string[] {
  const doc = unwrapDocumentTarget(stored);
  if (!doc) return [];

  const ids = new Set<string>();
  if (doc.children) {
    collectIdsFromNodes(doc.children, ids);
  }
  if (doc.roots) {
    for (const rootNodes of Object.values(doc.roots)) {
      if (Array.isArray(rootNodes)) {
        collectIdsFromNodes(rootNodes, ids);
      }
    }
  }
  return [...ids];
}

/** Evaluates extract synced edges in the workspace synced block graph, projection, and voting engine. */
export function extractSyncedEdges(stored: unknown): Record<string, string[]> {
  const doc = unwrapDocumentTarget(stored);
  const edges: Record<string, string[]> = {};
  if (!doc?.roots) return edges;

  for (const [rootKey, rootNodes] of Object.entries(doc.roots)) {
    const sourceId = parseSyncedRootKey(rootKey);
    if (sourceId === null || !Array.isArray(rootNodes)) continue;
    const refs = new Set<string>();
    collectIdsFromNodes(rootNodes, refs);
    edges[sourceId] = [...refs];
  }
  return edges;
}

/** Evaluates has synced roots in the workspace synced block graph, projection, and voting engine. */
export function hasSyncedRoots(persisted: unknown): boolean {
  const doc = unwrapDocumentTarget(persisted);
  if (!doc?.roots) return false;
  return Object.keys(doc.roots).some((key) =>
    key.startsWith(SYNCED_ROOT_PREFIX)
  );
}

/** Evaluates strip synced roots in the workspace synced block graph, projection, and voting engine. */
export function stripSyncedRoots<T>(persisted: T): T {
  if (!isPlainObject(persisted)) return persisted;

  const isEnvelope = isPlainObject(persisted.document);
  const targetDoc = isEnvelope
    ? (persisted.document as Record<string, unknown>)
    : persisted;
  const rawRoots = targetDoc.roots;
  if (!isPlainObject(rawRoots)) return persisted;

  const kept: Record<string, unknown> = {};
  let removed = false;
  let keptCount = 0;

  for (const [key, value] of Object.entries(rawRoots)) {
    if (key.startsWith(SYNCED_ROOT_PREFIX)) {
      removed = true;
    } else {
      kept[key] = value;
      keptCount += 1;
    }
  }

  if (!removed) return persisted;

  const { roots: _omitted, ...restDoc } = targetDoc;
  const nextDoc = keptCount > 0 ? { ...restDoc, roots: kept } : restDoc;

  if (isEnvelope) {
    return { ...persisted, document: nextDoc };
  }
  return nextDoc as T;
}

/** Evaluates inject synced roots in the workspace synced block graph, projection, and voting engine. */
export function injectSyncedRoots<T>(
  persisted: T,
  rows: ReadonlyMap<string, readonly unknown[]>
): T {
  if (!isPlainObject(persisted) || rows.size === 0) return persisted;

  const ids = extractSyncedBlockIds(persisted);
  if (ids.length === 0) return persisted;

  const isEnvelope = isPlainObject(persisted.document);
  const targetDoc = isEnvelope
    ? (persisted.document as Record<string, unknown>)
    : persisted;
  const existingRoots = isPlainObject(targetDoc.roots) ? targetDoc.roots : {};

  let injected: Record<string, unknown> | undefined;

  for (const id of ids) {
    const content = rows.get(id);
    if (content === undefined) continue;
    injected ??= { ...existingRoots };
    injected[toSyncedRootKey(id)] = content;
  }

  if (!injected) return persisted;

  const nextDoc = { ...targetDoc, roots: injected };
  if (isEnvelope) {
    return { ...persisted, document: nextDoc };
  }
  return nextDoc as T;
}

/** Evaluates extract synced subgraph in the workspace synced block graph, projection, and voting engine. */
export function extractSyncedSubgraph(
  edges: Readonly<Record<string, readonly string[]>>,
  rootComponentId: string
): Record<string, readonly string[]> {
  const reverse = new Map<string, string[]>();
  for (const [src, targets] of Object.entries(edges)) {
    if (!Array.isArray(targets)) continue;
    for (const dst of targets) {
      if (typeof dst !== 'string') continue;
      let parents = reverse.get(dst);
      if (!parents) {
        parents = [];
        reverse.set(dst, parents);
      }
      parents.push(src);
    }
  }

  const visited = new Set<string>();
  const queue: string[] = [rootComponentId];
  while (queue.length > 0) {
    const id = queue.shift();
    if (!id || visited.has(id)) continue;
    visited.add(id);
    const outgoing = Object.hasOwn(edges, id) ? edges[id] : undefined;
    if (Array.isArray(outgoing)) {
      for (const next of outgoing) {
        if (typeof next === 'string' && !visited.has(next)) {
          queue.push(next);
        }
      }
    }
    const incoming = reverse.get(id);
    if (incoming) {
      for (const prev of incoming) {
        if (!visited.has(prev)) queue.push(prev);
      }
    }
  }

  const subgraph = createNullRecord<readonly string[]>();
  for (const id of visited) {
    if (Object.hasOwn(edges, id) && edges[id] !== undefined) {
      subgraph[id] = edges[id];
    }
  }
  return subgraph;
}

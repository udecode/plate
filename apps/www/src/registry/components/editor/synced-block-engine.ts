export const SYNCED_BLOCK_TYPE = 'synced_block' as const;
export const SYNCED_COMPONENT_STATE_TYPE = 'synced_component_state' as const;
export const SYNCED_ROOT_PREFIX = 'synced:' as const;

export const DEFAULT_MAX_SYNCED_DEPTH = 2;
export const HARD_MAX_SYNCED_DEPTH = 8;
export const DEFAULT_MAX_SYNCED_COMPONENTS = 128;
export const DEFAULT_MAX_SYNCED_NODES = 10_000;
export const MAX_VOTING_OPTIONS = 64;
export const MAX_VOTERS_PER_OPTION = 512;
export const MAX_TRACKER_ITEMS = 256;

export type SyncedRootKey = `synced:${string}`;
export type SyncedComponentKind = 'portal' | 'status_tracker' | 'voting_table';
export type StructuredSyncedComponentKind = 'status_tracker' | 'voting_table';
export type VotingMode = 'multi' | 'single';
export type StatusTrackerStatus =
  | 'blocked'
  | 'completed'
  | 'in_progress'
  | 'not_started';

export type VotingTableOption = Readonly<{
  cons?: string;
  id: string;
  label: string;
  owner?: string;
  pros?: string;
  votes: Readonly<Record<string, number>>;
}>;

export type VotingTableData = Readonly<{
  closed: boolean;
  maxVotesPerActor: number;
  options: readonly VotingTableOption[];
  quorum: number;
  title: string;
  voteMode: VotingMode;
}>;

export type StatusTrackerItem = Readonly<{
  dueDate?: string;
  id: string;
  notes?: string;
  owner: string;
  status: StatusTrackerStatus;
  title: string;
}>;

export type StatusTrackerData = Readonly<{
  items: readonly StatusTrackerItem[];
  title: string;
}>;

export type SyncedComponentRootState =
  | Readonly<{
      componentData: VotingTableData;
      componentKind: 'voting_table';
    }>
  | Readonly<{
      componentData: StatusTrackerData;
      componentKind: 'status_tracker';
    }>;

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

export type VoteMutationResult =
  | Readonly<{ data: VotingTableData; ok: true }>
  | Readonly<{ ok: false; reason: VoteMutationFailureReason }>;

export type VotingOptionSummary = Readonly<{
  count: number;
  id: string;
  label: string;
  voters: readonly string[];
}>;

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

export type VotingTransitionOptions = Readonly<{
  canManageQuorum?: boolean;
}>;

export type VotingTransitionFailureReason =
  | 'invalid-actor'
  | 'invalid-after-state'
  | 'other-actor-vote-modified'
  | 'quorum-management-denied'
  | 'vote-limit-exceeded'
  | 'voting-closed';

export type VotingTransitionValidationResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; reason: VotingTransitionFailureReason }>;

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

export type StatusTrackerMutationFailureReason =
  | 'duplicate-item-id'
  | 'invalid-item'
  | 'invalid-title'
  | 'max-items-exceeded'
  | 'unknown-item';

export type StatusTrackerMutationResult =
  | Readonly<{ data: StatusTrackerData; ok: true }>
  | Readonly<{ ok: false; reason: StatusTrackerMutationFailureReason }>;

export type StatusTrackerSummary = Readonly<{
  blockedCount: number;
  completedCount: number;
  completionPercent: number;
  counts: Readonly<Record<StatusTrackerStatus, number>>;
  inProgressCount: number;
  notStartedCount: number;
  totalItems: number;
}>;

export type SyncedGraphValidationOptions = Readonly<{
  maxComponents?: number;
  maxDepth?: number;
}>;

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

export type SyncedDocumentLike = Readonly<{
  children: readonly unknown[];
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

export type FlattenSyncedDocumentOptions = Readonly<{
  maxDepth?: number;
  maxTotalNodes?: number;
  paragraphType?: string;
  unavailableText?: string;
}>;

export type FlattenSyncedDocumentResult = Readonly<{
  children: ReadonlyArray<Record<string, unknown>>;
  cyclesDetected: readonly string[];
  depthExceeded: readonly string[];
  expandedCount: number;
  nodeLimitReached: boolean;
  roots?: Readonly<Record<string, readonly unknown[]>>;
  unavailableIds: readonly string[];
}>;

const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SYNCED_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STATUS_ORDER: readonly StatusTrackerStatus[] = [
  'not_started',
  'in_progress',
  'blocked',
  'completed',
];

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isSafeKey = (key: string): boolean =>
  key.length > 0 && key.length <= 128 && !PROTOTYPE_KEYS.has(key);

const isValidActorId = (actorId: string): boolean =>
  isSafeKey(actorId) && actorId.trim() === actorId && !/\s/.test(actorId);

const isValidStatus = (value: unknown): value is StatusTrackerStatus =>
  value === 'not_started' ||
  value === 'in_progress' ||
  value === 'blocked' ||
  value === 'completed';

const clampInt = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.floor(value)));
};

const createNullRecord = <V>(): Record<string, V> =>
  Object.create(null) as Record<string, V>;

const cloneJsonValue = <T>(value: T): T => {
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

export function isValidSyncedId(id: string): boolean {
  if (typeof id !== 'string') return false;
  if (!SYNCED_ID_RE.test(id)) return false;
  if (PROTOTYPE_KEYS.has(id)) return false;
  if (id.includes(':')) return false;
  return true;
}

export function toSyncedRootKey(syncedId: string): SyncedRootKey {
  if (!isValidSyncedId(syncedId)) {
    throw new Error(
      `Invalid synced block id "${syncedId}": must match ${SYNCED_ID_RE.source} and contain no ":"`
    );
  }
  return `${SYNCED_ROOT_PREFIX}${syncedId}`;
}

export function isSyncedRootKey(rootKey: string): rootKey is SyncedRootKey {
  return parseSyncedRootKey(rootKey) !== null;
}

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

const readSyncedBlockIdFromNode = (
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

const unwrapDocumentTarget = (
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

export function hasSyncedRoots(persisted: unknown): boolean {
  const doc = unwrapDocumentTarget(persisted);
  if (!doc?.roots) return false;
  return Object.keys(doc.roots).some((key) =>
    key.startsWith(SYNCED_ROOT_PREFIX)
  );
}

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

export function validateSyncedGraph(
  edges: Readonly<Record<string, readonly string[]>>,
  options?: SyncedGraphValidationOptions
): SyncedGraphValidationResult {
  const maxDepth = clampInt(
    options?.maxDepth ?? DEFAULT_MAX_SYNCED_DEPTH,
    0,
    HARD_MAX_SYNCED_DEPTH
  );
  const maxComponents = clampInt(
    options?.maxComponents ?? DEFAULT_MAX_SYNCED_COMPONENTS,
    1,
    4096
  );

  const normalized = createNullRecord<readonly string[]>();
  const allNodes = new Set<string>();

  for (const [rawFrom, rawTargets] of Object.entries(edges)) {
    if (!isValidSyncedId(rawFrom)) {
      return { invalidId: rawFrom, ok: false, reason: 'invalid-id' };
    }
    allNodes.add(rawFrom);
    if (!Array.isArray(rawTargets)) {
      return { invalidId: rawFrom, ok: false, reason: 'invalid-id' };
    }
    const deduped: string[] = [];
    const seenTargets = new Set<string>();
    for (const rawTo of rawTargets) {
      if (typeof rawTo !== 'string' || !isValidSyncedId(rawTo)) {
        return {
          invalidId: String(rawTo),
          ok: false,
          reason: 'invalid-id',
        };
      }
      allNodes.add(rawTo);
      if (!seenTargets.has(rawTo)) {
        seenTargets.add(rawTo);
        deduped.push(rawTo);
      }
    }
    normalized[rawFrom] = deduped;
  }

  if (allNodes.size > maxComponents) {
    return {
      maxComponents,
      ok: false,
      reason: 'max-components-exceeded',
    };
  }

  const state = createNullRecord<'done' | 'visiting'>();
  const memoDepth = createNullRecord<number>();
  const memoPath = createNullRecord<readonly string[]>();
  const activeStack: string[] = [];
  let maxObservedDepth = 0;

  const dfs = (
    node: string
  ):
    | { depth: number; ok: true; path: readonly string[] }
    | {
        cyclePath?: readonly string[];
        depth?: number;
        ok: false;
        path?: readonly string[];
        reason: 'cycle' | 'max-depth-exceeded';
      } => {
    const current = state[node];
    if (current === 'visiting') {
      const cycleStart = activeStack.indexOf(node);
      const cyclePath = [...activeStack.slice(Math.max(0, cycleStart)), node];
      return { cyclePath, ok: false, reason: 'cycle' };
    }
    if (current === 'done') {
      return {
        depth: memoDepth[node] ?? 0,
        ok: true,
        path: memoPath[node] ?? [node],
      };
    }

    state[node] = 'visiting';
    activeStack.push(node);

    let deepest = 0;
    let deepestPath: readonly string[] = [node];
    const children = normalized[node] ?? [];

    for (const child of children) {
      const res = dfs(child);
      if (!res.ok) return res;
      const candidateDepth = res.depth + 1;
      if (candidateDepth > deepest) {
        deepest = candidateDepth;
        deepestPath = [node, ...res.path];
      }
      if (candidateDepth > maxDepth) {
        return {
          depth: candidateDepth,
          ok: false,
          path: [node, ...res.path],
          reason: 'max-depth-exceeded',
        };
      }
    }

    activeStack.pop();
    state[node] = 'done';
    memoDepth[node] = deepest;
    memoPath[node] = deepestPath;
    if (deepest > maxObservedDepth) {
      maxObservedDepth = deepest;
    }
    return { depth: deepest, ok: true, path: deepestPath };
  };

  for (const node of allNodes) {
    const res = dfs(node);
    if (!res.ok) {
      return res.reason === 'cycle'
        ? { cyclePath: res.cyclePath, ok: false, reason: 'cycle' }
        : {
            depth: res.depth,
            maxDepth,
            ok: false,
            path: res.path,
            reason: 'max-depth-exceeded',
          };
    }
  }

  return {
    componentCount: allNodes.size,
    maxObservedDepth,
    ok: true,
  };
}

export function isVotingTableData(value: unknown): value is VotingTableData {
  if (!isPlainObject(value)) return false;
  if (typeof value.title !== 'string' || value.title.length > 200) return false;
  if (value.voteMode !== 'single' && value.voteMode !== 'multi') return false;
  if (typeof value.closed !== 'boolean') return false;
  if (
    typeof value.quorum !== 'number' ||
    !Number.isInteger(value.quorum) ||
    value.quorum < 1 ||
    value.quorum > 10_000
  ) {
    return false;
  }
  if (
    typeof value.maxVotesPerActor !== 'number' ||
    !Number.isInteger(value.maxVotesPerActor) ||
    value.maxVotesPerActor < 1 ||
    value.maxVotesPerActor > MAX_VOTING_OPTIONS
  ) {
    return false;
  }
  if (value.voteMode === 'single' && value.maxVotesPerActor !== 1) return false;
  if (
    !Array.isArray(value.options) ||
    value.options.length > MAX_VOTING_OPTIONS
  ) {
    return false;
  }

  const optionIds = new Set<string>();
  const actorTotals = createNullRecord<number>();

  for (const opt of value.options) {
    if (!isPlainObject(opt)) return false;
    if (typeof opt.id !== 'string' || !ENTITY_ID_RE.test(opt.id)) return false;
    if (PROTOTYPE_KEYS.has(opt.id) || optionIds.has(opt.id)) return false;
    optionIds.add(opt.id);

    if (
      typeof opt.label !== 'string' ||
      opt.label.trim().length === 0 ||
      opt.label.length > 240
    ) {
      return false;
    }
    if (
      opt.pros !== undefined &&
      (typeof opt.pros !== 'string' || opt.pros.length > 500)
    ) {
      return false;
    }
    if (
      opt.cons !== undefined &&
      (typeof opt.cons !== 'string' || opt.cons.length > 500)
    ) {
      return false;
    }
    if (
      opt.owner !== undefined &&
      (typeof opt.owner !== 'string' || opt.owner.length > 120)
    ) {
      return false;
    }
    if (!isPlainObject(opt.votes)) return false;

    const entries = Object.entries(opt.votes);
    if (entries.length > MAX_VOTERS_PER_OPTION) return false;

    for (const [actorId, count] of entries) {
      if (!isValidActorId(actorId)) return false;
      if (count !== 1) return false;
      const nextTotal = (actorTotals[actorId] ?? 0) + 1;
      if (nextTotal > value.maxVotesPerActor) return false;
      actorTotals[actorId] = nextTotal;
    }
  }

  return true;
}

export function createVotingTableData(input?: {
  closed?: boolean;
  maxVotesPerActor?: number;
  options?: ReadonlyArray<{
    cons?: string;
    id: string;
    label: string;
    owner?: string;
    pros?: string;
    votes?: Readonly<Record<string, number>>;
  }>;
  quorum?: number;
  title?: string;
  voteMode?: VotingMode;
}): VotingTableData {
  const voteMode: VotingMode = input?.voteMode ?? 'single';
  const maxVotesPerActor =
    voteMode === 'single'
      ? 1
      : clampInt(input?.maxVotesPerActor ?? 2, 1, MAX_VOTING_OPTIONS);
  const quorum = clampInt(input?.quorum ?? 3, 1, 10_000);
  const options: VotingTableOption[] = (input?.options ?? []).map((opt) => {
    const votes: Record<string, number> = {};
    if (opt.votes) {
      for (const [actorId, count] of Object.entries(opt.votes)) {
        if (isValidActorId(actorId) && count === 1) {
          votes[actorId] = 1;
        }
      }
    }
    return {
      ...(opt.cons !== undefined ? { cons: opt.cons } : {}),
      id: opt.id,
      label: opt.label,
      ...(opt.owner !== undefined ? { owner: opt.owner } : {}),
      ...(opt.pros !== undefined ? { pros: opt.pros } : {}),
      votes,
    };
  });

  return {
    closed: input?.closed ?? false,
    maxVotesPerActor,
    options,
    quorum,
    title: input?.title ?? 'Decision Vote',
    voteMode,
  };
}

const countActorVotes = (data: VotingTableData, actorId: string): number => {
  let count = 0;
  for (const option of data.options) {
    if (option.votes[actorId] === 1) count += 1;
  }
  return count;
};

export function applyVoteMutation(
  data: VotingTableData,
  mutation: VoteMutation
): VoteMutationResult {
  if (!isValidActorId(mutation.actorId)) {
    return { ok: false, reason: 'invalid-actor' };
  }

  switch (mutation.type) {
    case 'set_title': {
      if (data.closed) return { ok: false, reason: 'voting-closed' };
      if (mutation.canManageQuorum !== true) {
        return { ok: false, reason: 'quorum-management-denied' };
      }
      if (typeof mutation.title !== 'string') {
        return { ok: false, reason: 'invalid-title' };
      }
      const title = mutation.title.trim();
      if (title.length === 0 || title.length > 200) {
        return { ok: false, reason: 'invalid-title' };
      }
      return { data: { ...data, title }, ok: true };
    }

    case 'set_closed': {
      if (mutation.canManageQuorum !== true) {
        return { ok: false, reason: 'quorum-management-denied' };
      }
      if (typeof mutation.closed !== 'boolean') {
        return { ok: false, reason: 'invalid-option' };
      }
      return { data: { ...data, closed: mutation.closed }, ok: true };
    }

    case 'set_quorum': {
      if (data.closed) return { ok: false, reason: 'voting-closed' };
      if (mutation.canManageQuorum !== true) {
        return { ok: false, reason: 'quorum-management-denied' };
      }
      if (
        !Number.isInteger(mutation.quorum) ||
        mutation.quorum < 1 ||
        mutation.quorum > 10_000
      ) {
        return { ok: false, reason: 'invalid-quorum' };
      }
      return { data: { ...data, quorum: mutation.quorum }, ok: true };
    }

    case 'add_option': {
      if (data.closed) return { ok: false, reason: 'voting-closed' };
      if (data.options.length >= MAX_VOTING_OPTIONS) {
        return { ok: false, reason: 'max-options-exceeded' };
      }
      if (
        typeof mutation.id !== 'string' ||
        typeof mutation.label !== 'string' ||
        (mutation.cons !== undefined && typeof mutation.cons !== 'string') ||
        (mutation.owner !== undefined && typeof mutation.owner !== 'string') ||
        (mutation.pros !== undefined && typeof mutation.pros !== 'string')
      ) {
        return { ok: false, reason: 'invalid-option' };
      }
      const label = mutation.label.trim();
      if (
        !ENTITY_ID_RE.test(mutation.id) ||
        PROTOTYPE_KEYS.has(mutation.id) ||
        label.length === 0 ||
        label.length > 240
      ) {
        return { ok: false, reason: 'invalid-option' };
      }
      if (data.options.some((opt) => opt.id === mutation.id)) {
        return { ok: false, reason: 'duplicate-option-id' };
      }
      const nextOption: VotingTableOption = {
        ...(mutation.cons !== undefined
          ? { cons: mutation.cons.slice(0, 500) }
          : {}),
        id: mutation.id,
        label,
        ...(mutation.owner !== undefined
          ? { owner: mutation.owner.slice(0, 120) }
          : {}),
        ...(mutation.pros !== undefined
          ? { pros: mutation.pros.slice(0, 500) }
          : {}),
        votes: {},
      };
      return {
        data: { ...data, options: [...data.options, nextOption] },
        ok: true,
      };
    }

    case 'remove_option': {
      if (data.closed) return { ok: false, reason: 'voting-closed' };
      if (mutation.canManageQuorum !== true) {
        return { ok: false, reason: 'quorum-management-denied' };
      }
      if (
        typeof mutation.optionId !== 'string' ||
        !data.options.some((opt) => opt.id === mutation.optionId)
      ) {
        return { ok: false, reason: 'unknown-option' };
      }
      return {
        data: {
          ...data,
          options: data.options.filter((opt) => opt.id !== mutation.optionId),
        },
        ok: true,
      };
    }

    case 'toggle_vote':
    case 'set_vote': {
      if (data.closed) return { ok: false, reason: 'voting-closed' };
      if (
        typeof mutation.optionId !== 'string' ||
        (mutation.type === 'set_vote' && typeof mutation.voted !== 'boolean')
      ) {
        return { ok: false, reason: 'invalid-option' };
      }

      const targetIndex = data.options.findIndex(
        (opt) => opt.id === mutation.optionId
      );
      if (targetIndex === -1) {
        return { ok: false, reason: 'unknown-option' };
      }

      const targetOption = data.options[targetIndex];
      if (!targetOption) {
        return { ok: false, reason: 'unknown-option' };
      }
      const hasVoted = targetOption.votes[mutation.actorId] === 1;
      const desired =
        mutation.type === 'toggle_vote' ? !hasVoted : mutation.voted;

      if (desired === hasVoted) {
        return { data, ok: true };
      }

      if (!desired) {
        const nextVotes: Record<string, number> = {};
        for (const [k, v] of Object.entries(targetOption.votes)) {
          if (k !== mutation.actorId) nextVotes[k] = v;
        }
        const nextOptions = data.options.map((opt, idx) =>
          idx === targetIndex ? { ...opt, votes: nextVotes } : opt
        );
        return { data: { ...data, options: nextOptions }, ok: true };
      }

      if (Object.keys(targetOption.votes).length >= MAX_VOTERS_PER_OPTION) {
        return { ok: false, reason: 'max-voters-exceeded' };
      }

      const currentTotal = countActorVotes(data, mutation.actorId);
      if (data.voteMode === 'single') {
        if (mutation.type === 'set_vote' && currentTotal >= 1) {
          return { ok: false, reason: 'vote-limit-exceeded' };
        }
        // In single-vote toggle mode, switching moves the actor's one vote cleanly.
        const nextOptions = data.options.map((opt, idx) => {
          if (idx === targetIndex) {
            return {
              ...opt,
              votes: { ...opt.votes, [mutation.actorId]: 1 },
            };
          }
          if (opt.votes[mutation.actorId] === 1) {
            const stripped: Record<string, number> = {};
            for (const [k, v] of Object.entries(opt.votes)) {
              if (k !== mutation.actorId) stripped[k] = v;
            }
            return { ...opt, votes: stripped };
          }
          return opt;
        });
        return { data: { ...data, options: nextOptions }, ok: true };
      }

      if (currentTotal + 1 > data.maxVotesPerActor) {
        return { ok: false, reason: 'vote-limit-exceeded' };
      }

      const nextOptions = data.options.map((opt, idx) =>
        idx === targetIndex
          ? { ...opt, votes: { ...opt.votes, [mutation.actorId]: 1 } }
          : opt
      );
      return { data: { ...data, options: nextOptions }, ok: true };
    }

    default: {
      return { ok: false, reason: 'invalid-option' };
    }
  }
}

export function summarizeVotingTable(
  data: VotingTableData
): VotingTableSummary {
  const uniqueSet = new Set<string>();
  let totalVotes = 0;
  let maxCount = 0;

  const options: VotingOptionSummary[] = data.options.map((opt) => {
    const voters = Object.keys(opt.votes)
      .filter((actorId) => opt.votes[actorId] === 1)
      .sort();
    for (const voter of voters) uniqueSet.add(voter);
    totalVotes += voters.length;
    if (voters.length > maxCount) maxCount = voters.length;
    return {
      count: voters.length,
      id: opt.id,
      label: opt.label,
      voters,
    };
  });

  const uniqueVoters = [...uniqueSet].sort();
  const leadingOptionIds =
    maxCount > 0
      ? options.filter((opt) => opt.count === maxCount).map((opt) => opt.id)
      : [];

  return {
    closed: data.closed,
    leadingOptionIds,
    maxVotesPerActor: data.maxVotesPerActor,
    options,
    quorum: data.quorum,
    quorumReached: uniqueVoters.length >= data.quorum,
    totalVotes,
    uniqueVoters,
    voteMode: data.voteMode,
  };
}

export function validateVotingTableTransition(
  before: VotingTableData | null,
  after: VotingTableData,
  actor: string,
  options?: VotingTransitionOptions
): VotingTransitionValidationResult {
  if (!isValidActorId(actor)) {
    return { ok: false, reason: 'invalid-actor' };
  }
  if (!isVotingTableData(after)) {
    return { ok: false, reason: 'invalid-after-state' };
  }

  const canManageQuorum = options?.canManageQuorum ?? false;

  if (before === null) {
    if (after.closed && !canManageQuorum) {
      return { ok: false, reason: 'quorum-management-denied' };
    }
    for (const opt of after.options) {
      for (const voter of Object.keys(opt.votes)) {
        if (voter !== actor) {
          return { ok: false, reason: 'other-actor-vote-modified' };
        }
      }
    }
    if (countActorVotes(after, actor) > after.maxVotesPerActor) {
      return { ok: false, reason: 'vote-limit-exceeded' };
    }
    return { ok: true };
  }

  const nonCloseMetaChanged =
    before.title !== after.title ||
    before.quorum !== after.quorum ||
    before.voteMode !== after.voteMode ||
    before.maxVotesPerActor !== after.maxVotesPerActor;
  const metaChanged = nonCloseMetaChanged || before.closed !== after.closed;

  if (metaChanged && !canManageQuorum) {
    return { ok: false, reason: 'quorum-management-denied' };
  }

  const beforeMap = new Map<string, VotingTableOption>();
  for (const opt of before.options) beforeMap.set(opt.id, opt);

  const afterMap = new Map<string, VotingTableOption>();
  for (const opt of after.options) afterMap.set(opt.id, opt);

  let votesChanged = false;
  let optionsMutated = false;
  for (const [id] of beforeMap) {
    if (!afterMap.has(id)) {
      optionsMutated = true;
      if (!canManageQuorum) {
        return { ok: false, reason: 'quorum-management-denied' };
      }
    }
  }

  for (const [id, afterOpt] of afterMap) {
    const beforeOpt = beforeMap.get(id);
    if (!beforeOpt) {
      optionsMutated = true;
    } else if (
      beforeOpt.label !== afterOpt.label ||
      beforeOpt.pros !== afterOpt.pros ||
      beforeOpt.cons !== afterOpt.cons ||
      beforeOpt.owner !== afterOpt.owner
    ) {
      optionsMutated = true;
      if (!canManageQuorum) {
        return { ok: false, reason: 'quorum-management-denied' };
      }
    }
    const beforeVotes = beforeOpt?.votes ?? {};
    const afterVotes = afterOpt.votes;
    const allVoters = new Set([
      ...Object.keys(beforeVotes),
      ...Object.keys(afterVotes),
    ]);
    for (const voter of allVoters) {
      const prev = beforeVotes[voter] ?? 0;
      const next = afterVotes[voter] ?? 0;
      if (prev !== next) {
        votesChanged = true;
        if (voter !== actor) {
          return { ok: false, reason: 'other-actor-vote-modified' };
        }
      }
    }
  }

  // While a voting table is closed, reject votes, option changes, and title/config
  // edits for everyone (including quorum managers) until it is reopened first.
  if (
    before.closed &&
    after.closed &&
    (votesChanged || optionsMutated || nonCloseMetaChanged)
  ) {
    return { ok: false, reason: 'voting-closed' };
  }

  if (countActorVotes(after, actor) > after.maxVotesPerActor) {
    return { ok: false, reason: 'vote-limit-exceeded' };
  }

  return { ok: true };
}

export function isStatusTrackerData(
  value: unknown
): value is StatusTrackerData {
  if (!isPlainObject(value)) return false;
  if (typeof value.title !== 'string' || value.title.length > 200) return false;
  if (!Array.isArray(value.items) || value.items.length > MAX_TRACKER_ITEMS) {
    return false;
  }
  const seen = new Set<string>();
  for (const item of value.items) {
    if (!isPlainObject(item)) return false;
    if (
      typeof item.id !== 'string' ||
      !ENTITY_ID_RE.test(item.id) ||
      PROTOTYPE_KEYS.has(item.id) ||
      seen.has(item.id)
    ) {
      return false;
    }
    seen.add(item.id);
    if (
      typeof item.title !== 'string' ||
      item.title.trim().length === 0 ||
      item.title.length > 240
    ) {
      return false;
    }
    if (typeof item.owner !== 'string' || item.owner.length > 120) return false;
    if (!isValidStatus(item.status)) return false;
    if (
      item.dueDate !== undefined &&
      (typeof item.dueDate !== 'string' || item.dueDate.length > 64)
    ) {
      return false;
    }
    if (
      item.notes !== undefined &&
      (typeof item.notes !== 'string' || item.notes.length > 500)
    ) {
      return false;
    }
  }
  return true;
}

export function createStatusTrackerData(input?: {
  items?: readonly StatusTrackerItem[];
  title?: string;
}): StatusTrackerData {
  return {
    items: (input?.items ?? []).map((item) => ({
      ...(item.dueDate !== undefined ? { dueDate: item.dueDate } : {}),
      id: item.id,
      ...(item.notes !== undefined ? { notes: item.notes } : {}),
      owner: item.owner,
      status: item.status,
      title: item.title,
    })),
    title: input?.title ?? 'Status Tracker',
  };
}

export function applyStatusTrackerMutation(
  data: StatusTrackerData,
  mutation: StatusTrackerMutation
): StatusTrackerMutationResult {
  switch (mutation.type) {
    case 'set_title': {
      if (typeof mutation.title !== 'string') {
        return { ok: false, reason: 'invalid-title' };
      }
      const title = mutation.title.trim();
      if (title.length === 0 || title.length > 200) {
        return { ok: false, reason: 'invalid-title' };
      }
      return { data: { ...data, title }, ok: true };
    }

    case 'add_item': {
      if (data.items.length >= MAX_TRACKER_ITEMS) {
        return { ok: false, reason: 'max-items-exceeded' };
      }
      if (
        typeof mutation.id !== 'string' ||
        typeof mutation.title !== 'string' ||
        typeof mutation.owner !== 'string' ||
        (mutation.dueDate !== undefined &&
          typeof mutation.dueDate !== 'string') ||
        (mutation.notes !== undefined && typeof mutation.notes !== 'string')
      ) {
        return { ok: false, reason: 'invalid-item' };
      }
      const title = mutation.title.trim();
      const status = mutation.status ?? 'not_started';
      if (
        !ENTITY_ID_RE.test(mutation.id) ||
        PROTOTYPE_KEYS.has(mutation.id) ||
        title.length === 0 ||
        title.length > 240 ||
        !isValidStatus(status)
      ) {
        return { ok: false, reason: 'invalid-item' };
      }
      if (data.items.some((item) => item.id === mutation.id)) {
        return { ok: false, reason: 'duplicate-item-id' };
      }
      const nextItem: StatusTrackerItem = {
        ...(mutation.dueDate !== undefined
          ? { dueDate: mutation.dueDate.slice(0, 64) }
          : {}),
        id: mutation.id,
        ...(mutation.notes !== undefined
          ? { notes: mutation.notes.slice(0, 500) }
          : {}),
        owner: mutation.owner.slice(0, 120),
        status,
        title,
      };
      return { data: { ...data, items: [...data.items, nextItem] }, ok: true };
    }

    case 'update_item': {
      if (
        typeof mutation.id !== 'string' ||
        (mutation.title !== undefined && typeof mutation.title !== 'string') ||
        (mutation.owner !== undefined && typeof mutation.owner !== 'string') ||
        (mutation.dueDate !== undefined &&
          typeof mutation.dueDate !== 'string') ||
        (mutation.notes !== undefined && typeof mutation.notes !== 'string')
      ) {
        return { ok: false, reason: 'invalid-item' };
      }
      const idx = data.items.findIndex((item) => item.id === mutation.id);
      const current = idx === -1 ? undefined : data.items[idx];
      if (!current) return { ok: false, reason: 'unknown-item' };
      const nextTitle =
        mutation.title !== undefined ? mutation.title.trim() : current.title;
      const nextStatus = mutation.status ?? current.status;
      if (
        nextTitle.length === 0 ||
        nextTitle.length > 240 ||
        !isValidStatus(nextStatus)
      ) {
        return { ok: false, reason: 'invalid-item' };
      }
      const updated: StatusTrackerItem = {
        ...current,
        ...(mutation.dueDate !== undefined
          ? { dueDate: mutation.dueDate.slice(0, 64) }
          : {}),
        ...(mutation.notes !== undefined
          ? { notes: mutation.notes.slice(0, 500) }
          : {}),
        owner:
          mutation.owner !== undefined
            ? mutation.owner.slice(0, 120)
            : current.owner,
        status: nextStatus,
        title: nextTitle,
      };
      return {
        data: {
          ...data,
          items: data.items.map((item, i) => (i === idx ? updated : item)),
        },
        ok: true,
      };
    }

    case 'cycle_status': {
      const idx = data.items.findIndex((item) => item.id === mutation.id);
      const current = idx === -1 ? undefined : data.items[idx];
      if (!current) return { ok: false, reason: 'unknown-item' };
      const nextIndex =
        (STATUS_ORDER.indexOf(current.status) + 1) % STATUS_ORDER.length;
      const nextStatus = STATUS_ORDER[nextIndex] ?? 'not_started';
      return {
        data: {
          ...data,
          items: data.items.map((item, i) =>
            i === idx ? { ...item, status: nextStatus } : item
          ),
        },
        ok: true,
      };
    }

    case 'remove_item': {
      if (!data.items.some((item) => item.id === mutation.id)) {
        return { ok: false, reason: 'unknown-item' };
      }
      return {
        data: {
          ...data,
          items: data.items.filter((item) => item.id !== mutation.id),
        },
        ok: true,
      };
    }

    default: {
      return { ok: false, reason: 'invalid-item' };
    }
  }
}

export function summarizeStatusTracker(
  data: StatusTrackerData
): StatusTrackerSummary {
  const counts: Record<StatusTrackerStatus, number> = {
    blocked: 0,
    completed: 0,
    in_progress: 0,
    not_started: 0,
  };
  for (const item of data.items) {
    counts[item.status] += 1;
  }
  const totalItems = data.items.length;
  const completionPercent =
    totalItems > 0 ? Math.round((counts.completed / totalItems) * 100) : 0;

  return {
    blockedCount: counts.blocked,
    completedCount: counts.completed,
    completionPercent,
    counts,
    inProgressCount: counts.in_progress,
    notStartedCount: counts.not_started,
    totalItems,
  };
}

export function isSyncedComponentData(
  kind: SyncedComponentKind,
  value: unknown
): boolean {
  if (kind === 'voting_table') return isVotingTableData(value);
  if (kind === 'status_tracker') return isStatusTrackerData(value);
  return value === undefined || value === null;
}

export type ComponentStateInspection = Readonly<{
  count: number;
  hasMalformed: boolean;
  hasNested: boolean;
  hasVotingTable: boolean;
  primary: SyncedComponentRootState | null;
}>;

export function inspectComponentStateNodes(
  rootNodes: readonly unknown[]
): ComponentStateInspection {
  let count = 0;
  let hasMalformed = false;
  let hasNested = false;
  let hasVotingTable = false;
  let primary: SyncedComponentRootState | null = null;

  const visit = (nodes: readonly unknown[], depth: number): void => {
    for (const node of nodes) {
      if (!isPlainObject(node)) continue;
      if (node.type === SYNCED_COMPONENT_STATE_TYPE) {
        count += 1;
        if (depth > 0) {
          hasNested = true;
        }
        if (node.componentKind === 'voting_table') {
          hasVotingTable = true;
          if (isVotingTableData(node.componentData)) {
            if (depth === 0 && primary === null) {
              primary = {
                componentData: node.componentData,
                componentKind: 'voting_table',
              };
            }
          } else {
            hasMalformed = true;
          }
        } else if (node.componentKind === 'status_tracker') {
          if (isStatusTrackerData(node.componentData)) {
            if (depth === 0 && primary === null) {
              primary = {
                componentData: node.componentData,
                componentKind: 'status_tracker',
              };
            }
          } else {
            hasMalformed = true;
          }
        } else {
          hasMalformed = true;
        }
      }
      if (Array.isArray(node.children)) {
        visit(node.children, depth + 1);
      }
    }
  };

  visit(rootNodes, 0);
  return { count, hasMalformed, hasNested, hasVotingTable, primary };
}

export function extractComponentStateFromRoot(
  rootNodes: readonly unknown[]
): SyncedComponentRootState | null {
  return inspectComponentStateNodes(rootNodes).primary;
}

export function buildComponentStateRoot(
  kind: 'voting_table',
  data: VotingTableData
): ReadonlyArray<Record<string, unknown>>;
export function buildComponentStateRoot(
  kind: 'status_tracker',
  data: StatusTrackerData
): ReadonlyArray<Record<string, unknown>>;
export function buildComponentStateRoot(
  kind: StructuredSyncedComponentKind,
  data: StatusTrackerData | VotingTableData
): ReadonlyArray<Record<string, unknown>> {
  return [
    {
      children: [{ text: '' }],
      componentData: cloneJsonValue(data),
      componentKind: kind,
      type: SYNCED_COMPONENT_STATE_TYPE,
    },
  ];
}

const makeParagraph = (
  paragraphType: string,
  text: string
): Record<string, unknown> => ({
  children: [{ text }],
  type: paragraphType,
});

const renderStructuredStateToParagraphs = (
  state: SyncedComponentRootState,
  paragraphType: string
): Array<Record<string, unknown>> => {
  if (state.componentKind === 'voting_table') {
    const summary = summarizeVotingTable(state.componentData);
    const lines: Array<Record<string, unknown>> = [
      makeParagraph(
        paragraphType,
        `${state.componentData.title} (Quorum: ${summary.uniqueVoters.length}/${summary.quorum}${summary.closed ? ', Closed' : ''})`
      ),
    ];
    for (const opt of summary.options) {
      lines.push(
        makeParagraph(
          paragraphType,
          `- ${opt.label}: ${opt.count} vote${opt.count === 1 ? '' : 's'}${opt.voters.length > 0 ? ` (${opt.voters.join(', ')})` : ''}`
        )
      );
    }
    return lines;
  }

  const summary = summarizeStatusTracker(state.componentData);
  const lines: Array<Record<string, unknown>> = [
    makeParagraph(
      paragraphType,
      `${state.componentData.title} (${summary.completedCount}/${summary.totalItems} completed, ${summary.completionPercent}%)`
    ),
  ];
  for (const item of state.componentData.items) {
    lines.push(
      makeParagraph(
        paragraphType,
        `- [${item.status}] ${item.title} (${item.owner || 'Unassigned'}${item.dueDate ? `, due ${item.dueDate}` : ''})`
      )
    );
  }
  return lines;
};

export function flattenSyncedDocument(
  document: SyncedDocumentLike,
  resolveRoot: (syncedId: string) => readonly unknown[] | null | undefined,
  options?: FlattenSyncedDocumentOptions
): FlattenSyncedDocumentResult {
  const maxDepth = clampInt(
    options?.maxDepth ?? DEFAULT_MAX_SYNCED_DEPTH,
    0,
    HARD_MAX_SYNCED_DEPTH
  );
  const maxTotalNodes = clampInt(
    options?.maxTotalNodes ?? DEFAULT_MAX_SYNCED_NODES,
    1,
    100_000
  );
  const paragraphType = options?.paragraphType ?? 'paragraph';
  const unavailableText =
    options?.unavailableText ?? 'Synced component unavailable.';

  const cyclesDetected = new Set<string>();
  const depthExceeded = new Set<string>();
  const unavailableIds = new Set<string>();
  let expandedCount = 0;
  let emittedNodes = 0;
  let nodeLimitReached = false;

  const visitNodes = (
    nodes: readonly unknown[],
    ancestors: ReadonlySet<string>,
    depth: number
  ): Array<Record<string, unknown>> => {
    const out: Array<Record<string, unknown>> = [];

    for (const rawNode of nodes) {
      if (emittedNodes >= maxTotalNodes) {
        nodeLimitReached = true;
        break;
      }
      if (!isPlainObject(rawNode)) continue;

      if (rawNode.type === SYNCED_COMPONENT_STATE_TYPE) {
        const state = extractComponentStateFromRoot([rawNode]);
        if (state) {
          const rendered = renderStructuredStateToParagraphs(
            state,
            paragraphType
          );
          for (const block of rendered) {
            if (emittedNodes >= maxTotalNodes) {
              nodeLimitReached = true;
              break;
            }
            emittedNodes += 1;
            out.push(block);
          }
          continue;
        }
      }

      const syncedId = readSyncedBlockIdFromNode(rawNode);
      if (syncedId !== null) {
        if (ancestors.has(syncedId)) {
          cyclesDetected.add(syncedId);
          emittedNodes += 1;
          out.push(
            makeParagraph(
              paragraphType,
              `Cycle detected in synced component (${syncedId}).`
            )
          );
          continue;
        }
        if (depth > maxDepth) {
          depthExceeded.add(syncedId);
          emittedNodes += 1;
          out.push(
            makeParagraph(
              paragraphType,
              `Synced component depth limit reached (${syncedId}).`
            )
          );
          continue;
        }

        const resolvedFromCallback = resolveRoot(syncedId);
        const resolved =
          resolvedFromCallback === undefined
            ? document.roots?.[toSyncedRootKey(syncedId)]
            : resolvedFromCallback;

        if (!resolved || !Array.isArray(resolved) || resolved.length === 0) {
          unavailableIds.add(syncedId);
          emittedNodes += 1;
          out.push(makeParagraph(paragraphType, unavailableText));
          continue;
        }

        expandedCount += 1;
        const nextAncestors = new Set(ancestors);
        nextAncestors.add(syncedId);
        const expanded = visitNodes(resolved, nextAncestors, depth + 1);
        out.push(...expanded);
        continue;
      }

      emittedNodes += 1;
      if (Array.isArray(rawNode.children)) {
        const hasElementChildren = rawNode.children.some(
          (child) => isPlainObject(child) && typeof child.type === 'string'
        );
        if (hasElementChildren) {
          const nextChildren = visitNodes(rawNode.children, ancestors, depth);
          out.push({
            ...cloneJsonValue(rawNode),
            children: nextChildren.length > 0 ? nextChildren : [{ text: '' }],
          });
          continue;
        }
      }
      out.push(cloneJsonValue(rawNode));
    }

    return out;
  };

  const flattenedChildren = visitNodes(document.children, new Set(), 0);
  const keptRoots: Record<string, readonly unknown[]> = {};
  let keptRootCount = 0;

  if (document.roots) {
    for (const [key, value] of Object.entries(document.roots)) {
      if (key.startsWith(SYNCED_ROOT_PREFIX)) continue;
      keptRoots[key] = cloneJsonValue(value);
      keptRootCount += 1;
    }
  }

  return {
    children:
      flattenedChildren.length > 0
        ? flattenedChildren
        : [makeParagraph(paragraphType, '')],
    cyclesDetected: [...cyclesDetected],
    depthExceeded: [...depthExceeded],
    expandedCount,
    nodeLimitReached,
    ...(keptRootCount > 0 ? { roots: keptRoots } : {}),
    unavailableIds: [...unavailableIds],
  };
}

export type SyncedTransclusionScope = 'block' | 'document' | 'section';
export type SyncedTransclusionRole = 'embed' | 'source';

export type ParsedSyncedDocUrl = Readonly<{
  blockId?: string;
  docId: string;
  root?: string;
}>;

export type RenderSyncedMarkdownOptions = FlattenSyncedDocumentOptions &
  Readonly<{
    includeAttribution?: boolean;
  }>;

export type RenderSyncedMarkdownResult = Readonly<{
  cyclesDetected: readonly string[];
  depthExceeded: readonly string[];
  expandedCount: number;
  markdown: string;
  unavailableIds: readonly string[];
}>;

export type UnlinkedMentionMatchKind = 'alias' | 'exact' | 'semantic';

export type UnlinkedMentionTarget = Readonly<{
  aliases?: readonly string[];
  docId: string;
  keywords?: readonly string[];
  summary?: string;
  tenantId?: string;
  title: string;
}>;

export type UnlinkedMentionDocument = Readonly<{
  document: SyncedDocumentLike | readonly unknown[];
  documentId: string;
  tenantId?: string;
  title: string;
}>;

export type UnlinkedMentionCandidate = Readonly<{
  blockId?: string;
  blockPath: readonly number[];
  confidence: number;
  endOffset: number;
  id: string;
  matchKind: UnlinkedMentionMatchKind;
  matchedText: string;
  reason: string;
  rootKey?: string;
  snippet: string;
  sourceDocId: string;
  sourceTitle: string;
  startOffset: number;
  targetDocId: string;
  targetTitle: string;
}>;

export type FindUnlinkedMentionsOptions = Readonly<{
  includeSemantic?: boolean;
  maxPerTarget?: number;
  maxResults?: number;
  minSemanticScore?: number;
  skipTypes?: readonly string[];
  tenantId?: string;
}>;

export type SemanticMentionScore = Readonly<{
  candidateId: string;
  reason?: string;
  score: number;
}>;

const DOC_URL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isValidSyncedTransclusionScope(
  value: unknown
): value is SyncedTransclusionScope {
  return value === 'block' || value === 'section' || value === 'document';
}

export function isValidSyncedTransclusionRole(
  value: unknown
): value is SyncedTransclusionRole {
  return value === 'source' || value === 'embed';
}

export function parseSyncedDocUrl(raw: string): ParsedSyncedDocUrl | null {
  if (typeof raw !== 'string' || !raw.startsWith('doc://')) return null;
  const remainder = raw.slice('doc://'.length);
  if (remainder.length === 0) return null;

  let head = remainder;
  let blockId: string | undefined;
  const hashIndex = head.indexOf('#');
  if (hashIndex !== -1) {
    const rawHash = head.slice(hashIndex + 1);
    head = head.slice(0, hashIndex);
    if (rawHash.length === 0) return null;
    try {
      blockId = decodeURIComponent(rawHash);
    } catch {
      return null;
    }
    if (blockId.length === 0 || blockId.length > 160) return null;
  }

  let root: string | undefined;
  const queryIndex = head.indexOf('?');
  if (queryIndex !== -1) {
    const rawQuery = head.slice(queryIndex + 1);
    head = head.slice(0, queryIndex);
    const params = new URLSearchParams(rawQuery);
    const rootParam = params.get('root');
    if (rootParam !== null) {
      if (rootParam.length === 0 || rootParam.length > 160) return null;
      root = rootParam;
    }
  }

  let docId: string;
  try {
    docId = decodeURIComponent(head);
  } catch {
    return null;
  }
  if (!DOC_URL_ID_RE.test(docId) || PROTOTYPE_KEYS.has(docId)) return null;

  return {
    ...(blockId !== undefined ? { blockId } : {}),
    docId,
    ...(root !== undefined ? { root } : {}),
  };
}

export function formatSyncedDocUrl(input: ParsedSyncedDocUrl): string {
  if (!DOC_URL_ID_RE.test(input.docId) || PROTOTYPE_KEYS.has(input.docId)) {
    throw new Error(`Invalid docId "${input.docId}" for doc:// URL`);
  }
  let url = `doc://${encodeURIComponent(input.docId)}`;
  if (input.root !== undefined && input.root.length > 0) {
    url += `?root=${encodeURIComponent(input.root)}`;
  }
  if (input.blockId !== undefined && input.blockId.length > 0) {
    url += `#${encodeURIComponent(input.blockId)}`;
  }
  return url;
}

const serializeInlineMarkdown = (nodes: readonly unknown[]): string => {
  const parts: string[] = [];
  for (const raw of nodes) {
    if (!isPlainObject(raw)) continue;
    if (typeof raw.text === 'string') {
      let chunk = raw.text;
      if (chunk.length === 0) continue;
      if (raw.code === true) {
        chunk = `\`${chunk.replaceAll('`', '\\`')}\``;
      } else {
        if (raw.bold === true) chunk = `**${chunk}**`;
        if (raw.italic === true) chunk = `*${chunk}*`;
      }
      if (typeof raw.url === 'string' && raw.url.length > 0) {
        chunk = `[${chunk}](${raw.url})`;
      }
      parts.push(chunk);
      continue;
    }
    const type = typeof raw.type === 'string' ? raw.type : '';
    const inner = Array.isArray(raw.children)
      ? serializeInlineMarkdown(raw.children)
      : '';
    if (
      (type === 'link' || type === 'a') &&
      typeof raw.url === 'string' &&
      raw.url.length > 0
    ) {
      parts.push(`[${inner || raw.url}](${raw.url})`);
    } else if (type === 'reference' && typeof raw.ref === 'string') {
      const label =
        typeof raw.label === 'string' && raw.label.trim().length > 0
          ? raw.label.trim()
          : raw.ref;
      parts.push(`[${label}](${raw.ref})`);
    } else if (inner.length > 0) {
      parts.push(inner);
    }
  }
  return parts.join('');
};

const serializeBlockMarkdown = (node: Record<string, unknown>): string => {
  const type = typeof node.type === 'string' ? node.type : 'paragraph';
  const children = Array.isArray(node.children) ? node.children : [];

  if (type === 'heading' && typeof node.level === 'number') {
    const level = clampInt(node.level, 1, 6);
    return `${'#'.repeat(level)} ${serializeInlineMarkdown(children)}`;
  }
  if (/^h[1-6]$/.test(type)) {
    const level = Number(type.slice(1));
    return `${'#'.repeat(level)} ${serializeInlineMarkdown(children)}`;
  }
  if (type === 'blockquote') {
    const text = serializeInlineMarkdown(children);
    return text
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
  }
  if (type === 'code_block' || type === 'codeBlock') {
    const lang = typeof node.lang === 'string' ? node.lang : '';
    const body = children
      .map((line) =>
        isPlainObject(line) && Array.isArray(line.children)
          ? serializeInlineMarkdown(line.children)
          : isPlainObject(line) && typeof line.text === 'string'
            ? line.text
            : ''
      )
      .join('\n');
    return `\`\`\`${lang}\n${body}\n\`\`\``;
  }
  return serializeInlineMarkdown(children);
};

export function renderSyncedDocumentMarkdown(
  document: SyncedDocumentLike,
  resolveRoot: (syncedId: string) => readonly unknown[] | null | undefined,
  options?: RenderSyncedMarkdownOptions
): RenderSyncedMarkdownResult {
  const flat = flattenSyncedDocument(document, resolveRoot, options);
  const lines: string[] = [];

  if (options?.includeAttribution) {
    for (const raw of document.children) {
      if (!isPlainObject(raw) || raw.type !== SYNCED_BLOCK_TYPE) continue;
      const docUrl = typeof raw.docUrl === 'string' ? raw.docUrl : undefined;
      const scope = isValidSyncedTransclusionScope(raw.transclusionScope)
        ? raw.transclusionScope
        : undefined;
      if (docUrl) {
        lines.push(
          `<!-- transclusion: ${docUrl}${scope ? ` scope=${scope}` : ''} -->`
        );
      }
    }
  }

  for (const block of flat.children) {
    const serialized = serializeBlockMarkdown(block).trimEnd();
    if (serialized.length > 0) {
      lines.push(serialized);
    }
  }

  return {
    cyclesDetected: flat.cyclesDetected,
    depthExceeded: flat.depthExceeded,
    expandedCount: flat.expandedCount,
    markdown: lines.join('\n\n'),
    unavailableIds: flat.unavailableIds,
  };
}

const MENTION_STOPWORDS = new Set([
  'a',
  'about',
  'after',
  'all',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'before',
  'but',
  'by',
  'can',
  'did',
  'do',
  'does',
  'for',
  'from',
  'had',
  'has',
  'have',
  'how',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'must',
  'no',
  'not',
  'of',
  'on',
  'once',
  'or',
  'our',
  'over',
  'per',
  'so',
  'that',
  'the',
  'their',
  'this',
  'to',
  'under',
  'via',
  'was',
  'we',
  'were',
  'when',
  'where',
  'which',
  'who',
  'why',
  'will',
  'with',
  'you',
  'your',
]);

const DEFAULT_SKIP_MENTION_TYPES = new Set([
  'code_block',
  'codeBlock',
  SYNCED_COMPONENT_STATE_TYPE,
]);

const LINK_CONTAINER_TYPES = new Set(['a', 'link', 'mention', 'reference']);

const isWordChar = (ch: string | undefined): boolean =>
  ch !== undefined && /[A-Za-z0-9_]/.test(ch);

const stemMentionToken = (raw: string): string => {
  let token = raw.toLowerCase();
  if (token.endsWith("'s")) token = token.slice(0, -2);
  if (token.length >= 6 && token.endsWith('ies')) {
    token = `${token.slice(0, -3)}y`;
  } else if (token.length >= 6 && token.endsWith('ing')) {
    token = token.slice(0, -3);
  } else if (token.length >= 5 && token.endsWith('ed')) {
    token = token.slice(0, -2);
  } else if (token.length >= 5 && token.endsWith('es')) {
    token = token.slice(0, -2);
  } else if (
    token.length >= 4 &&
    token.endsWith('s') &&
    !token.endsWith('ss')
  ) {
    token = token.slice(0, -1);
  }
  return token;
};

type TokenSpan = Readonly<{
  end: number;
  raw: string;
  start: number;
  stem: string;
}>;

const tokenizeWithSpans = (text: string): TokenSpan[] => {
  const out: TokenSpan[] = [];
  const re = /[A-Za-z0-9][A-Za-z0-9'-]*/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const raw = match[0];
    const lower = raw.toLowerCase();
    if (lower.length < 2 || MENTION_STOPWORDS.has(lower)) continue;
    const stem = stemMentionToken(lower);
    if (stem.length < 2 || MENTION_STOPWORDS.has(stem)) continue;
    out.push({
      end: match.index + raw.length,
      raw,
      start: match.index,
      stem,
    });
  }
  return out;
};

type PlainSegment = Readonly<{
  end: number;
  start: number;
  text: string;
}>;

type ExtractedMentionBlock = Readonly<{
  blockId?: string;
  blockPath: readonly number[];
  fullText: string;
  plainSegments: readonly PlainSegment[];
  rootKey?: string;
}>;

const collectMentionBlocksFromNodes = (
  nodes: readonly unknown[],
  skipTypes: ReadonlySet<string>,
  rootKey: string | undefined,
  parentPath: readonly number[],
  out: ExtractedMentionBlock[]
): void => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isPlainObject(node)) continue;
    const type = typeof node.type === 'string' ? node.type : '';
    if (skipTypes.has(type)) continue;
    if (!Array.isArray(node.children)) continue;

    const currentPath = [...parentPath, i];
    const hasBlockChildren = node.children.some(
      (child) =>
        isPlainObject(child) &&
        typeof child.type === 'string' &&
        !LINK_CONTAINER_TYPES.has(child.type) &&
        Array.isArray(child.children)
    );

    if (hasBlockChildren) {
      collectMentionBlocksFromNodes(
        node.children,
        skipTypes,
        rootKey,
        currentPath,
        out
      );
      continue;
    }

    const segments: PlainSegment[] = [];
    let fullText = '';

    const walkInlines = (inlines: readonly unknown[], insideLink: boolean) => {
      for (const child of inlines) {
        if (!isPlainObject(child)) continue;
        if (typeof child.text === 'string') {
          const start = fullText.length;
          fullText += child.text;
          const end = fullText.length;
          const isLinkedLeaf =
            insideLink ||
            (typeof child.url === 'string' && child.url.length > 0);
          if (!isLinkedLeaf && child.text.length > 0) {
            const prev = segments.at(-1);
            if (prev && prev.end === start) {
              segments[segments.length - 1] = {
                end,
                start: prev.start,
                text: prev.text + child.text,
              };
            } else {
              segments.push({ end, start, text: child.text });
            }
          }
          continue;
        }
        const childType = typeof child.type === 'string' ? child.type : '';
        if (Array.isArray(child.children)) {
          walkInlines(
            child.children,
            insideLink ||
              LINK_CONTAINER_TYPES.has(childType) ||
              (typeof child.url === 'string' && child.url.length > 0)
          );
        }
      }
    };

    walkInlines(node.children, false);
    if (segments.length > 0 && fullText.trim().length > 0) {
      out.push({
        ...(typeof node.id === 'string' && node.id.length > 0
          ? { blockId: node.id }
          : {}),
        blockPath: currentPath,
        fullText,
        plainSegments: segments,
        ...(rootKey !== undefined ? { rootKey } : {}),
      });
    }
  }
};

const extractSnippet = (text: string, start: number, end: number): string => {
  const pad = 42;
  const from = Math.max(0, start - pad);
  const to = Math.min(text.length, end + pad);
  const prefix = from > 0 ? '...' : '';
  const suffix = to < text.length ? '...' : '';
  return `${prefix}${text.slice(from, to).trim()}${suffix}`;
};

const findPhraseOccurrences = (
  segment: PlainSegment,
  phrase: string
): Array<{ end: number; matchedText: string; start: number }> => {
  const needle = phrase.trim();
  if (needle.length < 3) return [];
  const lowerHay = segment.text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const hits: Array<{ end: number; matchedText: string; start: number }> = [];
  let cursor = 0;

  while (cursor <= lowerHay.length - lowerNeedle.length) {
    const idx = lowerHay.indexOf(lowerNeedle, cursor);
    if (idx === -1) break;
    const before = idx > 0 ? segment.text[idx - 1] : undefined;
    const after =
      idx + lowerNeedle.length < segment.text.length
        ? segment.text[idx + lowerNeedle.length]
        : undefined;
    if (!isWordChar(before) && !isWordChar(after)) {
      hits.push({
        end: segment.start + idx + lowerNeedle.length,
        matchedText: segment.text.slice(idx, idx + lowerNeedle.length),
        start: segment.start + idx,
      });
    }
    cursor = idx + lowerNeedle.length;
  }
  return hits;
};

export function findWorkspaceUnlinkedMentions(
  documents: readonly UnlinkedMentionDocument[],
  targets: readonly UnlinkedMentionTarget[],
  options?: FindUnlinkedMentionsOptions
): readonly UnlinkedMentionCandidate[] {
  const includeSemantic = options?.includeSemantic ?? true;
  const minSemanticScore = options?.minSemanticScore ?? 0.56;
  const maxPerTarget = clampInt(options?.maxPerTarget ?? 12, 1, 200);
  const maxResults = clampInt(options?.maxResults ?? 64, 1, 500);
  const skipTypes = new Set<string>([
    ...DEFAULT_SKIP_MENTION_TYPES,
    ...(options?.skipTypes ?? []),
  ]);

  const scopedTargets = targets.filter((target) => {
    if (target.title.trim().length < 2) return false;
    if (options?.tenantId !== undefined) {
      return target.tenantId === options.tenantId;
    }
    return true;
  });
  if (scopedTargets.length === 0) return [];

  const targetProfiles = scopedTargets.map((target) => {
    const titleTokens = tokenizeWithSpans(target.title);
    const aliasTokens = (target.aliases ?? []).flatMap((a) =>
      tokenizeWithSpans(a)
    );
    const keywordTokens = (target.keywords ?? []).flatMap((k) =>
      tokenizeWithSpans(k)
    );
    const summaryTokens = target.summary
      ? tokenizeWithSpans(target.summary)
      : [];
    const stems = new Set<string>([
      ...titleTokens.map((t) => t.stem),
      ...aliasTokens.map((t) => t.stem),
      ...keywordTokens.map((t) => t.stem),
      ...summaryTokens.map((t) => t.stem),
    ]);
    const keywordStems = new Set<string>(keywordTokens.map((t) => t.stem));
    return { keywordStems, stems, target };
  });

  const stemDocFreq = new Map<string, number>();
  for (const profile of targetProfiles) {
    for (const stem of profile.stems) {
      stemDocFreq.set(stem, (stemDocFreq.get(stem) ?? 0) + 1);
    }
  }
  const totalTargets = targetProfiles.length;
  const stemIdf = (stem: string): number => {
    const df = stemDocFreq.get(stem) ?? 1;
    return Math.log((totalTargets + 1) / (df + 0.5)) + 1;
  };

  const candidates: UnlinkedMentionCandidate[] = [];
  const perTargetCount = new Map<string, number>();

  for (const doc of documents) {
    if (options?.tenantId !== undefined && doc.tenantId !== options.tenantId) {
      continue;
    }
    const unwrapped = unwrapDocumentTarget(doc.document);
    if (!unwrapped) continue;

    const blocks: ExtractedMentionBlock[] = [];
    if (unwrapped.children) {
      collectMentionBlocksFromNodes(
        unwrapped.children,
        skipTypes,
        undefined,
        [],
        blocks
      );
    }
    if (unwrapped.roots) {
      for (const [rootKey, rootNodes] of Object.entries(unwrapped.roots)) {
        if (!Array.isArray(rootNodes)) continue;
        collectMentionBlocksFromNodes(
          rootNodes,
          skipTypes,
          rootKey,
          [],
          blocks
        );
      }
    }

    for (const block of blocks) {
      const blockMatches: UnlinkedMentionCandidate[] = [];

      for (const profile of targetProfiles) {
        const { keywordStems, stems, target } = profile;
        if (target.docId === doc.documentId) continue;
        if (
          options?.tenantId === undefined &&
          (doc.tenantId !== undefined || target.tenantId !== undefined) &&
          doc.tenantId !== target.tenantId
        ) {
          continue;
        }

        let matchedBlockForTarget = false;

        for (const segment of block.plainSegments) {
          for (const hit of findPhraseOccurrences(segment, target.title)) {
            matchedBlockForTarget = true;
            blockMatches.push({
              ...(block.blockId !== undefined
                ? { blockId: block.blockId }
                : {}),
              blockPath: block.blockPath,
              confidence: 0.98,
              endOffset: hit.end,
              id: `${doc.documentId}:${block.rootKey ?? 'main'}:${block.blockPath.join('.')}:${hit.start}:${target.docId}`,
              matchKind: 'exact',
              matchedText: hit.matchedText,
              reason: `Exact title match for "${target.title}"`,
              ...(block.rootKey !== undefined
                ? { rootKey: block.rootKey }
                : {}),
              snippet: extractSnippet(block.fullText, hit.start, hit.end),
              sourceDocId: doc.documentId,
              sourceTitle: doc.title,
              startOffset: hit.start,
              targetDocId: target.docId,
              targetTitle: target.title,
            });
          }

          for (const alias of target.aliases ?? []) {
            for (const hit of findPhraseOccurrences(segment, alias)) {
              matchedBlockForTarget = true;
              blockMatches.push({
                ...(block.blockId !== undefined
                  ? { blockId: block.blockId }
                  : {}),
                blockPath: block.blockPath,
                confidence: 0.9,
                endOffset: hit.end,
                id: `${doc.documentId}:${block.rootKey ?? 'main'}:${block.blockPath.join('.')}:${hit.start}:${target.docId}`,
                matchKind: 'alias',
                matchedText: hit.matchedText,
                reason: `Matches alias "${alias}" of "${target.title}"`,
                ...(block.rootKey !== undefined
                  ? { rootKey: block.rootKey }
                  : {}),
                snippet: extractSnippet(block.fullText, hit.start, hit.end),
                sourceDocId: doc.documentId,
                sourceTitle: doc.title,
                startOffset: hit.start,
                targetDocId: target.docId,
                targetTitle: target.title,
              });
            }
          }

          if (!includeSemantic || matchedBlockForTarget || stems.size === 0) {
            continue;
          }

          const tokens = tokenizeWithSpans(segment.text);
          if (tokens.length === 0) continue;

          let bestWindow:
            | {
                end: number;
                matchedTerms: string[];
                score: number;
                start: number;
              }
            | undefined;

          for (let i = 0; i < tokens.length; i += 1) {
            const first = tokens[i];
            if (!first || !stems.has(first.stem)) continue;

            const windowEndIdx = Math.min(tokens.length - 1, i + 7);
            const matchedStems = new Set<string>([first.stem]);
            const matchedRaw: string[] = [first.raw.toLowerCase()];
            let lastMatchedIdx = i;
            let weightedSum = stemIdf(first.stem);
            let keywordHits = keywordStems.has(first.stem) ? 1 : 0;

            for (let j = i + 1; j <= windowEndIdx; j += 1) {
              const tok = tokens[j];
              if (!tok || !stems.has(tok.stem)) continue;
              if (!matchedStems.has(tok.stem)) {
                matchedStems.add(tok.stem);
                matchedRaw.push(tok.raw.toLowerCase());
                weightedSum += stemIdf(tok.stem);
                if (keywordStems.has(tok.stem)) keywordHits += 1;
              }
              lastMatchedIdx = j;
            }

            if (matchedStems.size < 2 && keywordHits === 0) continue;
            if (matchedStems.size < 2 && first.raw.length < 6) continue;

            const spanTokens = lastMatchedIdx - i + 1;
            const density = matchedStems.size / Math.max(1, spanTokens);
            const coverage = matchedStems.size / Math.min(4, stems.size);
            const idfBoost = Math.min(1, weightedSum / 3.2);
            const rawScore =
              0.42 +
              0.24 * Math.min(1, coverage) +
              0.14 * density +
              0.06 * idfBoost;
            const score = Math.round(Math.min(0.86, rawScore) * 100) / 100;

            if (
              score >= minSemanticScore &&
              (!bestWindow || score > bestWindow.score)
            ) {
              const lastTok = tokens[lastMatchedIdx] ?? first;
              bestWindow = {
                end: segment.start + lastTok.end,
                matchedTerms: matchedRaw.slice(0, 3),
                score,
                start: segment.start + first.start,
              };
            }
          }

          if (bestWindow) {
            const localStart = bestWindow.start - segment.start;
            const localEnd = bestWindow.end - segment.start;
            const matchedText = segment.text.slice(localStart, localEnd).trim();
            if (matchedText.length >= 3) {
              blockMatches.push({
                ...(block.blockId !== undefined
                  ? { blockId: block.blockId }
                  : {}),
                blockPath: block.blockPath,
                confidence: bestWindow.score,
                endOffset: bestWindow.end,
                id: `${doc.documentId}:${block.rootKey ?? 'main'}:${block.blockPath.join('.')}:${bestWindow.start}:${target.docId}`,
                matchKind: 'semantic',
                matchedText,
                reason: `Semantic overlap with "${target.title}" (${bestWindow.matchedTerms.join(', ')})`,
                ...(block.rootKey !== undefined
                  ? { rootKey: block.rootKey }
                  : {}),
                snippet: extractSnippet(
                  block.fullText,
                  bestWindow.start,
                  bestWindow.end
                ),
                sourceDocId: doc.documentId,
                sourceTitle: doc.title,
                startOffset: bestWindow.start,
                targetDocId: target.docId,
                targetTitle: target.title,
              });
            }
          }
        }
      }

      blockMatches.sort(
        (a, b) =>
          b.confidence - a.confidence ||
          b.matchedText.length - a.matchedText.length ||
          a.startOffset - b.startOffset ||
          a.targetDocId.localeCompare(b.targetDocId)
      );

      const acceptedInBlock: UnlinkedMentionCandidate[] = [];
      for (const candidate of blockMatches) {
        const overlaps = acceptedInBlock.some(
          (kept) =>
            candidate.startOffset < kept.endOffset &&
            candidate.endOffset > kept.startOffset
        );
        if (overlaps) continue;
        const targetUsed = perTargetCount.get(candidate.targetDocId) ?? 0;
        if (targetUsed >= maxPerTarget) continue;
        perTargetCount.set(candidate.targetDocId, targetUsed + 1);
        acceptedInBlock.push(candidate);
        candidates.push(candidate);
      }
    }
  }

  candidates.sort(
    (a, b) =>
      b.confidence - a.confidence ||
      a.sourceDocId.localeCompare(b.sourceDocId) ||
      a.targetDocId.localeCompare(b.targetDocId) ||
      a.startOffset - b.startOffset
  );

  return candidates.slice(0, maxResults);
}

export function rankUnlinkedMentionCandidates(
  candidates: readonly UnlinkedMentionCandidate[],
  scores: readonly SemanticMentionScore[]
): readonly UnlinkedMentionCandidate[] {
  if (scores.length === 0) return candidates;
  const byId = new Map<string, SemanticMentionScore>();
  for (const entry of scores) {
    if (
      typeof entry.candidateId === 'string' &&
      typeof entry.score === 'number' &&
      Number.isFinite(entry.score)
    ) {
      byId.set(entry.candidateId, entry);
    }
  }
  if (byId.size === 0) return candidates;

  return candidates
    .map((candidate) => {
      const override = byId.get(candidate.id);
      if (!override) return candidate;
      const clamped = Math.max(0, Math.min(1, override.score));
      const nextConfidence =
        candidate.matchKind === 'exact'
          ? Math.max(0.92, Math.round(clamped * 100) / 100)
          : candidate.matchKind === 'alias'
            ? Math.max(0.84, Math.round(clamped * 100) / 100)
            : Math.round(clamped * 100) / 100;
      return {
        ...candidate,
        confidence: nextConfidence,
        ...(override.reason && override.reason.trim().length > 0
          ? { reason: override.reason.trim() }
          : {}),
      };
    })
    .sort(
      (a, b) =>
        b.confidence - a.confidence ||
        a.sourceDocId.localeCompare(b.sourceDocId) ||
        a.targetDocId.localeCompare(b.targetDocId) ||
        a.startOffset - b.startOffset
    );
}

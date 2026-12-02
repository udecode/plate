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

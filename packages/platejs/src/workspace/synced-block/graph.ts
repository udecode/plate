import { isRecord, isPrototypeKey } from '../values';
import { clampInt, createNullRecord } from './fields';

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

/** Structured synced root key contract in the workspace synced block graph, projection, and voting engine. */
export type SyncedRootKey = `synced:${string}`;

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

const SYNCED_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Evaluates is valid synced id in the workspace synced block graph, projection, and voting engine. */
export function isValidSyncedId(id: string): boolean {
  if (typeof id !== 'string') return false;
  if (!SYNCED_ID_RE.test(id)) return false;
  if (isPrototypeKey(id)) return false;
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

const readSyncedBlockIdFromNode = (
  node: Record<string, unknown>
): string | null => {
  if (node.type !== SYNCED_BLOCK_TYPE) return null;
  if (!isRecord(node.childRoots)) return null;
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
    if (!isRecord(current)) continue;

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
  if (!isRecord(stored)) return null;
  if (isRecord(stored.document)) {
    return {
      children: Array.isArray(stored.document.children)
        ? stored.document.children
        : undefined,
      roots: isRecord(stored.document.roots)
        ? (stored.document.roots as Readonly<
            Record<string, readonly unknown[]>
          >)
        : undefined,
    };
  }
  return {
    children: Array.isArray(stored.children) ? stored.children : undefined,
    roots: isRecord(stored.roots)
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

/** Evaluates validate synced graph in the workspace synced block graph, projection, and voting engine. */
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

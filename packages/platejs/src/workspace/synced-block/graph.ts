import { isRecord, isReserved } from '../../internal/engine-kit';
import { clampInt } from './fields';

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
  return typeof id === 'string' && SYNCED_ID_RE.test(id) && !isReserved(id);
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
  if (typeof rootKey !== 'string' || !rootKey.startsWith(SYNCED_ROOT_PREFIX)) {
    return null;
  }
  const id = rootKey.slice(SYNCED_ROOT_PREFIX.length);
  return isValidSyncedId(id) ? id : null;
}

const pushReverse = (stack: unknown[], items: readonly unknown[]): void => {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    stack.push(items[i]);
  }
};

const readSyncedBlockIdFromNode = (
  node: Record<string, unknown>
): string | null => {
  if (node.type !== SYNCED_BLOCK_TYPE || !isRecord(node.childRoots)) {
    return null;
  }
  const { body } = node.childRoots;
  return typeof body === 'string' ? parseSyncedRootKey(body) : null;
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
    if (Array.isArray(current.children)) pushReverse(stack, current.children);
  }
};

export const unwrapDocumentTarget = (
  stored: unknown
): {
  children?: readonly unknown[];
  roots?: Readonly<Record<string, readonly unknown[]>>;
} | null => {
  if (Array.isArray(stored)) return { children: stored };
  if (!isRecord(stored)) return null;
  const doc = isRecord(stored.document) ? stored.document : stored;
  return {
    children: Array.isArray(doc.children) ? doc.children : undefined,
    roots: isRecord(doc.roots)
      ? (doc.roots as Readonly<Record<string, readonly unknown[]>>)
      : undefined,
  };
};

/** Evaluates extract synced block ids in the workspace synced block graph, projection, and voting engine. */
export function extractSyncedBlockIds(stored: unknown): string[] {
  const doc = unwrapDocumentTarget(stored);
  const ids = new Set<string>();
  for (const nodes of [doc?.children, ...Object.values(doc?.roots ?? {})]) {
    if (Array.isArray(nodes)) collectIdsFromNodes(nodes, ids);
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
      const parents = reverse.get(dst);
      if (parents) parents.push(src);
      else reverse.set(dst, [src]);
    }
  }

  const subgraph: Record<string, readonly string[]> = Object.create(null);
  const visited = new Set<string>();
  const queue: string[] = [rootComponentId];
  for (const id of queue) {
    if (!id || visited.has(id)) continue;
    visited.add(id);
    const outgoing = Object.hasOwn(edges, id) ? edges[id] : undefined;
    if (outgoing !== undefined) subgraph[id] = outgoing;
    if (Array.isArray(outgoing)) {
      for (const next of outgoing) {
        if (typeof next === 'string') queue.push(next);
      }
    }
    for (const prev of reverse.get(id) ?? []) queue.push(prev);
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

  const invalid = (id: unknown) =>
    ({ invalidId: String(id), ok: false, reason: 'invalid-id' }) as const;
  const outgoing = new Map<string, ReadonlySet<string>>();
  const nodes = new Set<string>();
  for (const [from, targets] of Object.entries(edges)) {
    if (!isValidSyncedId(from) || !Array.isArray(targets)) return invalid(from);
    nodes.add(from);
    for (const to of targets) {
      if (!isValidSyncedId(to)) return invalid(to);
      nodes.add(to);
    }
    outgoing.set(from, new Set(targets));
  }
  if (nodes.size > maxComponents) {
    return { maxComponents, ok: false, reason: 'max-components-exceeded' };
  }

  /** The longest way down from each node that is done. */
  const longest = new Map<string, readonly string[]>();
  const active = new Set<string>();
  let maxObservedDepth = 0;
  const visit = (
    node: string
  ): Extract<SyncedGraphValidationResult, { ok: false }> | null => {
    if (longest.has(node)) return null;
    if (active.has(node)) {
      const stack = [...active];
      const cyclePath = [...stack.slice(stack.indexOf(node)), node];
      return { cyclePath, ok: false, reason: 'cycle' };
    }
    active.add(node);
    let deepest: readonly string[] = [node];
    for (const child of outgoing.get(node) ?? []) {
      const failure = visit(child);
      if (failure) return failure;
      const path = [node, ...(longest.get(child) ?? [])];
      const depth = path.length - 1;
      if (depth > maxDepth) {
        return {
          depth,
          maxDepth,
          ok: false,
          path,
          reason: 'max-depth-exceeded',
        };
      }
      if (path.length > deepest.length) deepest = path;
    }
    active.delete(node);
    longest.set(node, deepest);
    maxObservedDepth = Math.max(maxObservedDepth, deepest.length - 1);
    return null;
  };
  for (const node of nodes) {
    const failure = visit(node);
    if (failure) return failure;
  }
  return { componentCount: nodes.size, maxObservedDepth, ok: true };
}

import type {
  WorkspaceAliasResolution,
  WorkspaceGraphEdge,
  WorkspaceGraphReader,
  WorkspaceReachableNode,
  WorkspaceShapeSnapshot,
  WorkspaceShapeSubscription,
  WorkspaceTransport,
  WorkspaceUnresolvedLink,
} from './client-types';
import type { WorkspaceStore } from './store';
import {
  type DocId,
  type DocSummary,
  type ShapeFilter,
  type ShapeSpec,
  type WorkspaceLinkKind,
  type WorkspaceLinkRef,
  evaluateShapeFilter,
} from './types';
import { sameValue } from './value-utils.internal';

const linkSource = (from: DocId, ref: WorkspaceLinkRef) => ({
  ...(ref.blockId !== undefined ? { blockId: ref.blockId } : {}),
  from,
  kind: ref.kind,
  ...(ref.label !== undefined ? { label: ref.label } : {}),
  ...(ref.root !== undefined ? { root: ref.root } : {}),
  ...(ref.sourceBlockId !== undefined
    ? { sourceBlockId: ref.sourceBlockId }
    : {}),
});

export function matchesShapeFilter(
  summary: DocSummary,
  filter: ShapeFilter | ((summary: DocSummary) => boolean) | undefined
): boolean {
  if (filter === undefined) return true;
  if (typeof filter === 'function') return Boolean(filter(summary));
  if (filter.op === 'and') {
    return (
      Array.isArray(filter.filters) &&
      filter.filters.every((f) => matchesShapeFilter(summary, f))
    );
  }
  if (filter.op === 'or') {
    return (
      Array.isArray(filter.filters) &&
      filter.filters.some((f) => matchesShapeFilter(summary, f))
    );
  }
  if (filter.op === 'not') return !matchesShapeFilter(summary, filter.filter);
  if ('field' in filter && filter.field === 'collection') {
    const val = summary.collection;
    switch (filter.op) {
      case 'exists': {
        const present = val !== undefined && val !== null;
        return filter.value === false ? !present : present;
      }
      case 'eq': {
        return val === filter.value;
      }
      case 'neq': {
        return val !== filter.value;
      }
      case 'in': {
        return Array.isArray(filter.values) && filter.values.includes(val);
      }
      case 'contains': {
        return (
          typeof val === 'string' &&
          typeof filter.value === 'string' &&
          val.includes(filter.value)
        );
      }
      default: {
        return false;
      }
    }
  }
  return evaluateShapeFilter(summary, filter);
}

export function listWorkspaceSummaries(
  summaries: ReadonlyMap<DocId, DocSummary>,
  store: WorkspaceStore,
  resolveSummary?: (id: DocId) => DocSummary | null
): readonly DocSummary[] {
  const byId = new Map<DocId, DocSummary>();
  for (const [id, summary] of summaries) {
    byId.set(id, resolveSummary?.(id) ?? summary);
  }
  for (const entry of store.listDocuments()) {
    const id = entry.id as DocId;
    if (!byId.has(id)) {
      byId.set(id, {
        aliases: [],
        docId: id,
        id,
        links: [],
        properties: {},
        tags: [],
        title: entry.title,
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function createShapeSubscription(
  subHandle: string,
  spec: ShapeSpec,
  ctx: Readonly<{
    getSeq: () => number;
    querySummaries: (
      filter?: ShapeFilter | ((summary: DocSummary) => boolean)
    ) => readonly DocSummary[];
    shapeNotifiers: Set<() => void>;
    shapeTransportUnsubs: Set<() => void>;
    transport?: WorkspaceTransport;
  }>
): WorkspaceShapeSubscription {
  const listeners = new Set<() => void>();
  let closed = false;

  const computeDocs = (): readonly DocSummary[] => {
    const filtered = ctx.querySummaries(spec?.where);
    const limited =
      typeof spec?.limit === 'number' &&
      Number.isInteger(spec.limit) &&
      spec.limit >= 0
        ? filtered.slice(0, spec.limit)
        : filtered;
    return Object.freeze([...limited]);
  };

  let snap: WorkspaceShapeSnapshot = Object.freeze({
    cursor: { handle: subHandle, offset: ctx.getSeq() },
    docs: computeDocs(),
    status: 'ready' as const,
  });

  const refresh = () => {
    if (closed) return;
    const nextDocs = computeDocs();
    if (sameValue(snap.docs, nextDocs)) return;
    snap = Object.freeze({
      cursor: { handle: subHandle, offset: ctx.getSeq() },
      docs: nextDocs,
      status: 'ready' as const,
    });
    for (const listener of [...listeners]) listener();
  };

  ctx.shapeNotifiers.add(refresh);
  const transportUnsub = ctx.transport?.subscribeShape?.(spec, refresh);
  let releaseTransport: (() => void) | undefined;
  if (transportUnsub) {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      ctx.shapeTransportUnsubs.delete(release);
      transportUnsub();
    };
    releaseTransport = release;
    ctx.shapeTransportUnsubs.add(release);
  }

  return {
    close: () => {
      if (closed) return;
      closed = true;
      ctx.shapeNotifiers.delete(refresh);
      releaseTransport?.();
      snap = Object.freeze({
        cursor: snap.cursor,
        docs: snap.docs,
        status: 'closed' as const,
      });
      listeners.clear();
    },
    snapshot: () => snap,
    subscribe: (listener) => {
      if (closed) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function createWorkspaceGraph(
  summaries: ReadonlyMap<DocId, DocSummary>,
  syncDirty?: () => void
): WorkspaceGraphReader {
  const resolveAliasTarget = (target: string): WorkspaceAliasResolution => {
    syncDirty?.();
    const norm = target.trim().toLowerCase();
    if (!norm) return { status: 'unresolved' };
    const matches: DocId[] = [];
    for (const sum of summaries.values()) {
      if (
        sum.id.toLowerCase() === norm ||
        sum.title.trim().toLowerCase() === norm ||
        sum.aliases.some((a) => a.trim().toLowerCase() === norm)
      ) {
        matches.push(sum.id);
      }
    }
    if (matches.length === 0) return { status: 'unresolved' };
    if (matches.length === 1) return { id: matches[0], status: 'resolved' };
    return { ids: matches as [DocId, DocId, ...DocId[]], status: 'ambiguous' };
  };

  const getOutgoingEdges = (
    id: DocId,
    kind?: WorkspaceLinkKind
  ): WorkspaceGraphEdge[] => {
    syncDirty?.();
    const out: WorkspaceGraphEdge[] = [];
    for (const ref of summaries.get(id)?.links ?? []) {
      if (kind && ref.kind !== kind) continue;
      let targetId: DocId | null = null;
      if (ref.resolved) ({ targetId } = ref);
      else {
        const res = resolveAliasTarget(ref.unresolvedTarget);
        if (res.status === 'resolved') targetId = res.id;
      }
      if (targetId) out.push({ ...linkSource(id, ref), to: targetId });
    }
    return out;
  };

  const getBacklinkEdges = (
    id: DocId,
    kind?: WorkspaceLinkKind
  ): WorkspaceGraphEdge[] => {
    syncDirty?.();
    const out: WorkspaceGraphEdge[] = [];
    for (const fromId of summaries.keys()) {
      for (const edge of getOutgoingEdges(fromId, kind)) {
        if (edge.to === id) out.push(edge);
      }
    }
    return out;
  };

  const traverse = (
    start: DocId,
    opts: Readonly<{
      direction?: 'incoming' | 'outgoing';
      kind?: WorkspaceLinkKind;
      maxDepth?: number;
    }>,
    visit: (
      nextId: DocId,
      edge: WorkspaceGraphEdge,
      depth: number,
      cycle: boolean
    ) => boolean
  ): boolean => {
    const incoming = opts.direction === 'incoming';
    const maxDepth = opts.maxDepth ?? 64;
    const visited = new Set<DocId>([start]);
    const queue = [{ depth: 0, id: start }];
    for (const { depth, id } of queue) {
      if (depth >= maxDepth) continue;
      const edges = incoming
        ? getBacklinkEdges(id, opts.kind)
        : getOutgoingEdges(id, opts.kind);
      for (const edge of edges) {
        const nextId = incoming ? edge.from : edge.to;
        const cycle = visited.has(nextId);
        if (visit(nextId, edge, depth + 1, cycle)) return true;
        if (!cycle) {
          visited.add(nextId);
          queue.push({ depth: depth + 1, id: nextId });
        }
      }
    }
    return false;
  };

  const hasPath = (
    start: DocId,
    target: DocId,
    opts?: Readonly<{ kind?: WorkspaceLinkKind; maxDepth?: number }>
  ): boolean => traverse(start, opts ?? {}, (nextId) => nextId === target);

  return {
    backlinks: (id, opts) => getBacklinkEdges(id, opts?.kind),
    hasCycle: (fromId, opts) => hasPath(fromId, fromId, opts),
    outgoing: (id, opts) => getOutgoingEdges(id, opts?.kind),
    reachable: (fromId, opts) => {
      const result: WorkspaceReachableNode[] = [];
      traverse(fromId, opts ?? {}, (id, edge, depth, cycle) => {
        result.push({ cycle, depth, id, via: edge.kind });
        return false;
      });
      return result;
    },
    resolveAlias: resolveAliasTarget,
    unresolved: (fromId) => {
      syncDirty?.();
      const out: WorkspaceUnresolvedLink[] = [];
      for (const id of fromId ? [fromId] : [...summaries.keys()]) {
        for (const ref of summaries.get(id)?.links ?? []) {
          if (
            ref.resolved ||
            resolveAliasTarget(ref.unresolvedTarget).status === 'resolved'
          ) {
            continue;
          }
          out.push({ ...linkSource(id, ref), target: ref.unresolvedTarget });
        }
      }
      return out;
    },
    wouldCreateCycle: (fromId, toId, opts) =>
      fromId === toId || hasPath(toId, fromId, opts),
  };
}

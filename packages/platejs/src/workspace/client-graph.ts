import { sameValue } from '../core';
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

function linkSource(from: DocId, ref: WorkspaceLinkRef) {
  return {
    ...(ref.blockId !== undefined ? { blockId: ref.blockId } : {}),
    from,
    kind: ref.kind,
    ...(ref.label !== undefined ? { label: ref.label } : {}),
    ...(ref.root !== undefined ? { root: ref.root } : {}),
    ...(ref.sourceBlockId !== undefined
      ? { sourceBlockId: ref.sourceBlockId }
      : {}),
  };
}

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
  if (filter.op === 'not') {
    return !matchesShapeFilter(summary, filter.filter);
  }
  if ('field' in filter && filter.field === 'collection') {
    const val = summary.collection;
    if (filter.op === 'exists') {
      const present = val !== undefined && val !== null;
      return filter.value === false ? !present : present;
    }
    if (filter.op === 'eq') return val === filter.value;
    if (filter.op === 'neq') return val !== filter.value;
    if (filter.op === 'in') {
      return Array.isArray(filter.values) && filter.values.includes(val);
    }
    if (filter.op === 'contains') {
      return (
        typeof val === 'string' &&
        typeof filter.value === 'string' &&
        val.includes(filter.value)
      );
    }
    return false;
  }
  return evaluateShapeFilter(summary, filter);
}

export function listWorkspaceSummaries(
  summaries: ReadonlyMap<DocId, DocSummary>,
  store: WorkspaceStore
): readonly DocSummary[] {
  const byId = new Map<DocId, DocSummary>(summaries);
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

  const transportUnsub = ctx.transport?.subscribeShape?.(spec, () => {
    refresh();
  });
  let releaseTransport: (() => void) | undefined;
  if (transportUnsub) {
    let transportReleased = false;
    const release = () => {
      if (transportReleased) return;
      transportReleased = true;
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
  summaries: ReadonlyMap<DocId, DocSummary>
): WorkspaceGraphReader {
  const resolveAliasTarget = (target: string): WorkspaceAliasResolution => {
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
    return {
      ids: matches as [DocId, DocId, ...DocId[]],
      status: 'ambiguous',
    };
  };

  const getOutgoingEdges = (
    id: DocId,
    kind?: WorkspaceLinkKind
  ): WorkspaceGraphEdge[] => {
    const sum = summaries.get(id);
    if (!sum?.links) return [];
    const out: WorkspaceGraphEdge[] = [];
    for (const ref of sum.links) {
      if (kind && ref.kind !== kind) continue;
      let targetId: DocId | null = null;
      if (ref.resolved) {
        ({ targetId } = ref);
      } else {
        const res = resolveAliasTarget(ref.unresolvedTarget);
        if (res.status === 'resolved') targetId = res.id;
      }
      if (!targetId) continue;
      out.push({
        ...linkSource(id, ref),
        to: targetId,
      });
    }
    return out;
  };

  const getBacklinkEdges = (
    id: DocId,
    kind?: WorkspaceLinkKind
  ): WorkspaceGraphEdge[] => {
    const out: WorkspaceGraphEdge[] = [];
    for (const fromId of summaries.keys()) {
      for (const edge of getOutgoingEdges(fromId, kind)) {
        if (edge.to === id) out.push(edge);
      }
    }
    return out;
  };

  const hasPath = (
    start: DocId,
    target: DocId,
    opts?: Readonly<{ kind?: WorkspaceLinkKind; maxDepth?: number }>
  ): boolean => {
    const maxDepth = opts?.maxDepth ?? 64;
    const visited = new Set([start]);
    const queue = [{ depth: 0, id: start }];
    for (const { depth, id } of queue) {
      if (depth >= maxDepth) continue;
      for (const edge of getOutgoingEdges(id, opts?.kind)) {
        if (edge.to === target) return true;
        if (visited.has(edge.to)) continue;
        visited.add(edge.to);
        queue.push({ depth: depth + 1, id: edge.to });
      }
    }
    return false;
  };

  return {
    backlinks: (id, opts) => getBacklinkEdges(id, opts?.kind),
    hasCycle: (fromId, opts) => hasPath(fromId, fromId, opts),
    outgoing: (id, opts) => getOutgoingEdges(id, opts?.kind),
    reachable: (fromId, opts) => {
      const direction = opts?.direction ?? 'outgoing';
      const maxDepth = opts?.maxDepth ?? 64;
      const visited = new Set<DocId>([fromId]);
      const result: WorkspaceReachableNode[] = [];
      const queue: Array<{ depth: number; id: DocId }> = [
        { depth: 0, id: fromId },
      ];
      for (const cur of queue) {
        if (cur.depth >= maxDepth) continue;
        const edges =
          direction === 'incoming'
            ? getBacklinkEdges(cur.id, opts?.kind)
            : getOutgoingEdges(cur.id, opts?.kind);
        for (const edge of edges) {
          const nextId = direction === 'incoming' ? edge.from : edge.to;
          const isCycle = visited.has(nextId);
          result.push({
            cycle: isCycle,
            depth: cur.depth + 1,
            id: nextId,
            via: edge.kind,
          });
          if (!isCycle) {
            visited.add(nextId);
            queue.push({ depth: cur.depth + 1, id: nextId });
          }
        }
      }
      return result;
    },
    resolveAlias: resolveAliasTarget,
    unresolved: (fromId) => {
      const out: WorkspaceUnresolvedLink[] = [];
      const ids = fromId ? [fromId] : [...summaries.keys()];
      for (const id of ids) {
        const sum = summaries.get(id);
        if (!sum?.links) continue;
        for (const ref of sum.links) {
          if (ref.resolved) continue;
          if (resolveAliasTarget(ref.unresolvedTarget).status === 'resolved') {
            continue;
          }
          out.push({
            ...linkSource(id, ref),
            target: ref.unresolvedTarget,
          });
        }
      }
      return out;
    },
    wouldCreateCycle: (fromId, toId, opts) =>
      fromId === toId || hasPath(toId, fromId, opts),
  };
}

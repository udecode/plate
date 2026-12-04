import type {
  DocId,
  DocSummary,
  WorkspaceAliasResolution,
  WorkspaceGraphEdge,
  WorkspaceGraphReader,
  WorkspaceLinkKind,
  WorkspaceReachableNode,
  WorkspaceUnresolvedLink,
} from './types';
import { parseDocId } from './url';

const DEFAULT_MAX_DEPTH = 16;

/** Normalizes a title or alias string for deterministic cross-peer lookup. */
export const normalizeAliasKey = (value: string): string =>
  value.normalize('NFC').trim().toLowerCase();

export type GraphMutationDelta = Readonly<{
  changedAliasKeys: ReadonlySet<string>;
  changedBacklinkTargets: ReadonlySet<DocId>;
  changedOutgoingDocs: ReadonlySet<DocId>;
  changedSummaryIds: ReadonlySet<DocId>;
  unresolvedChanged: boolean;
}>;

const filterEdgesByKind = (
  edges: readonly WorkspaceGraphEdge[],
  kind?: WorkspaceLinkKind
): readonly WorkspaceGraphEdge[] => {
  if (!kind) return edges;

  return Object.freeze(edges.filter((edge) => edge.kind === kind));
};

const edgeSort = (a: WorkspaceGraphEdge, b: WorkspaceGraphEdge): number => {
  if (a.from !== b.from) return a.from < b.from ? -1 : 1;
  if (a.to !== b.to) return a.to < b.to ? -1 : 1;
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  const aBlock = a.blockId ?? '';
  const bBlock = b.blockId ?? '';

  if (aBlock !== bBlock) return aBlock < bBlock ? -1 : 1;

  return 0;
};

const unresolvedSort = (
  a: WorkspaceUnresolvedLink,
  b: WorkspaceUnresolvedLink
): number => {
  if (a.from !== b.from) return a.from < b.from ? -1 : 1;
  if (a.target !== b.target) return a.target < b.target ? -1 : 1;
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;

  return 0;
};

const collectAliasKeysForSummary = (summary: DocSummary): Set<string> => {
  const keys = new Set<string>();
  const titleKey = normalizeAliasKey(summary.title);

  if (titleKey.length > 0) keys.add(titleKey);
  for (const alias of summary.aliases) {
    const key = normalizeAliasKey(alias);

    if (key.length > 0) keys.add(key);
  }

  return keys;
};

/**
 * Incremental workspace graph maintaining normalized summaries, alias lookup,
 * resolved outgoing/backlink edges, and dynamic unresolved-link re-resolution.
 */
export class WorkspaceGraphStore {
  private readonly summaries = new Map<DocId, DocSummary>();
  private readonly aliasKeysByDoc = new Map<DocId, Set<string>>();
  private readonly aliasToDocs = new Map<string, Set<DocId>>();
  private readonly unresolvedKeysByDoc = new Map<DocId, Set<string>>();
  private readonly unresolvedWaiters = new Map<string, Set<DocId>>();
  private readonly outgoingByDoc = new Map<
    DocId,
    readonly WorkspaceGraphEdge[]
  >();
  private readonly backlinksByTarget = new Map<
    DocId,
    Map<DocId, readonly WorkspaceGraphEdge[]>
  >();
  private readonly backlinkCache = new Map<
    DocId,
    readonly WorkspaceGraphEdge[]
  >();
  private readonly unresolvedByDoc = new Map<
    DocId,
    readonly WorkspaceUnresolvedLink[]
  >();
  private allUnresolvedCache: readonly WorkspaceUnresolvedLink[] | null = null;
  private allDocsCache: readonly DocSummary[] | null = null;

  /** Deterministic count of edge recomputations for formal work-count checks. */
  public recomputeCount = 0;

  getSummary(id: DocId): DocSummary | null {
    return this.summaries.get(id) ?? null;
  }

  hasSummary(id: DocId): boolean {
    return this.summaries.has(id);
  }

  listSummaries(): readonly DocSummary[] {
    if (this.allDocsCache === null) {
      const list = [...this.summaries.values()].sort((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0
      );

      this.allDocsCache = Object.freeze(list);
    }

    return this.allDocsCache;
  }

  resolveAlias(target: string): WorkspaceAliasResolution {
    const directId = parseDocId(target);

    if (directId !== null && this.summaries.has(directId)) {
      return Object.freeze({ id: directId, status: 'resolved' });
    }

    const key = normalizeAliasKey(target);

    if (key.length === 0) {
      return Object.freeze({ status: 'unresolved' });
    }

    const matches = this.aliasToDocs.get(key);

    if (!matches || matches.size === 0) {
      return Object.freeze({ status: 'unresolved' });
    }
    if (matches.size === 1) {
      const only = matches.values().next().value as DocId;

      return Object.freeze({ id: only, status: 'resolved' });
    }

    const sorted = [...matches].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    return Object.freeze({
      ids: Object.freeze(sorted) as readonly [DocId, DocId, ...DocId[]],
      status: 'ambiguous',
    });
  }

  applyBatch(
    upserts: readonly DocSummary[],
    deletes: readonly DocId[]
  ): GraphMutationDelta {
    const changedSummaryIds = new Set<DocId>();
    const changedAliasKeys = new Set<string>();
    const changedOutgoingDocs = new Set<DocId>();
    const changedBacklinkTargets = new Set<DocId>();
    let unresolvedChanged = false;

    const docsNeedingRecompute = new Set<DocId>();

    // 1. Update summary map and alias inverted index.
    for (const docId of deletes) {
      const prev = this.summaries.get(docId);

      if (!prev) continue;
      this.summaries.delete(docId);
      changedSummaryIds.add(docId);
      this.allDocsCache = null;

      const oldKeys = this.aliasKeysByDoc.get(docId);

      if (oldKeys) {
        for (const key of oldKeys) {
          const set = this.aliasToDocs.get(key);

          if (set) {
            set.delete(docId);
            if (set.size === 0) this.aliasToDocs.delete(key);
          }
          changedAliasKeys.add(key);
        }
        this.aliasKeysByDoc.delete(docId);
      }

      // Also track docId itself as a key for direct-id waiters.
      changedAliasKeys.add(normalizeAliasKey(docId));
      this.removeDocEdges(
        docId,
        changedOutgoingDocs,
        changedBacklinkTargets,
        () => {
          unresolvedChanged = true;
        }
      );
    }

    for (const summary of upserts) {
      const docId = summary.id;
      const hadPrev = this.summaries.has(docId);
      const oldKeys = this.aliasKeysByDoc.get(docId) ?? new Set<string>();
      const nextKeys = collectAliasKeysForSummary(summary);

      this.summaries.set(docId, summary);
      changedSummaryIds.add(docId);
      this.allDocsCache = null;

      for (const oldKey of oldKeys) {
        if (!nextKeys.has(oldKey)) {
          const set = this.aliasToDocs.get(oldKey);

          if (set) {
            set.delete(docId);
            if (set.size === 0) this.aliasToDocs.delete(oldKey);
          }
          changedAliasKeys.add(oldKey);
        }
      }
      for (const nextKey of nextKeys) {
        if (!oldKeys.has(nextKey)) {
          let set = this.aliasToDocs.get(nextKey);

          if (!set) {
            set = new Set();
            this.aliasToDocs.set(nextKey, set);
          }
          set.add(docId);
          changedAliasKeys.add(nextKey);
        }
      }
      this.aliasKeysByDoc.set(docId, nextKeys);
      if (!hadPrev) {
        changedAliasKeys.add(normalizeAliasKey(docId));
      }
      docsNeedingRecompute.add(docId);
    }

    // 2. Find any existing doc whose unresolved/alias-derived links depend on changed alias keys.
    for (const aliasKey of changedAliasKeys) {
      const waiters = this.unresolvedWaiters.get(aliasKey);

      if (waiters) {
        for (const waitingDocId of waiters) {
          if (this.summaries.has(waitingDocId)) {
            docsNeedingRecompute.add(waitingDocId);
          }
        }
      }
    }

    // 3. Recompute outgoing/backlink/unresolved sets only for affected docs.
    for (const docId of docsNeedingRecompute) {
      const summary = this.summaries.get(docId);

      if (!summary) continue;
      this.recomputeDocEdges(
        summary,
        changedOutgoingDocs,
        changedBacklinkTargets,
        () => {
          unresolvedChanged = true;
        }
      );
    }

    if (unresolvedChanged) {
      this.allUnresolvedCache = null;
    }

    return Object.freeze({
      changedAliasKeys,
      changedBacklinkTargets,
      changedOutgoingDocs,
      changedSummaryIds,
      unresolvedChanged,
    });
  }

  private removeDocEdges(
    docId: DocId,
    changedOutgoingDocs: Set<DocId>,
    changedBacklinkTargets: Set<DocId>,
    markUnresolvedChanged: () => void
  ): void {
    const prevOutgoing = this.outgoingByDoc.get(docId);

    if (prevOutgoing) {
      for (const edge of prevOutgoing) {
        const bySource = this.backlinksByTarget.get(edge.to);

        if (bySource) {
          bySource.delete(docId);
          if (bySource.size === 0) this.backlinksByTarget.delete(edge.to);
        }
        this.backlinkCache.delete(edge.to);
        changedBacklinkTargets.add(edge.to);
      }
      this.outgoingByDoc.delete(docId);
      changedOutgoingDocs.add(docId);
    }

    const prevUnresolved = this.unresolvedByDoc.get(docId);

    if (prevUnresolved && prevUnresolved.length > 0) {
      markUnresolvedChanged();
    }
    this.unresolvedByDoc.delete(docId);

    const prevKeys = this.unresolvedKeysByDoc.get(docId);

    if (prevKeys) {
      for (const key of prevKeys) {
        const waiters = this.unresolvedWaiters.get(key);

        if (waiters) {
          waiters.delete(docId);
          if (waiters.size === 0) this.unresolvedWaiters.delete(key);
        }
      }
      this.unresolvedKeysByDoc.delete(docId);
    }
  }

  private recomputeDocEdges(
    summary: DocSummary,
    changedOutgoingDocs: Set<DocId>,
    changedBacklinkTargets: Set<DocId>,
    markUnresolvedChanged: () => void
  ): void {
    this.recomputeCount += 1;
    const docId = summary.id;

    // Clear old edges/waiters for this doc.
    const prevOutgoing = this.outgoingByDoc.get(docId);

    if (prevOutgoing) {
      for (const edge of prevOutgoing) {
        const bySource = this.backlinksByTarget.get(edge.to);

        if (bySource) {
          bySource.delete(docId);
          if (bySource.size === 0) this.backlinksByTarget.delete(edge.to);
        }
        this.backlinkCache.delete(edge.to);
        changedBacklinkTargets.add(edge.to);
      }
    }

    const prevWaitKeys = this.unresolvedKeysByDoc.get(docId);

    if (prevWaitKeys) {
      for (const key of prevWaitKeys) {
        const waiters = this.unresolvedWaiters.get(key);

        if (waiters) {
          waiters.delete(docId);
          if (waiters.size === 0) this.unresolvedWaiters.delete(key);
        }
      }
    }

    const nextOutgoing: WorkspaceGraphEdge[] = [];
    const nextUnresolved: WorkspaceUnresolvedLink[] = [];
    const nextWaitKeys = new Set<string>();

    for (const link of summary.links) {
      if (link.resolved) {
        nextOutgoing.push(
          Object.freeze({
            from: docId,
            kind: link.kind,
            to: link.targetId,
            ...(link.blockId !== undefined ? { blockId: link.blockId } : {}),
            ...(link.label !== undefined ? { label: link.label } : {}),
            ...(link.root !== undefined ? { root: link.root } : {}),
            ...(link.sourceBlockId !== undefined
              ? { sourceBlockId: link.sourceBlockId }
              : {}),
          })
        );
      } else {
        const waitKey = normalizeAliasKey(link.unresolvedTarget);

        if (waitKey.length > 0) {
          nextWaitKeys.add(waitKey);
        }
        const resolved = this.resolveAlias(link.unresolvedTarget);

        if (resolved.status === 'resolved') {
          nextOutgoing.push(
            Object.freeze({
              from: docId,
              kind: link.kind,
              to: resolved.id,
              ...(link.blockId !== undefined ? { blockId: link.blockId } : {}),
              ...(link.label !== undefined ? { label: link.label } : {}),
              ...(link.root !== undefined ? { root: link.root } : {}),
              ...(link.sourceBlockId !== undefined
                ? { sourceBlockId: link.sourceBlockId }
                : {}),
            })
          );
        } else {
          nextUnresolved.push(
            Object.freeze({
              from: docId,
              kind: link.kind,
              target: link.unresolvedTarget,
              ...(link.blockId !== undefined ? { blockId: link.blockId } : {}),
              ...(link.label !== undefined ? { label: link.label } : {}),
              ...(link.root !== undefined ? { root: link.root } : {}),
              ...(link.sourceBlockId !== undefined
                ? { sourceBlockId: link.sourceBlockId }
                : {}),
            })
          );
        }
      }
    }

    nextOutgoing.sort(edgeSort);
    nextUnresolved.sort(unresolvedSort);

    const frozenOutgoing = Object.freeze(nextOutgoing);
    const frozenUnresolved = Object.freeze(nextUnresolved);

    this.outgoingByDoc.set(docId, frozenOutgoing);
    changedOutgoingDocs.add(docId);

    // Group outgoing edges by target for O(1) backlink insertion.
    const byTarget = new Map<DocId, WorkspaceGraphEdge[]>();

    for (const edge of frozenOutgoing) {
      let arr = byTarget.get(edge.to);

      if (!arr) {
        arr = [];
        byTarget.set(edge.to, arr);
      }
      arr.push(edge);
    }
    for (const [targetId, edges] of byTarget) {
      let targetMap = this.backlinksByTarget.get(targetId);

      if (!targetMap) {
        targetMap = new Map();
        this.backlinksByTarget.set(targetId, targetMap);
      }
      targetMap.set(docId, Object.freeze(edges));
      this.backlinkCache.delete(targetId);
      changedBacklinkTargets.add(targetId);
    }

    const prevUnresolved = this.unresolvedByDoc.get(docId);

    if (
      (prevUnresolved?.length ?? 0) !== frozenUnresolved.length ||
      frozenUnresolved.some((item, index) => {
        const prev = prevUnresolved?.[index];

        return (
          !prev ||
          prev.target !== item.target ||
          prev.kind !== item.kind ||
          prev.blockId !== item.blockId ||
          prev.label !== item.label ||
          prev.root !== item.root ||
          prev.sourceBlockId !== item.sourceBlockId
        );
      })
    ) {
      markUnresolvedChanged();
    }
    if (frozenUnresolved.length > 0) {
      this.unresolvedByDoc.set(docId, frozenUnresolved);
    } else {
      this.unresolvedByDoc.delete(docId);
    }

    if (nextWaitKeys.size > 0) {
      this.unresolvedKeysByDoc.set(docId, nextWaitKeys);
      for (const key of nextWaitKeys) {
        let waiters = this.unresolvedWaiters.get(key);

        if (!waiters) {
          waiters = new Set();
          this.unresolvedWaiters.set(key, waiters);
        }
        waiters.add(docId);
      }
    } else {
      this.unresolvedKeysByDoc.delete(docId);
    }
  }

  outgoing(
    id: DocId,
    options?: Readonly<{ kind?: WorkspaceLinkKind }>
  ): readonly WorkspaceGraphEdge[] {
    const edges = this.outgoingByDoc.get(id) ?? Object.freeze([]);

    return filterEdgesByKind(edges, options?.kind);
  }

  backlinks(
    id: DocId,
    options?: Readonly<{ kind?: WorkspaceLinkKind }>
  ): readonly WorkspaceGraphEdge[] {
    let cached = this.backlinkCache.get(id);

    if (!cached) {
      const targetMap = this.backlinksByTarget.get(id);

      if (!targetMap || targetMap.size === 0) {
        cached = Object.freeze([]);
      } else {
        const combined: WorkspaceGraphEdge[] = [];

        for (const edges of targetMap.values()) {
          for (const edge of edges) combined.push(edge);
        }
        combined.sort(edgeSort);
        cached = Object.freeze(combined);
      }
      this.backlinkCache.set(id, cached);
    }

    return filterEdgesByKind(cached, options?.kind);
  }

  unresolved(fromId?: DocId): readonly WorkspaceUnresolvedLink[] {
    if (fromId !== undefined) {
      return this.unresolvedByDoc.get(fromId) ?? Object.freeze([]);
    }
    if (this.allUnresolvedCache === null) {
      const combined: WorkspaceUnresolvedLink[] = [];

      for (const list of this.unresolvedByDoc.values()) {
        for (const item of list) combined.push(item);
      }
      combined.sort(unresolvedSort);
      this.allUnresolvedCache = Object.freeze(combined);
    }

    return this.allUnresolvedCache;
  }

  reachable(
    fromId: DocId,
    options?: Readonly<{
      direction?: 'incoming' | 'outgoing';
      kind?: WorkspaceLinkKind;
      maxDepth?: number;
    }>
  ): readonly WorkspaceReachableNode[] {
    const direction = options?.direction ?? 'outgoing';
    const maxDepth = Math.max(
      0,
      Math.min(options?.maxDepth ?? DEFAULT_MAX_DEPTH, 256)
    );
    const kind = options?.kind;

    if (maxDepth === 0) return Object.freeze([]);

    const visited = new Set<DocId>([fromId]);
    const results: WorkspaceReachableNode[] = [];
    const queue: Array<Readonly<{ depth: number; id: DocId }>> = [
      { depth: 0, id: fromId },
    ];

    for (const current of queue) {
      if (current.depth >= maxDepth) continue;

      const edges =
        direction === 'incoming'
          ? this.backlinks(current.id, { kind })
          : this.outgoing(current.id, { kind });

      for (const edge of edges) {
        const nextId = direction === 'incoming' ? edge.from : edge.to;

        if (nextId === fromId) {
          results.push(
            Object.freeze({
              cycle: true,
              depth: current.depth + 1,
              id: nextId,
              via: edge.kind,
            })
          );
          continue;
        }
        if (visited.has(nextId)) continue;
        visited.add(nextId);
        results.push(
          Object.freeze({
            cycle: false,
            depth: current.depth + 1,
            id: nextId,
            via: edge.kind,
          })
        );
        queue.push({ depth: current.depth + 1, id: nextId });
      }
    }

    return Object.freeze(results);
  }

  hasCycle(
    fromId: DocId,
    options?: Readonly<{ kind?: WorkspaceLinkKind; maxDepth?: number }>
  ): boolean {
    const maxDepth = Math.max(
      0,
      Math.min(options?.maxDepth ?? DEFAULT_MAX_DEPTH, 256)
    );

    if (maxDepth === 0) return false;
    const kind = options?.kind;
    const visiting = new Set<DocId>();
    const minDepthSeen = new Map<DocId, number>();

    const dfs = (id: DocId, depth: number): boolean => {
      if (depth >= maxDepth) return false;
      visiting.add(id);

      const edges = this.outgoing(id, { kind });

      for (const edge of edges) {
        const nextId = edge.to;

        if (visiting.has(nextId)) {
          visiting.delete(id);

          return true;
        }
        const prevDepth = minDepthSeen.get(nextId);

        if (prevDepth !== undefined && prevDepth <= depth + 1) continue;
        minDepthSeen.set(nextId, depth + 1);
        if (dfs(nextId, depth + 1)) {
          visiting.delete(id);

          return true;
        }
      }

      visiting.delete(id);

      return false;
    };

    minDepthSeen.set(fromId, 0);

    return dfs(fromId, 0);
  }

  wouldCreateCycle(
    fromId: DocId,
    toId: DocId,
    options?: Readonly<{ kind?: WorkspaceLinkKind; maxDepth?: number }>
  ): boolean {
    if (fromId === toId) return true;
    const nodes = this.reachable(toId, {
      direction: 'outgoing',
      kind: options?.kind,
      maxDepth: options?.maxDepth,
    });

    return nodes.some((node) => node.id === fromId);
  }

  /** Builds a read-only `WorkspaceGraphReader` view over this store. */
  asReader(): WorkspaceGraphReader {
    return Object.freeze({
      backlinks: (id, options) => this.backlinks(id, options),
      hasCycle: (fromId, options) => this.hasCycle(fromId, options),
      outgoing: (id, options) => this.outgoing(id, options),
      reachable: (fromId, options) => this.reachable(fromId, options),
      resolveAlias: (target) => this.resolveAlias(target),
      unresolved: (fromId) => this.unresolved(fromId),
      wouldCreateCycle: (fromId, toId, options) =>
        this.wouldCreateCycle(fromId, toId, options),
    });
  }

  /** Creates an independent cloned graph store for `WorkspaceBranch` staged overlays. */
  clone(): WorkspaceGraphStore {
    const copy = new WorkspaceGraphStore();

    copy.applyBatch(this.listSummaries(), []);
    copy.recomputeCount = 0;

    return copy;
  }
}

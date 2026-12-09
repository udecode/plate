import type { Element, NodeKey } from '../index';
import {
  canonicalQueryKey,
  compareDiagnostics,
  matchesDiagnosticQuery,
  sameDiagnosticInput,
  targetBlockId,
  targetBlockKey,
} from './store-match';
import type {
  Diagnostic,
  DiagnosticAction,
  DiagnosticActionProvider,
  DiagnosticFeedSnapshot,
  DiagnosticInput,
  DiagnosticProducer,
  DiagnosticQuery,
  DiagnosticSeverityCounts,
  DiagnosticStore,
  DiagnosticStoreChange,
} from './types';

type InternalStoreExtras = Readonly<{
  getBlockDiagnostics: (
    docId: string,
    blockKey: NodeKey
  ) => readonly Diagnostic[];
  getBlockIdDiagnostics: (
    docId: string,
    blockId: string
  ) => readonly Diagnostic[];
  getCheckedBlock: (diagnosticId: string) => Element | undefined;
  setCheckedBlock: (diagnosticId: string, block: Element) => void;
  updateBlockTarget: (
    diagnosticId: string,
    block: Element,
    target: Diagnostic['target']
  ) => Diagnostic | undefined;
}>;

const STORE_EXTRAS = new WeakMap<DiagnosticStore, InternalStoreExtras>();

export const getDiagnosticStoreExtras = (
  store: DiagnosticStore
): InternalStoreExtras | undefined => STORE_EXTRAS.get(store);

const EMPTY_DIAGNOSTICS: readonly Diagnostic[] = Object.freeze([]);
const EMPTY_COUNTS: DiagnosticSeverityCounts = Object.freeze({
  error: 0,
  hint: 0,
  info: 0,
  total: 0,
  warning: 0,
});

const DOC_SCOPE_KEY = '';

type OwnerDocBucket = {
  counts: { error: number; hint: number; info: number; warning: number };
  generation: number;
  scopes: Map<string, readonly Diagnostic[]>;
};

/** Create a standalone `(owner, docId)`-namespaced `DiagnosticStore` with opaque IDs, producer leases, severity counts, and lazy action resolution. */
export const createDiagnosticStore = (): DiagnosticStore => {
  let version = 0;
  let nextIdSeq = 0;
  let batchDepth = 0;
  let batchDirty = false;
  let batchAllNodes = false;
  const batchDocIds = new Set<string>();
  const batchOwners = new Set<string>();
  const batchNodeKeys = new Set<NodeKey>();

  const byOwnerDoc = new Map<string, OwnerDocBucket>();
  const ownerDocsByOwner = new Map<string, Set<string>>();
  const ownerDocsByDoc = new Map<string, Set<string>>();
  const byId = new Map<string, Diagnostic>();
  const byDocBlockKey = new Map<string, Map<NodeKey, Set<Diagnostic>>>();
  const byDocBlockId = new Map<string, Map<string, Set<Diagnostic>>>();
  const checkedBlockById = new Map<string, Element>();
  const actionProviders = new Map<string, Set<DiagnosticActionProvider>>();
  const listeners = new Set<(change: DiagnosticStoreChange) => void>();

  let cachedSnapshotVersion = -1;
  const snapshotCache = new Map<string, DiagnosticFeedSnapshot>();

  const ownerDocKey = (owner: string, docId: string) =>
    `${owner}\u0000${docId}`;

  const invalidateCache = () => {
    snapshotCache.clear();
    cachedSnapshotVersion = version;
  };

  const emitOrQueue = (
    owner: string | null,
    docId: string | null,
    nodeKeys: 'all' | readonly NodeKey[]
  ) => {
    batchDirty = true;
    if (owner !== null) batchOwners.add(owner);
    if (docId !== null) batchDocIds.add(docId);
    if (nodeKeys === 'all') {
      batchAllNodes = true;
      batchNodeKeys.clear();
    } else if (!batchAllNodes) {
      for (const key of nodeKeys) batchNodeKeys.add(key);
    }

    if (batchDepth > 0) return;

    flushBatch();
  };

  const flushBatch = () => {
    if (!batchDirty) return;

    version += 1;
    invalidateCache();
    const change: DiagnosticStoreChange = Object.freeze({
      docIds: Object.freeze([...batchDocIds]),
      nodeKeys: batchAllNodes ? 'all' : Object.freeze([...batchNodeKeys]),
      owners: Object.freeze([...batchOwners]),
      version,
    });

    batchDirty = false;
    batchAllNodes = false;
    batchDocIds.clear();
    batchOwners.clear();
    batchNodeKeys.clear();

    for (const listener of [...listeners]) listener(change);
  };

  const ensureBucketIndexed = (owner: string, docId: string) => {
    let docs = ownerDocsByOwner.get(owner);

    if (!docs) {
      docs = new Set();
      ownerDocsByOwner.set(owner, docs);
    }
    docs.add(docId);

    let owners = ownerDocsByDoc.get(docId);

    if (!owners) {
      owners = new Set();
      ownerDocsByDoc.set(docId, owners);
    }
    owners.add(owner);
  };

  const getOrCreateBucket = (owner: string, docId: string): OwnerDocBucket => {
    const key = ownerDocKey(owner, docId);
    let bucket = byOwnerDoc.get(key);

    if (!bucket) {
      bucket = {
        counts: { error: 0, hint: 0, info: 0, warning: 0 },
        generation: 1,
        scopes: new Map(),
      };
      byOwnerDoc.set(key, bucket);
    }
    ensureBucketIndexed(owner, docId);

    return bucket;
  };

  const indexAdd = (diag: Diagnostic, bucket: OwnerDocBucket) => {
    byId.set(diag.id, diag);
    bucket.counts[diag.severity] += 1;

    const bKey = targetBlockKey(diag.target);

    if (bKey !== undefined) {
      let byBlock = byDocBlockKey.get(diag.docId);

      if (!byBlock) {
        byBlock = new Map();
        byDocBlockKey.set(diag.docId, byBlock);
      }

      let set = byBlock.get(bKey);

      if (!set) {
        set = new Set();
        byBlock.set(bKey, set);
      }
      set.add(diag);
    }

    const bId = targetBlockId(diag.target);

    if (bId !== undefined) {
      let byBlock = byDocBlockId.get(diag.docId);

      if (!byBlock) {
        byBlock = new Map();
        byDocBlockId.set(diag.docId, byBlock);
      }

      let set = byBlock.get(bId);

      if (!set) {
        set = new Set();
        byBlock.set(bId, set);
      }
      set.add(diag);
    }
  };

  const indexRemove = (diag: Diagnostic, bucket: OwnerDocBucket) => {
    byId.delete(diag.id);
    checkedBlockById.delete(diag.id);
    bucket.counts[diag.severity] -= 1;

    const bKey = targetBlockKey(diag.target);

    if (bKey !== undefined) {
      const byBlock = byDocBlockKey.get(diag.docId);
      const set = byBlock?.get(bKey);

      if (set) {
        set.delete(diag);
        if (set.size === 0) byBlock?.delete(bKey);
        if (byBlock && byBlock.size === 0) byDocBlockKey.delete(diag.docId);
      }
    }

    const bId = targetBlockId(diag.target);

    if (bId !== undefined) {
      const byBlock = byDocBlockId.get(diag.docId);
      const set = byBlock?.get(bId);

      if (set) {
        set.delete(diag);
        if (set.size === 0) byBlock?.delete(bId);
        if (byBlock && byBlock.size === 0) byDocBlockId.delete(diag.docId);
      }
    }
  };

  const materialize = (
    owner: string,
    docId: string,
    input: DiagnosticInput
  ): Diagnostic => {
    nextIdSeq += 1;
    const hasProvider = (actionProviders.get(owner)?.size ?? 0) > 0;

    return Object.freeze({
      actions: Object.freeze([...(input.actions ?? [])]),
      ...(input.code !== undefined ? { code: input.code } : {}),
      ...(input.data !== undefined ? { data: input.data } : {}),
      docId,
      hasLazyActions: Boolean(input.hasLazyActions || hasProvider),
      id: `d:${nextIdSeq}`,
      ...(input.matchedText !== undefined
        ? { matchedText: input.matchedText }
        : {}),
      message: input.message,
      owner,
      severity: input.severity,
      ...(input.source !== undefined ? { source: input.source } : {}),
      ...(input.tags !== undefined
        ? { tags: Object.freeze([...input.tags]) }
        : {}),
      target: input.target,
    });
  };

  const writeScope = (
    owner: string,
    docId: string,
    scopeKey: string,
    inputs: readonly DiagnosticInput[],
    replaceAllScopes: boolean
  ): readonly Diagnostic[] => {
    const key = ownerDocKey(owner, docId);
    const existingBucket = byOwnerDoc.get(key);

    if (inputs.length === 0 && !existingBucket) {
      return EMPTY_DIAGNOSTICS;
    }

    const bucket = getOrCreateBucket(owner, docId);
    const prevList = bucket.scopes.get(scopeKey);

    if (
      !replaceAllScopes &&
      prevList &&
      prevList.length === inputs.length &&
      prevList.every((item, index) => sameDiagnosticInput(item, inputs[index]))
    ) {
      return prevList;
    }

    if (
      replaceAllScopes &&
      bucket.scopes.size === 1 &&
      prevList &&
      prevList.length === inputs.length &&
      prevList.every((item, index) => sameDiagnosticInput(item, inputs[index]))
    ) {
      return prevList;
    }

    const touchedKeys = new Set<NodeKey>();
    let needsAllRefresh = replaceAllScopes;

    if (replaceAllScopes) {
      for (const list of bucket.scopes.values()) {
        for (const old of list) indexRemove(old, bucket);
      }
      bucket.scopes.clear();
    } else if (prevList) {
      for (const old of prevList) {
        const bk = targetBlockKey(old.target);

        if (bk !== undefined) touchedKeys.add(bk);
        else needsAllRefresh = true;
        indexRemove(old, bucket);
      }
      bucket.scopes.delete(scopeKey);
    }

    const created =
      inputs.length > 0
        ? Object.freeze(inputs.map((input) => materialize(owner, docId, input)))
        : EMPTY_DIAGNOSTICS;

    if (created.length > 0) {
      bucket.scopes.set(scopeKey, created);
      for (const diag of created) {
        indexAdd(diag, bucket);
        const bk = targetBlockKey(diag.target);

        if (bk !== undefined) touchedKeys.add(bk);
        else needsAllRefresh = true;
      }
    }

    if (scopeKey !== DOC_SCOPE_KEY && !needsAllRefresh) {
      touchedKeys.add(scopeKey as NodeKey);
    }

    if (bucket.scopes.size === 0 && !replaceAllScopes) {
      cleanupEmptyBucket(owner, docId, bucket);
    } else if (bucket.scopes.size === 0 && replaceAllScopes) {
      cleanupEmptyBucket(owner, docId, bucket);
    }

    emitOrQueue(
      owner,
      docId,
      needsAllRefresh || touchedKeys.size === 0 ? 'all' : [...touchedKeys]
    );

    return created;
  };

  const cleanupEmptyBucket = (
    owner: string,
    docId: string,
    bucket: OwnerDocBucket
  ) => {
    if (bucket.scopes.size > 0) return;

    const docs = ownerDocsByOwner.get(owner);

    docs?.delete(docId);
    if (docs && docs.size === 0) ownerDocsByOwner.delete(owner);

    const owners = ownerDocsByDoc.get(docId);

    owners?.delete(owner);
    if (owners && owners.size === 0) ownerDocsByDoc.delete(docId);
  };

  const clearBucket = (owner: string, docId: string): boolean => {
    const key = ownerDocKey(owner, docId);
    const bucket = byOwnerDoc.get(key);

    if (!bucket) return false;

    // Bump generation before clearing so any active producer lease becomes stale immediately.
    bucket.generation += 1;

    let removedAny = false;

    for (const list of bucket.scopes.values()) {
      for (const old of list) {
        indexRemove(old, bucket);
        removedAny = true;
      }
    }
    bucket.scopes.clear();
    cleanupEmptyBucket(owner, docId, bucket);

    if (removedAny) {
      emitOrQueue(owner, docId, 'all');
    }

    return removedAny;
  };

  const computeSnapshot = (query?: DiagnosticQuery): DiagnosticFeedSnapshot => {
    if (cachedSnapshotVersion !== version) {
      invalidateCache();
    }

    const cacheKey = canonicalQueryKey(query);
    const cached = snapshotCache.get(cacheKey);

    if (cached) return cached;

    let candidates: Iterable<Diagnostic>;

    if (query?.blockKey !== undefined && typeof query.docId === 'string') {
      candidates =
        byDocBlockKey.get(query.docId)?.get(query.blockKey) ??
        EMPTY_DIAGNOSTICS;
    } else if (
      typeof query?.owner === 'string' &&
      typeof query?.docId === 'string'
    ) {
      const bucket = byOwnerDoc.get(ownerDocKey(query.owner, query.docId));

      if (!bucket) {
        candidates = EMPTY_DIAGNOSTICS;
      } else {
        const list: Diagnostic[] = [];

        for (const items of bucket.scopes.values()) list.push(...items);
        candidates = list;
      }
    } else if (typeof query?.docId === 'string') {
      const owners = ownerDocsByDoc.get(query.docId);

      if (!owners) {
        candidates = EMPTY_DIAGNOSTICS;
      } else {
        const list: Diagnostic[] = [];

        for (const owner of owners) {
          const bucket = byOwnerDoc.get(ownerDocKey(owner, query.docId));

          if (!bucket) continue;
          for (const items of bucket.scopes.values()) list.push(...items);
        }
        candidates = list;
      }
    } else if (typeof query?.owner === 'string') {
      const docs = ownerDocsByOwner.get(query.owner);

      if (!docs) {
        candidates = EMPTY_DIAGNOSTICS;
      } else {
        const list: Diagnostic[] = [];

        for (const docId of docs) {
          const bucket = byOwnerDoc.get(ownerDocKey(query.owner, docId));

          if (!bucket) continue;
          for (const items of bucket.scopes.values()) list.push(...items);
        }
        candidates = list;
      }
    } else {
      candidates = byId.values();
    }

    const matched: Diagnostic[] = [];
    let error = 0;
    let warning = 0;
    let info = 0;
    let hint = 0;

    for (const diag of candidates) {
      if (!matchesDiagnosticQuery(diag, query)) continue;
      matched.push(diag);
      switch (diag.severity) {
        case 'error': {
          error += 1;
          break;
        }
        case 'warning': {
          warning += 1;
          break;
        }
        case 'info': {
          info += 1;
          break;
        }
        case 'hint': {
          hint += 1;
          break;
        }
      }
    }

    matched.sort(compareDiagnostics);

    const snapshot: DiagnosticFeedSnapshot = Object.freeze({
      counts:
        matched.length === 0
          ? EMPTY_COUNTS
          : Object.freeze({
              error,
              hint,
              info,
              total: matched.length,
              warning,
            }),
      diagnostics:
        matched.length === 0 ? EMPTY_DIAGNOSTICS : Object.freeze(matched),
      version,
    });

    snapshotCache.set(cacheKey, snapshot);

    return snapshot;
  };

  const batch = <TResult>(fn: () => TResult): TResult => {
    batchDepth += 1;
    try {
      return fn();
    } finally {
      batchDepth -= 1;
      if (batchDepth === 0) flushBatch();
    }
  };

  const openProducer = (owner: string, docId: string): DiagnosticProducer => {
    const bucket = getOrCreateBucket(owner, docId);

    bucket.generation += 1;
    const leaseGeneration = bucket.generation;
    let closed = false;

    const isActive = (): boolean => {
      if (closed) return false;
      const current = byOwnerDoc.get(ownerDocKey(owner, docId));

      return current === bucket && current.generation === leaseGeneration;
    };

    return Object.freeze({
      batch: <TResult>(fn: () => TResult) => batch(fn),
      clear: () => {
        if (!isActive()) return false;

        let removedAny = false;

        for (const list of bucket.scopes.values()) {
          for (const old of list) {
            indexRemove(old, bucket);
            removedAny = true;
          }
        }
        bucket.scopes.clear();
        if (removedAny) {
          emitOrQueue(owner, docId, 'all');
        }

        return removedAny;
      },
      close: () => {
        if (closed) return;
        closed = true;
        if (bucket.generation === leaseGeneration) {
          bucket.generation += 1;
        }
      },
      deleteBlock: (blockKey: NodeKey) => {
        if (!isActive()) return false;
        const prev = bucket.scopes.get(blockKey);

        if (!prev) return false;

        for (const old of prev) indexRemove(old, bucket);
        bucket.scopes.delete(blockKey);
        emitOrQueue(owner, docId, [blockKey]);

        return true;
      },
      docId,
      isActive,
      owner,
      set: (diagnostics: readonly DiagnosticInput[]) => {
        if (!isActive()) return EMPTY_DIAGNOSTICS;

        return writeScope(owner, docId, DOC_SCOPE_KEY, diagnostics, true);
      },
      setBlock: (
        blockKey: NodeKey,
        diagnostics: readonly DiagnosticInput[]
      ) => {
        if (!isActive()) return EMPTY_DIAGNOSTICS;

        return writeScope(owner, docId, blockKey, diagnostics, false);
      },
    });
  };

  const store: DiagnosticStore = Object.freeze({
    batch,
    clear: (filter) =>
      batch(() => {
        if (
          !filter ||
          (filter.owner === undefined && filter.docId === undefined)
        ) {
          let changed = false;

          for (const key of [...byOwnerDoc.keys()]) {
            const sep = key.indexOf('\u0000');
            const owner = key.slice(0, sep);
            const docId = key.slice(sep + 1);

            if (clearBucket(owner, docId)) changed = true;
          }

          return changed;
        }

        if (filter.owner !== undefined && filter.docId !== undefined) {
          return clearBucket(filter.owner, filter.docId);
        }

        let changed = false;

        if (filter.owner !== undefined) {
          const docs = [...(ownerDocsByOwner.get(filter.owner) ?? [])];

          for (const docId of docs) {
            if (clearBucket(filter.owner, docId)) changed = true;
          }
        } else if (filter.docId !== undefined) {
          const owners = [...(ownerDocsByDoc.get(filter.docId) ?? [])];

          for (const owner of owners) {
            if (clearBucket(owner, filter.docId)) changed = true;
          }
        }

        return changed;
      }),
    counts: (query) => computeSnapshot(query).counts,
    docIds: (owner) => {
      if (owner !== undefined) {
        return Object.freeze([...(ownerDocsByOwner.get(owner) ?? [])].sort());
      }

      return Object.freeze([...ownerDocsByDoc.keys()].sort());
    },
    get: (id) => byId.get(id),
    openProducer,
    owners: (docId) => {
      if (docId !== undefined) {
        return Object.freeze([...(ownerDocsByDoc.get(docId) ?? [])].sort());
      }

      return Object.freeze([...ownerDocsByOwner.keys()].sort());
    },
    query: (query) => computeSnapshot(query).diagnostics,
    registerActionProvider: (owner, provider) => {
      let set = actionProviders.get(owner);

      if (!set) {
        set = new Set();
        actionProviders.set(owner, set);
      }
      set.add(provider);

      return () => {
        const current = actionProviders.get(owner);

        if (!current) return;
        current.delete(provider);
        if (current.size === 0) actionProviders.delete(owner);
      };
    },
    resolveActions: async (diagnosticOrId, context = {}) => {
      const diag =
        typeof diagnosticOrId === 'string'
          ? byId.get(diagnosticOrId)
          : diagnosticOrId;

      if (!diag) return [];
      if (context.signal?.aborted) return [];

      const providers = [...(actionProviders.get(diag.owner) ?? [])];
      const merged: DiagnosticAction[] = [...diag.actions];
      const seenIds = new Set(merged.map((action) => action.id));

      for (const provider of providers) {
        if (context.signal?.aborted) return [];
        const extra = await provider(diag, context);

        if (context.signal?.aborted) return [];
        for (const action of extra) {
          if (seenIds.has(action.id)) continue;
          seenIds.add(action.id);
          merged.push(action);
        }
      }

      return Object.freeze(merged);
    },
    set: (owner, docId, diagnostics) => {
      const bucket = byOwnerDoc.get(ownerDocKey(owner, docId));

      if (bucket) {
        bucket.generation += 1;
      }

      return writeScope(owner, docId, DOC_SCOPE_KEY, diagnostics, true);
    },
    snapshot: (query) => computeSnapshot(query),
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
  });

  STORE_EXTRAS.set(
    store,
    Object.freeze({
      getBlockDiagnostics: (docId: string, blockKey: NodeKey) => {
        const set = byDocBlockKey.get(docId)?.get(blockKey);

        return set && set.size > 0 ? [...set] : EMPTY_DIAGNOSTICS;
      },
      getBlockIdDiagnostics: (docId: string, blockId: string) => {
        const set = byDocBlockId.get(docId)?.get(blockId);

        return set && set.size > 0 ? [...set] : EMPTY_DIAGNOSTICS;
      },
      getCheckedBlock: (diagnosticId: string) =>
        checkedBlockById.get(diagnosticId),
      setCheckedBlock: (diagnosticId: string, block: Element) => {
        if (byId.has(diagnosticId)) {
          checkedBlockById.set(diagnosticId, block);
        }
      },
      updateBlockTarget: (
        diagnosticId: string,
        block: Element,
        target: Diagnostic['target']
      ) => {
        const prev = byId.get(diagnosticId);

        if (!prev) return undefined;
        const bucket = byOwnerDoc.get(ownerDocKey(prev.owner, prev.docId));

        if (!bucket) return undefined;

        for (const [scopeKey, list] of bucket.scopes.entries()) {
          const idx = list.indexOf(prev);

          if (idx === -1) continue;
          indexRemove(prev, bucket);
          const updated: Diagnostic = Object.freeze({ ...prev, target });
          const nextList = [...list];

          nextList[idx] = updated;
          bucket.scopes.set(scopeKey, Object.freeze(nextList));
          indexAdd(updated, bucket);
          checkedBlockById.set(updated.id, block);
          const bk = targetBlockKey(updated.target);

          emitOrQueue(prev.owner, prev.docId, bk !== undefined ? [bk] : 'all');

          return updated;
        }

        return undefined;
      },
    })
  );

  return store;
};

import type { Element, NodeKey, RootKey } from '../index';
import {
  type Diagnostic,
  type DiagnosticAction,
  type DiagnosticActionProvider,
  type DiagnosticFeedSnapshot,
  type DiagnosticInput,
  type DiagnosticProducer,
  type DiagnosticQuery,
  type DiagnosticSeverityCounts,
  type DiagnosticStore,
  type DiagnosticStoreChange,
  type DiagnosticTarget,
  SEVERITY_RANK,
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

const targetBlockKey = (target: DiagnosticTarget): NodeKey | undefined =>
  target.kind === 'block-text' || target.kind === 'node'
    ? target.blockKey
    : undefined;

const targetBlockId = (target: DiagnosticTarget): string | undefined =>
  target.kind === 'block-text'
    ? target.blockId
    : target.kind === 'node'
      ? target.nodeId
      : target.kind === 'quote'
        ? target.anchor.hint?.start.elementId
        : undefined;

const targetRoot = (target: DiagnosticTarget): RootKey | undefined =>
  target.kind === 'quote' ? target.anchor.root : target.root;

const sameActions = (
  a: readonly DiagnosticAction[],
  b: readonly DiagnosticAction[]
): boolean =>
  a.length === b.length &&
  a.every((left, index) => {
    const right = b[index];

    if (
      left.id !== right.id ||
      left.title !== right.title ||
      left.kind !== right.kind ||
      left.isPreferred !== right.isPreferred ||
      left.edit.kind !== right.edit.kind
    ) {
      return false;
    }

    if (
      left.edit.kind === 'replace-text' &&
      right.edit.kind === 'replace-text'
    ) {
      return (
        left.edit.text === right.edit.text &&
        left.edit.preserveMarks === right.edit.preserveMarks
      );
    }

    if (left.edit.kind === 'custom' && right.edit.kind === 'custom') {
      return left.edit.apply === right.edit.apply;
    }

    return false;
  });

const samePath = (a?: readonly number[], b?: readonly number[]): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.length === b.length &&
    a.every((value, index) => value === b[index]));

const sameTarget = (a: DiagnosticTarget, b: DiagnosticTarget): boolean => {
  if (a.kind !== b.kind) return false;

  switch (a.kind) {
    case 'block-text': {
      const other = b as typeof a;

      return (
        a.blockKey === other.blockKey &&
        a.blockId === other.blockId &&
        a.start === other.start &&
        a.end === other.end &&
        a.root === other.root &&
        a.quote?.quote.exact === other.quote?.quote.exact
      );
    }
    case 'document': {
      return a.root === (b as typeof a).root;
    }
    case 'node': {
      const other = b as typeof a;

      return (
        a.blockKey === other.blockKey &&
        a.nodeId === other.nodeId &&
        a.root === other.root &&
        samePath(a.path, other.path)
      );
    }
    case 'quote': {
      const other = b as typeof a;

      return (
        a.anchor.root === other.anchor.root &&
        a.anchor.quote.exact === other.anchor.quote.exact &&
        a.anchor.quote.prefix === other.anchor.quote.prefix &&
        a.anchor.quote.suffix === other.anchor.quote.suffix &&
        a.anchor.hint?.start.elementId === other.anchor.hint?.start.elementId &&
        a.anchor.hint?.start.offset === other.anchor.hint?.start.offset
      );
    }
    case 'range': {
      const other = b as typeof a;

      return (
        a.root === other.root &&
        a.range.anchor.offset === other.range.anchor.offset &&
        a.range.focus.offset === other.range.focus.offset &&
        samePath(a.range.anchor.path, other.range.anchor.path) &&
        samePath(a.range.focus.path, other.range.focus.path)
      );
    }
    default: {
      return false;
    }
  }
};

const sameDiagnosticInput = (
  existing: Diagnostic,
  input: DiagnosticInput
): boolean =>
  existing.severity === input.severity &&
  existing.message === input.message &&
  existing.code === input.code &&
  existing.source === input.source &&
  existing.matchedText === input.matchedText &&
  existing.hasLazyActions === Boolean(input.hasLazyActions) &&
  sameTarget(existing.target, input.target) &&
  sameActions(existing.actions, input.actions ?? []) &&
  (existing.tags?.length ?? 0) === (input.tags?.length ?? 0) &&
  (existing.tags ?? []).every((tag, idx) => tag === input.tags?.[idx]) &&
  existing.data === input.data;

const toStringList = (
  value?: string | readonly string[]
): readonly string[] | null => {
  if (value === undefined) return null;

  return typeof value === 'string' ? [value] : value;
};

const canonicalQueryKey = (query?: DiagnosticQuery): string => {
  if (!query) return '';

  const parts: string[] = [];

  if (query.docId !== undefined) {
    const docs = toStringList(query.docId) ?? [];

    parts.push(`d:${[...docs].sort().join('\u0001')}`);
  }
  if (query.owner !== undefined) {
    const owners = toStringList(query.owner) ?? [];

    parts.push(`o:${[...owners].sort().join('\u0001')}`);
  }
  if (query.severity !== undefined) {
    const sevs =
      typeof query.severity === 'string' ? [query.severity] : query.severity;

    parts.push(`s:${[...sevs].sort().join('\u0001')}`);
  }
  if (query.minSeverity !== undefined) parts.push(`m:${query.minSeverity}`);
  if (query.code !== undefined) parts.push(`c:${query.code}`);
  if (query.blockKey !== undefined) parts.push(`b:${query.blockKey}`);
  if (query.root !== undefined) parts.push(`r:${query.root}`);

  return parts.join('\u0002');
};

const compareDiagnostics = (a: Diagnostic, b: Diagnostic): number => {
  if (a.docId !== b.docId) return a.docId < b.docId ? -1 : 1;

  const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];

  if (sevDiff !== 0) return sevDiff;
  if (a.owner !== b.owner) return a.owner < b.owner ? -1 : 1;

  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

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

  const matchesQuery = (diag: Diagnostic, query?: DiagnosticQuery): boolean => {
    if (!query) return true;

    if (query.docId !== undefined) {
      if (typeof query.docId === 'string') {
        if (diag.docId !== query.docId) return false;
      } else if (!query.docId.includes(diag.docId)) {
        return false;
      }
    }

    if (query.owner !== undefined) {
      if (typeof query.owner === 'string') {
        if (diag.owner !== query.owner) return false;
      } else if (!query.owner.includes(diag.owner)) {
        return false;
      }
    }

    if (query.severity !== undefined) {
      if (typeof query.severity === 'string') {
        if (diag.severity !== query.severity) return false;
      } else if (!query.severity.includes(diag.severity)) {
        return false;
      }
    }

    if (
      query.minSeverity !== undefined &&
      SEVERITY_RANK[diag.severity] < SEVERITY_RANK[query.minSeverity]
    ) {
      return false;
    }

    if (query.code !== undefined && diag.code !== query.code) return false;

    if (
      query.blockKey !== undefined &&
      targetBlockKey(diag.target) !== query.blockKey
    ) {
      return false;
    }

    if (query.root !== undefined) {
      const diagRoot = targetRoot(diag.target);

      if (diagRoot !== query.root) return false;
    }

    return true;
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
      if (!matchesQuery(diag, query)) continue;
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
    })
  );

  return store;
};

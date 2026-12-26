import {
  type Commit,
  type Editor,
  type ElementNode,
  type Point,
  selectionGet,
} from '../core';
import { comparePoints } from '../core/clone';
import {
  type CollectedDiagnosticBlock,
  collectDiagnosticBlocks,
  DIAGNOSTICS_CONTROLLERS,
  orderRangePoints,
  resolveDiagnosticTarget,
} from './actions';
import {
  type BlockDiagnosticInput,
  type Diagnostic,
  type DiagnosticAction,
  type DiagnosticActionProvider,
  type DiagnosticAnalyzer,
  type DiagnosticInput,
  type DiagnosticQuery,
  type DiagnosticsController,
  type DiagnosticSeverityCounts,
  type DiagnosticsPluginOptions,
  type DiagnosticStore,
  type DiagnosticStoreChange,
  SEVERITY_RANK,
} from './types';

function computeCounts(
  diagnostics: readonly Diagnostic[]
): DiagnosticSeverityCounts {
  let error = 0;
  let hint = 0;
  let info = 0;
  let warning = 0;
  for (const d of diagnostics) {
    if (d.severity === 'error') error += 1;
    else if (d.severity === 'warning') warning += 1;
    else if (d.severity === 'info') info += 1;
    else hint += 1;
  }
  return Object.freeze({
    error,
    hint,
    info,
    total: diagnostics.length,
    warning,
  });
}

function matchesFilter<T>(
  value: T,
  filter: T | readonly T[] | undefined
): boolean {
  if (filter === undefined) return true;
  return Array.isArray(filter) ? filter.includes(value) : filter === value;
}

function matchesQuery(d: Diagnostic, query?: DiagnosticQuery): boolean {
  if (!query) return true;
  if (query.code !== undefined && d.code !== query.code) return false;
  if (!matchesFilter(d.docId, query.docId)) return false;
  if (!matchesFilter(d.owner, query.owner)) return false;
  if (!matchesFilter(d.severity, query.severity)) return false;
  if (
    query.minSeverity !== undefined &&
    SEVERITY_RANK[d.severity] < SEVERITY_RANK[query.minSeverity]
  ) {
    return false;
  }
  return true;
}

function isPromiseLike<T>(v: unknown): v is PromiseLike<T> {
  return Boolean(
    v &&
    (typeof v === 'object' || typeof v === 'function') &&
    typeof (v as { readonly then?: unknown }).then === 'function'
  );
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** Creates an in-memory diagnostic store supporting producers, queries, and subscriptions. */
export function createDiagnosticStore(): DiagnosticStore {
  const buckets = new Map<string, readonly Diagnostic[]>();
  const byId = new Map<string, Diagnostic>();
  const actionProviders = new Map<string, Set<DiagnosticActionProvider>>();
  const listeners = new Set<(change: DiagnosticStoreChange) => void>();
  let ver = 0;
  let idCounter = 0;
  let batchDepth = 0;
  let pendingChange = false;
  const pendingOwners = new Set<string>();
  const pendingDocIds = new Set<string>();

  const notifyListeners = (
    owners: readonly string[],
    docIds: readonly string[]
  ) => {
    const change: DiagnosticStoreChange = Object.freeze({
      docIds: Object.freeze([...docIds]),
      nodeKeys: 'all',
      owners: Object.freeze([...owners]),
      version: ver,
    });
    for (const l of listeners) l(change);
  };

  const emitChange = (owners: readonly string[], docIds: readonly string[]) => {
    ver += 1;
    if (batchDepth > 0) {
      pendingChange = true;
      for (const o of owners) pendingOwners.add(o);
      for (const doc of docIds) pendingDocIds.add(doc);
      return;
    }
    notifyListeners(owners, docIds);
  };

  const rebuildIndex = () => {
    byId.clear();
    for (const list of buckets.values()) {
      for (const d of list) byId.set(d.id, d);
    }
  };

  const listAll = (): readonly Diagnostic[] => {
    const out: Diagnostic[] = [];
    for (const list of buckets.values()) out.push(...list);
    return out;
  };

  const stampInputs = (
    owner: string,
    docId: string,
    inputs: readonly DiagnosticInput[]
  ): Diagnostic[] =>
    inputs.map((input) => {
      idCounter += 1;
      return Object.freeze({
        actions: Object.freeze([...(input.actions ?? [])]),
        ...(input.code !== undefined ? { code: input.code } : {}),
        ...(input.data !== undefined ? { data: input.data } : {}),
        docId,
        hasLazyActions: Boolean(input.hasLazyActions),
        id: `diag_${idCounter}`,
        ...(input.matchedText !== undefined
          ? { matchedText: input.matchedText }
          : {}),
        message: input.message,
        owner,
        ...(input.target.kind === 'range' ? { range: input.target.range } : {}),
        severity: input.severity,
        ...(input.source !== undefined ? { source: input.source } : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        target: input.target,
      });
    });

  const getDiagnosticBlockKey = (diag: Diagnostic): string | undefined =>
    diag.target.kind === 'block-text' || diag.target.kind === 'node'
      ? diag.target.blockKey
      : undefined;

  const commitBucket = (
    key: string,
    owner: string,
    docId: string,
    next: readonly Diagnostic[]
  ) => {
    if (next.length === 0) {
      buckets.delete(key);
    } else {
      buckets.set(key, Object.freeze(next));
    }
    rebuildIndex();
    emitChange([owner], [docId]);
  };

  const setBucket = (
    owner: string,
    docId: string,
    inputs: readonly DiagnosticInput[]
  ): readonly Diagnostic[] => {
    const key = `${owner}\0${docId}`;
    const stamped = stampInputs(owner, docId, inputs);
    buckets.set(key, Object.freeze(stamped));
    rebuildIndex();
    emitChange([owner], [docId]);
    return stamped;
  };

  const setBlockBucket = (
    owner: string,
    docId: string,
    blockKey: string,
    inputs: readonly DiagnosticInput[]
  ): readonly Diagnostic[] => {
    const key = `${owner}\0${docId}`;
    const existing = buckets.get(key) ?? [];
    const kept = existing.filter((d) => getDiagnosticBlockKey(d) !== blockKey);
    const hadForBlock = kept.length !== existing.length;
    const stamped = stampInputs(owner, docId, inputs);
    if (!hadForBlock && stamped.length === 0) return [];
    commitBucket(key, owner, docId, [...kept, ...stamped]);
    return stamped;
  };

  const deleteBlockBucket = (
    owner: string,
    docId: string,
    blockKey: string
  ): boolean => {
    const key = `${owner}\0${docId}`;
    const existing = buckets.get(key);
    if (!existing) return false;
    const kept = existing.filter((d) => getDiagnosticBlockKey(d) !== blockKey);
    if (kept.length === existing.length) return false;
    commitBucket(key, owner, docId, kept);
    return true;
  };

  const store: DiagnosticStore = {
    batch: (fn) => {
      batchDepth += 1;
      try {
        return fn();
      } finally {
        batchDepth -= 1;
        if (batchDepth === 0 && pendingChange) {
          pendingChange = false;
          const owners = [...pendingOwners];
          const docIds = [...pendingDocIds];
          pendingOwners.clear();
          pendingDocIds.clear();
          notifyListeners(owners, docIds);
        }
      }
    },
    clear: (filter) => {
      const ownerFilter = typeof filter === 'string' ? filter : filter?.owner;
      const docFilter =
        typeof filter === 'object' && filter !== null
          ? filter.docId
          : undefined;
      let removed = false;
      const owners: string[] = [];
      const docIds: string[] = [];
      for (const key of [...buckets.keys()]) {
        const [owner, docId] = key.split('\0');
        if (
          (ownerFilter === undefined || owner === ownerFilter) &&
          (docFilter === undefined || docId === docFilter)
        ) {
          buckets.delete(key);
          owners.push(owner);
          docIds.push(docId);
          removed = true;
        }
      }
      if (removed) {
        rebuildIndex();
        emitChange(owners, docIds);
      }
      return removed;
    },
    counts: (query) => computeCounts(store.query(query)),
    docIds: (owner) => {
      const out = new Set<string>();
      for (const key of buckets.keys()) {
        const [o, docId] = key.split('\0');
        if (owner === undefined || o === owner) out.add(docId);
      }
      return [...out];
    },
    get: (id) => byId.get(id),
    getAll: listAll,
    getBySource: (source) =>
      listAll().filter((d) => d.owner === source || d.source === source),
    openProducer: (owner, docId) => {
      let active = true;
      return {
        batch: (fn) => store.batch(fn),
        clear: () => (active ? store.clear({ docId, owner }) : false),
        close: () => {
          active = false;
        },
        deleteBlock: (blockKey) =>
          active ? deleteBlockBucket(owner, docId, blockKey) : false,
        docId,
        isActive: () => active,
        owner,
        set: (diagnostics) =>
          active ? setBucket(owner, docId, diagnostics) : [],
        setBlock: (blockKey, diagnostics) =>
          active ? setBlockBucket(owner, docId, blockKey, diagnostics) : [],
      };
    },
    owners: (docId) => {
      const out = new Set<string>();
      for (const key of buckets.keys()) {
        const [o, d] = key.split('\0');
        if (docId === undefined || d === docId) out.add(o);
      }
      return [...out];
    },
    query: (query) => listAll().filter((d) => matchesQuery(d, query)),
    registerActionProvider: (owner, provider) => {
      let set = actionProviders.get(owner);
      if (!set) {
        set = new Set();
        actionProviders.set(owner, set);
      }
      set.add(provider);
      return () => {
        set?.delete(provider);
      };
    },
    resolveActions: async (diagnosticOrId, context = {}) => {
      const diag =
        typeof diagnosticOrId === 'string'
          ? byId.get(diagnosticOrId)
          : diagnosticOrId;
      if (!diag) return [];
      const resolved: DiagnosticAction[] = [...diag.actions];
      const providers = actionProviders.get(diag.owner);
      if (providers) {
        for (const provider of providers) {
          const extra = await provider(diag, context);
          resolved.push(...extra);
        }
      }
      return resolved;
    },
    set: (owner, docIdOrDiagnostics, diagnostics) => {
      if (typeof docIdOrDiagnostics === 'string') {
        return setBucket(owner, docIdOrDiagnostics, diagnostics ?? []);
      }
      return setBucket(owner, 'default', docIdOrDiagnostics);
    },
    snapshot: (query) => {
      const diagnostics = store.query(query);
      return Object.freeze({
        counts: computeCounts(diagnostics),
        diagnostics,
        version: ver,
      });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => ver,
  };

  return store;
}

/** Creates a diagnostics controller bound to an editor or diagnostic store. */
export function createDiagnosticsController(
  editorOrStore?: Editor | DiagnosticStore,
  options?: DiagnosticsPluginOptions
): DiagnosticsController {
  const isStore =
    editorOrStore !== undefined &&
    typeof (editorOrStore as DiagnosticStore).openProducer === 'function';
  const editor =
    !isStore && editorOrStore !== undefined
      ? (editorOrStore as Editor)
      : undefined;
  const store = isStore
    ? (editorOrStore as DiagnosticStore)
    : (options?.store ?? createDiagnosticStore());
  const docId = options?.docId ?? editor?.id ?? 'default';
  const targetRoot = options?.root;
  let analyzers: readonly DiagnosticAnalyzer[] = options?.analyzers
    ? [...options.analyzers]
    : [];
  let active = true;
  let disposed = false;
  let initialized = false;
  let version = 0;
  let lastError: Error | null = null;
  let runAbort: AbortController | null = null;
  let runSeq = 0;
  const dismissed = new Set<string>();
  const stateListeners = new Set<() => void>();
  let actionProviderCleanups: Array<() => void> = [];
  let knownOwners = new Set<string>();
  type BlockSnapshot = { readonly block: ElementNode; readonly text: string };
  let lastBlocksByKey = new Map<string, BlockSnapshot>();
  const evaluatedBlockOwners = new Set<string>();

  const notifyState = () => {
    version += 1;
    for (const l of [...stateListeners]) l();
  };

  const syncActionProviders = () => {
    for (const cleanup of actionProviderCleanups) cleanup();
    actionProviderCleanups = [];
    for (const analyzer of analyzers) {
      if (typeof analyzer.resolveActions === 'function') {
        actionProviderCleanups.push(
          store.registerActionProvider(analyzer.owner, analyzer.resolveActions)
        );
      }
    }
  };

  const convertBlockResults = (
    blk: CollectedDiagnosticBlock,
    items: Iterable<BlockDiagnosticInput>
  ): DiagnosticInput[] => {
    const out: DiagnosticInput[] = [];
    for (const item of items) {
      const start = Math.max(0, Math.min(blk.text.length, item.start));
      const end = Math.max(start, Math.min(blk.text.length, item.end));
      if (end <= start) continue;
      const matchedText = blk.text.slice(start, end);
      out.push({
        ...(item.actions ? { actions: item.actions } : {}),
        ...(item.code !== undefined ? { code: item.code } : {}),
        ...(item.data !== undefined ? { data: item.data } : {}),
        ...(item.hasLazyActions !== undefined
          ? { hasLazyActions: item.hasLazyActions }
          : {}),
        matchedText,
        message: item.message,
        severity: item.severity,
        ...(item.source !== undefined ? { source: item.source } : {}),
        ...(item.tags !== undefined ? { tags: item.tags } : {}),
        target: Object.freeze({
          ...(blk.blockId !== undefined ? { blockId: blk.blockId } : {}),
          blockKey: blk.blockKey,
          end,
          kind: 'block-text' as const,
          ...(options?.captureQuotes
            ? { quote: Object.freeze({ exact: matchedText }) }
            : {}),
          ...(blk.root !== undefined ? { root: blk.root } : {}),
          start,
        }),
      });
    }
    return out;
  };

  const evaluateBlockAnalyzer = (
    analyzer: Extract<DiagnosticAnalyzer, { readonly scope: 'block' }>,
    targetEditor: Editor,
    blk: CollectedDiagnosticBlock,
    signal: AbortSignal,
    syncOut: DiagnosticInput[],
    promisesOut: Array<Promise<readonly DiagnosticInput[]>>
  ): void => {
    try {
      const raw = analyzer.check({
        block: blk.block,
        ...(blk.blockId !== undefined ? { blockId: blk.blockId } : {}),
        blockKey: blk.blockKey,
        docId,
        editor: targetEditor,
        path: blk.path,
        ...(blk.root !== undefined ? { root: blk.root } : {}),
        signal,
        text: blk.text,
      });
      if (isPromiseLike<Iterable<BlockDiagnosticInput>>(raw)) {
        promisesOut.push(
          Promise.resolve(raw).then((items) => convertBlockResults(blk, items))
        );
      } else {
        syncOut.push(...convertBlockResults(blk, raw));
      }
    } catch (error) {
      lastError = toError(error);
    }
  };

  const runEvaluation = (commit?: Commit): void => {
    if (disposed) return;
    initialized = true;
    runAbort?.abort();
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    runAbort = controller;
    const signal = controller?.signal ?? ({ aborted: false } as AbortSignal);
    runSeq += 1;
    const seq = runSeq;
    syncActionProviders();

    if (!editor || !active) {
      notifyState();
      return;
    }

    const blocks = collectDiagnosticBlocks(editor, targetRoot);
    const isIncremental = commit !== undefined && lastBlocksByKey.size > 0;
    const dirtyBlockKeySet = new Set<string>();
    const currentBlockKeys = new Set<string>();
    for (const blk of blocks) {
      currentBlockKeys.add(blk.blockKey);
      const prev = lastBlocksByKey.get(blk.blockKey);
      if (
        !isIncremental ||
        !prev ||
        prev.block !== blk.block ||
        prev.text !== blk.text
      ) {
        dirtyBlockKeySet.add(blk.blockKey);
      }
    }
    const removedBlockKeys: string[] = [];
    if (isIncremental) {
      for (const prevKey of lastBlocksByKey.keys()) {
        if (!currentBlockKeys.has(prevKey)) removedBlockKeys.push(prevKey);
      }
    }
    const nextBlocksByKey = new Map<string, BlockSnapshot>();
    for (const blk of blocks) {
      nextBlocksByKey.set(blk.blockKey, { block: blk.block, text: blk.text });
    }
    lastBlocksByKey = nextBlocksByKey;
    const dirtyBlockKeys = [...dirtyBlockKeySet];
    const byOwner = new Map<string, DiagnosticAnalyzer[]>();
    for (const analyzer of analyzers) {
      let group = byOwner.get(analyzer.owner);
      if (!group) {
        group = [];
        byOwner.set(analyzer.owner, group);
      }
      group.push(analyzer);
    }

    const nextOwners = new Set(byOwner.keys());
    const staleOwners: string[] = [];
    for (const prevOwner of knownOwners) {
      if (!nextOwners.has(prevOwner)) {
        staleOwners.push(prevOwner);
        evaluatedBlockOwners.delete(prevOwner);
      }
    }
    knownOwners = nextOwners;

    const syncResults = new Map<string, DiagnosticInput[]>();
    const incrementalBlockUpdates = new Map<
      string,
      {
        readonly removed: readonly string[];
        readonly updated: ReadonlyMap<string, readonly DiagnosticInput[]>;
      }
    >();
    const asyncOwners: Array<{
      readonly owner: string;
      readonly promises: Array<Promise<readonly DiagnosticInput[]>>;
      readonly syncSeed: DiagnosticInput[];
    }> = [];
    const asyncIncrementalBlocks: Array<{
      readonly blockKey: string;
      readonly owner: string;
      readonly promises: Array<Promise<readonly DiagnosticInput[]>>;
      readonly syncSeed: DiagnosticInput[];
    }> = [];

    for (const [owner, ownerAnalyzers] of byOwner.entries()) {
      const allBlockScope = ownerAnalyzers.every((a) => a.scope === 'block');
      if (isIncremental && allBlockScope && evaluatedBlockOwners.has(owner)) {
        const updated = new Map<string, DiagnosticInput[]>();
        for (const blk of blocks) {
          if (!dirtyBlockKeySet.has(blk.blockKey)) continue;
          const blkSync: DiagnosticInput[] = [];
          const blkPromises: Array<Promise<readonly DiagnosticInput[]>> = [];
          for (const analyzer of ownerAnalyzers) {
            if (analyzer.scope !== 'block') continue;
            evaluateBlockAnalyzer(
              analyzer,
              editor,
              blk,
              signal,
              blkSync,
              blkPromises
            );
          }
          updated.set(blk.blockKey, blkSync);
          if (blkPromises.length > 0) {
            asyncIncrementalBlocks.push({
              blockKey: blk.blockKey,
              owner,
              promises: blkPromises,
              syncSeed: blkSync,
            });
          }
        }
        incrementalBlockUpdates.set(owner, {
          removed: removedBlockKeys,
          updated,
        });
        continue;
      }

      const syncSeed: DiagnosticInput[] = [];
      const promises: Array<Promise<readonly DiagnosticInput[]>> = [];

      for (const analyzer of ownerAnalyzers) {
        if (analyzer.scope === 'block') {
          for (const blk of blocks) {
            evaluateBlockAnalyzer(
              analyzer,
              editor,
              blk,
              signal,
              syncSeed,
              promises
            );
          }
        } else {
          try {
            const raw = analyzer.check({
              ...(commit ? { changed: commit.changed } : {}),
              dirtyBlockKeys,
              docId,
              editor,
              ...(targetRoot !== undefined ? { root: targetRoot } : {}),
              signal,
            });
            if (isPromiseLike<Iterable<DiagnosticInput>>(raw)) {
              promises.push(Promise.resolve(raw).then((items) => [...items]));
            } else {
              syncSeed.push(...raw);
            }
          } catch (error) {
            lastError = toError(error);
          }
        }
      }

      if (allBlockScope) {
        evaluatedBlockOwners.add(owner);
      } else {
        evaluatedBlockOwners.delete(owner);
      }

      syncResults.set(owner, syncSeed);
      if (promises.length > 0) {
        asyncOwners.push({ owner, promises, syncSeed });
      }
    }

    lastError = null;
    store.batch(() => {
      for (const stale of staleOwners) {
        store.clear({ docId, owner: stale });
      }
      for (const [owner, inputs] of syncResults.entries()) {
        store.set(owner, docId, inputs);
      }
      for (const [owner, delta] of incrementalBlockUpdates.entries()) {
        const producer = store.openProducer(owner, docId);
        for (const removedKey of delta.removed) {
          producer.deleteBlock(removedKey);
        }
        for (const [blockKey, inputs] of delta.updated.entries()) {
          producer.setBlock(blockKey, inputs);
        }
        producer.close();
      }
    });
    notifyState();

    const settleAsync = (
      promises: ReadonlyArray<Promise<readonly DiagnosticInput[]>>,
      syncSeed: readonly DiagnosticInput[],
      publish: (merged: readonly DiagnosticInput[]) => void
    ) => {
      void Promise.all(promises)
        .then((chunks) => {
          if (disposed || signal.aborted || seq !== runSeq) return;
          const merged = [...syncSeed];
          for (const chunk of chunks) merged.push(...chunk);
          publish(merged);
          notifyState();
        })
        .catch((error: unknown) => {
          if (disposed || signal.aborted || seq !== runSeq) return;
          lastError = toError(error);
          notifyState();
        });
    };

    for (const entry of asyncOwners) {
      settleAsync(entry.promises, entry.syncSeed, (merged) => {
        store.set(entry.owner, docId, merged);
      });
    }
    for (const entry of asyncIncrementalBlocks) {
      settleAsync(entry.promises, entry.syncSeed, (merged) => {
        const producer = store.openProducer(entry.owner, docId);
        producer.setBlock(entry.blockKey, merged);
        producer.close();
      });
    }
  };

  const ensureInitialized = () => {
    if (!initialized && active && !disposed) {
      runEvaluation();
    }
  };

  const getActiveDiagnostics = (): readonly Diagnostic[] => {
    ensureInitialized();
    return store.query({ docId }).filter((d) => !dismissed.has(d.id));
  };

  const resolveOrderedRangeDiagnostics = (targetEditor: Editor) => {
    const items: Array<{
      readonly diag: Diagnostic;
      readonly end: Point;
      readonly root?: string;
      readonly start: Point;
    }> = [];
    for (const diag of getActiveDiagnostics()) {
      const resolved = resolveDiagnosticTarget(targetEditor, diag);
      if (resolved.kind !== 'range') continue;
      const [start, end] = orderRangePoints(resolved.range);
      items.push({
        diag,
        end,
        ...(resolved.root !== undefined ? { root: resolved.root } : {}),
        start,
      });
    }
    items.sort(
      (a, b) => comparePoints(a.start, b.start) || comparePoints(a.end, b.end)
    );
    return items;
  };

  const controller: DiagnosticsController = {
    acquire: () => {
      active = true;
      ensureInitialized();
      notifyState();
      return () => {
        active = false;
        notifyState();
      };
    },
    at: () => {
      const list = getActiveDiagnostics();
      if (!editor) return list;
      const sel = selectionGet(editor);
      if (!sel || sel.kind !== 'text') return [];
      const [selStart, selEnd] = orderRangePoints(sel);
      const hits: Diagnostic[] = [];
      for (const diag of list) {
        const resolved = resolveDiagnosticTarget(editor, diag);
        if (resolved.kind !== 'range') continue;
        const [dStart, dEnd] = orderRangePoints(resolved.range);
        if (
          comparePoints(selStart, dEnd) <= 0 &&
          comparePoints(selEnd, dStart) >= 0
        ) {
          hits.push(diag);
        }
      }
      hits.sort(
        (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]
      );
      return hits;
    },
    beforePublish: () => {},
    clear: (source) => {
      store.clear(source ? { docId, owner: source } : { docId });
      notifyState();
    },
    clearDismissals: () => {
      dismissed.clear();
      notifyState();
    },
    diagnostics: () => getActiveDiagnostics(),
    dismiss: (id) => {
      if (dismissed.has(id)) return false;
      dismissed.add(id);
      notifyState();
      return true;
    },
    dispose: () => {
      disposed = true;
      active = false;
      runAbort?.abort();
      runAbort = null;
      for (const cleanup of actionProviderCleanups) cleanup();
      actionProviderCleanups = [];
      stateListeners.clear();
      if (editor && DIAGNOSTICS_CONTROLLERS.get(editor) === controller) {
        DIAGNOSTICS_CONTROLLERS.delete(editor);
      }
    },
    docId: () => docId,
    getDiagnostics: () => {
      ensureInitialized();
      return store.query({ docId });
    },
    handleCommit: (commit) => {
      if (!active || disposed) return;
      const docChanged =
        commit.docChanged || Boolean(commit.changed?.has?.('document'));
      if (docChanged) {
        runEvaluation(commit);
      }
    },
    moveInTx: (targetEditor, tx, delta) => {
      const items = resolveOrderedRangeDiagnostics(targetEditor);
      if (items.length === 0) return false;
      const sel = selectionGet(targetEditor);
      let target: (typeof items)[number] | undefined;
      if (!sel || sel.kind !== 'text') {
        target = delta > 0 ? items[0] : items.at(-1);
      } else {
        const [selStart, selEnd] = orderRangePoints(sel);
        const exactIdx = items.findIndex(
          (item) =>
            comparePoints(item.start, selStart) === 0 &&
            comparePoints(item.end, selEnd) === 0
        );
        if (exactIdx !== -1) {
          target = items[(exactIdx + delta + items.length) % items.length];
        } else if (delta > 0) {
          target =
            items.find((item) => comparePoints(item.start, selStart) > 0) ??
            items[0];
        } else {
          for (let i = items.length - 1; i >= 0; i -= 1) {
            if (comparePoints(items[i].start, selStart) < 0) {
              target = items[i];
              break;
            }
          }
          target ??= items.at(-1);
        }
      }
      if (!target) return false;
      tx.setSelection({
        anchor: { offset: target.start.offset, path: target.start.path },
        focus: { offset: target.end.offset, path: target.end.path },
        kind: 'text',
        ...(target.root !== undefined ? { root: target.root } : {}),
      });
      return true;
    },
    range: (id) => {
      ensureInitialized();
      const diag = store.get(id);
      if (!diag) return null;
      if (diag.target.kind === 'range') return diag.target.range;
      if (!editor) return diag.range ?? null;
      const resolved = resolveDiagnosticTarget(editor, diag);
      return resolved.kind === 'range' ? resolved.range : null;
    },
    registerAnalyzer: (_source, analyzer) => {
      analyzers = [...analyzers, analyzer];
      if (initialized && active) runEvaluation();
      return () => {
        analyzers = analyzers.filter((a) => a !== analyzer);
        if (initialized && active) runEvaluation();
      };
    },
    run: (nextAnalyzers) => {
      if (nextAnalyzers) {
        analyzers = [...nextAnalyzers];
      }
      runEvaluation();
    },
    selectInTx: (targetEditor, tx, id) => {
      ensureInitialized();
      const diag = store.get(id);
      if (!diag || dismissed.has(id)) return false;
      const resolved = resolveDiagnosticTarget(targetEditor, diag);
      if (resolved.kind !== 'range') return false;
      const [start, end] = orderRangePoints(resolved.range);
      tx.setSelection({
        anchor: { offset: start.offset, path: start.path },
        focus: { offset: end.offset, path: end.path },
        kind: 'text',
        ...(resolved.root !== undefined ? { root: resolved.root } : {}),
      });
      return true;
    },
    state: () => ({
      active,
      analyzers,
      error: lastError,
      version,
    }),
    store,
    subscribeState: (listener) => {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
  };
  return controller;
}

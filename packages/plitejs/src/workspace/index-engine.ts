import { assertClosedWorkspaceOptions, WorkspaceError } from './errors';
import {
  type GraphMutationDelta,
  normalizeAliasKey,
  type WorkspaceGraphStore,
} from './graph';
import type {
  DocId,
  DocSummary,
  WorkspaceBucketIndex,
  WorkspaceIndex,
  WorkspaceIndexContext,
  WorkspaceIndexKey,
  WorkspaceIndexReader,
  WorkspaceKeyedIndex,
} from './types';

const DEFAULT_MAX_KEYED_ENTRIES = 10_000;
const SINGLETON_ALLOWED_KEYS = new Set(['compute', 'equals', 'from', 'keyed']);
const KEYED_ALLOWED_KEYS = new Set([
  'compute',
  'equals',
  'from',
  'keyed',
  'maxEntries',
  'onCycle',
]);
const BUCKET_ALLOWED_KEYS = new Set(['from', 'keyed', 'keys']);

let nextIndexDefId = 0;

type SingletonIndexInternal = Readonly<{
  compute: (ctx: WorkspaceIndexContext) => unknown;
  defId: number;
  equals: (a: unknown, b: unknown) => boolean;
  kind: 'singleton';
  name: string;
}>;

type KeyedIndexInternal = Readonly<{
  compute: (ctx: WorkspaceIndexContext, key: WorkspaceIndexKey) => unknown;
  defId: number;
  equals: (a: unknown, b: unknown) => boolean;
  kind: 'keyed';
  maxEntries: number;
  name: string;
  onCycle?: (
    ctx: WorkspaceIndexContext,
    key: WorkspaceIndexKey,
    cycle: readonly string[]
  ) => unknown;
}>;

type BucketIndexInternal = Readonly<{
  defId: number;
  from: 'docs';
  keys: (summary: DocSummary) => readonly WorkspaceIndexKey[];
  kind: 'bucket';
  name: string;
}>;

type WorkspaceIndexInternalDef =
  | BucketIndexInternal
  | KeyedIndexInternal
  | SingletonIndexInternal;

const INDEX_REGISTRY = new WeakMap<object, WorkspaceIndexInternalDef>();

const getIndexDef = (handle: object): WorkspaceIndexInternalDef => {
  const def = INDEX_REGISTRY.get(handle);

  if (!def) {
    throw new TypeError(
      'Invalid workspace index handle. Create indexes with defineWorkspaceIndex().'
    );
  }

  return def;
};

function assertValidIndexKey(
  key: unknown,
  indexName: string
): asserts key is WorkspaceIndexKey {
  if (typeof key === 'string') return;
  if (typeof key === 'number' && Number.isFinite(key)) return;
  throw new TypeError(
    `Workspace index "${indexName}" key must be a string or finite number.`
  );
}

/**
 * Declares a reactive cross-document workspace index in one of three modes:
 * - **Singleton**: derived value over summaries and graph edges with Salsa early cutoff.
 * - **Keyed Salsa DAG**: memoized per `(string | number)` key with cycle detection and bounded LRU cache.
 * - **O(delta) Bucket**: inverted index mapping `DocSummary` keys to sorted `DocId[]` buckets incrementally.
 */
export function defineWorkspaceIndex<TValue>(
  name: string,
  spec: Readonly<{
    compute: (ctx: WorkspaceIndexContext) => TValue;
    equals?: (a: NoInfer<TValue>, b: NoInfer<TValue>) => boolean;
    from?: never;
    keyed?: never;
  }>
): WorkspaceIndex<TValue>;
export function defineWorkspaceIndex<TKey extends WorkspaceIndexKey, TValue>(
  name: string,
  spec: Readonly<{
    compute: (ctx: WorkspaceIndexContext, key: TKey) => TValue;
    equals?: (a: NoInfer<TValue>, b: NoInfer<TValue>) => boolean;
    from?: never;
    keyed: true;
    maxEntries?: number;
    onCycle?: (
      ctx: WorkspaceIndexContext,
      key: NoInfer<TKey>,
      cycle: readonly string[]
    ) => NoInfer<TValue>;
  }>
): WorkspaceKeyedIndex<TKey, TValue>;
export function defineWorkspaceIndex<TKey extends WorkspaceIndexKey>(
  name: string,
  spec: Readonly<{
    from: 'docs';
    keyed?: never;
    keys: (summary: DocSummary) => readonly TKey[];
  }>
): WorkspaceBucketIndex<TKey>;
export function defineWorkspaceIndex(
  name: string,
  spec: Record<string, unknown>
): object {
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new TypeError(
      'defineWorkspaceIndex requires a non-empty string name.'
    );
  }
  if (typeof spec !== 'object' || spec === null) {
    throw new TypeError(
      'defineWorkspaceIndex requires a specification object.'
    );
  }

  nextIndexDefId += 1;
  const defId = nextIndexDefId;
  const handle = Object.freeze({ name });

  if (spec.from === 'docs') {
    assertClosedWorkspaceOptions(
      spec,
      BUCKET_ALLOWED_KEYS,
      'defineWorkspaceIndex'
    );
    if (typeof spec.keys !== 'function') {
      throw new TypeError(
        `defineWorkspaceIndex("${name}") bucket mode requires a keys(summary) function.`
      );
    }
    INDEX_REGISTRY.set(handle, {
      defId,
      from: 'docs',
      keys: spec.keys as (summary: DocSummary) => readonly WorkspaceIndexKey[],
      kind: 'bucket',
      name,
    });

    return handle;
  }

  if (spec.keyed === true) {
    assertClosedWorkspaceOptions(
      spec,
      KEYED_ALLOWED_KEYS,
      'defineWorkspaceIndex'
    );
    if (typeof spec.compute !== 'function') {
      throw new TypeError(
        `defineWorkspaceIndex("${name}") keyed mode requires a compute(ctx, key) function.`
      );
    }
    const maxEntries =
      typeof spec.maxEntries === 'number' &&
      Number.isInteger(spec.maxEntries) &&
      spec.maxEntries > 0
        ? spec.maxEntries
        : DEFAULT_MAX_KEYED_ENTRIES;

    INDEX_REGISTRY.set(handle, {
      compute: spec.compute as (
        ctx: WorkspaceIndexContext,
        key: WorkspaceIndexKey
      ) => unknown,
      defId,
      equals:
        typeof spec.equals === 'function'
          ? (spec.equals as (a: unknown, b: unknown) => boolean)
          : Object.is,
      kind: 'keyed',
      maxEntries,
      name,
      onCycle:
        typeof spec.onCycle === 'function'
          ? (spec.onCycle as KeyedIndexInternal['onCycle'])
          : undefined,
    });

    return handle;
  }

  assertClosedWorkspaceOptions(
    spec,
    SINGLETON_ALLOWED_KEYS,
    'defineWorkspaceIndex'
  );
  if (typeof spec.compute !== 'function') {
    throw new TypeError(
      `defineWorkspaceIndex("${name}") requires a compute(ctx) function.`
    );
  }
  INDEX_REGISTRY.set(handle, {
    compute: spec.compute as (ctx: WorkspaceIndexContext) => unknown,
    defId,
    equals:
      typeof spec.equals === 'function'
        ? (spec.equals as (a: unknown, b: unknown) => boolean)
        : Object.is,
    kind: 'singleton',
    name,
  });

  return handle;
}

type IndexChannelDep =
  | Readonly<{ kind: 'all-docs'; rev: number }>
  | Readonly<{ kind: 'alias'; key: string; rev: number }>
  | Readonly<{ kind: 'backlinks'; id: DocId; rev: number }>
  | Readonly<{
      kind: 'bucket';
      def: BucketIndexInternal;
      key: WorkspaceIndexKey;
      rev: number;
    }>
  | Readonly<{ kind: 'doc'; id: DocId; rev: number }>
  | Readonly<{
      kind: 'index';
      def: KeyedIndexInternal | SingletonIndexInternal;
      key: WorkspaceIndexKey | undefined;
      changedAt: number;
    }>
  | Readonly<{ kind: 'outgoing'; id: DocId; rev: number }>
  | Readonly<{ kind: 'unresolved'; rev: number }>;

type MemoEntry = {
  changedAt: number;
  deps: IndexChannelDep[];
  value: unknown;
  verifiedAt: number;
};

type LiveBucketState = {
  byDoc: Map<DocId, Set<WorkspaceIndexKey>>;
  byKey: Map<WorkspaceIndexKey, Set<DocId>>;
  cacheByKey: Map<WorkspaceIndexKey, readonly DocId[]>;
  revByKey: Map<WorkspaceIndexKey, number>;
};

type SubscribedTarget = {
  def: WorkspaceIndexInternalDef;
  key: WorkspaceIndexKey | undefined;
  lastValue: unknown;
  listeners: Set<() => void>;
};

const EMPTY_DOC_IDS: readonly DocId[] = Object.freeze([]);

/**
 * Salsa-style demand-driven workspace index runtime supporting early cutoff,
 * O(delta) inverted buckets, targeted subscriptions, and isolated branch caches.
 */
export class WorkspaceIndexRuntime {
  private revision = 1;
  private allDocsRev = 1;
  private unresolvedRev = 1;
  private readonly docRevs = new Map<DocId, number>();
  private readonly outgoingRevs = new Map<DocId, number>();
  private readonly backlinkRevs = new Map<DocId, number>();
  private readonly aliasRevs = new Map<string, number>();

  private readonly singletonMemo = new WeakMap<
    SingletonIndexInternal,
    MemoEntry
  >();
  private readonly keyedMemo = new WeakMap<
    KeyedIndexInternal,
    Map<WorkspaceIndexKey, MemoEntry>
  >();
  private readonly buckets = new Map<BucketIndexInternal, LiveBucketState>();
  private readonly subscriptions = new Map<string, SubscribedTarget>();
  private readonly activeStack: Array<Readonly<{ id: string; label: string }>> =
    [];

  /** Deterministic evaluation counter for formal work-count checks. */
  public computeCount = 0;

  private readonly graph: WorkspaceGraphStore;

  constructor(graph: WorkspaceGraphStore) {
    this.graph = graph;
  }

  private getDocRev(id: DocId): number {
    return this.docRevs.get(id) ?? 0;
  }

  private getOutgoingRev(id: DocId): number {
    return this.outgoingRevs.get(id) ?? 0;
  }

  private getBacklinkRev(id: DocId): number {
    return this.backlinkRevs.get(id) ?? 0;
  }

  private getAliasRev(key: string): number {
    return this.aliasRevs.get(key) ?? 0;
  }

  private ensureBucket(def: BucketIndexInternal): LiveBucketState {
    let state = this.buckets.get(def);

    if (state) return state;

    state = {
      byDoc: new Map(),
      byKey: new Map(),
      cacheByKey: new Map(),
      revByKey: new Map(),
    };
    for (const summary of this.graph.listSummaries()) {
      this.updateBucketDoc(def, state, summary.id, summary);
    }
    this.buckets.set(def, state);

    return state;
  }

  private updateBucketDoc(
    def: BucketIndexInternal,
    state: LiveBucketState,
    docId: DocId,
    summary: DocSummary | null
  ): void {
    const oldKeys = state.byDoc.get(docId);
    const nextKeys = new Set<WorkspaceIndexKey>();

    if (summary !== null) {
      for (const rawKey of def.keys(summary)) {
        assertValidIndexKey(rawKey, def.name);
        nextKeys.add(rawKey);
      }
    }

    if (oldKeys) {
      for (const oldKey of oldKeys) {
        if (!nextKeys.has(oldKey)) {
          const docs = state.byKey.get(oldKey);

          if (docs) {
            docs.delete(docId);
            if (docs.size === 0) state.byKey.delete(oldKey);
          }
          state.cacheByKey.delete(oldKey);
          state.revByKey.set(oldKey, this.revision);
        }
      }
    }

    for (const nextKey of nextKeys) {
      if (!oldKeys?.has(nextKey)) {
        let docs = state.byKey.get(nextKey);

        if (!docs) {
          docs = new Set();
          state.byKey.set(nextKey, docs);
        }
        docs.add(docId);
        state.cacheByKey.delete(nextKey);
        state.revByKey.set(nextKey, this.revision);
      }
    }

    if (nextKeys.size > 0) {
      state.byDoc.set(docId, nextKeys);
    } else {
      state.byDoc.delete(docId);
    }
  }

  private readBucket(
    def: BucketIndexInternal,
    key: WorkspaceIndexKey
  ): readonly DocId[] {
    assertValidIndexKey(key, def.name);
    const state = this.ensureBucket(def);
    let cached = state.cacheByKey.get(key);

    if (cached !== undefined) return cached;

    const docs = state.byKey.get(key);

    if (!docs || docs.size === 0) {
      cached = EMPTY_DOC_IDS;
    } else {
      cached = Object.freeze(
        [...docs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      );
    }
    state.cacheByKey.set(key, cached);

    return cached;
  }

  /** Applies one atomic graph delta to channels and live O(delta) buckets, returning listeners to notify. */
  applyGraphDelta(delta: GraphMutationDelta): ReadonlyArray<() => void> {
    if (
      delta.changedSummaryIds.size === 0 &&
      delta.changedOutgoingDocs.size === 0 &&
      delta.changedBacklinkTargets.size === 0 &&
      delta.changedAliasKeys.size === 0 &&
      !delta.unresolvedChanged
    ) {
      return [];
    }

    this.revision += 1;

    if (delta.changedSummaryIds.size > 0) {
      this.allDocsRev = this.revision;
      for (const docId of delta.changedSummaryIds) {
        this.docRevs.set(docId, this.revision);
      }
      for (const [def, state] of this.buckets) {
        for (const docId of delta.changedSummaryIds) {
          this.updateBucketDoc(def, state, docId, this.graph.getSummary(docId));
        }
      }
    }
    for (const docId of delta.changedOutgoingDocs) {
      this.outgoingRevs.set(docId, this.revision);
    }
    for (const targetId of delta.changedBacklinkTargets) {
      this.backlinkRevs.set(targetId, this.revision);
    }
    for (const aliasKey of delta.changedAliasKeys) {
      this.aliasRevs.set(aliasKey, this.revision);
    }
    if (delta.unresolvedChanged) {
      this.unresolvedRev = this.revision;
    }

    const toNotify: Array<() => void> = [];

    for (const sub of this.subscriptions.values()) {
      const nextValue = this.readByDef(sub.def, sub.key);
      const unchanged =
        sub.def.kind === 'bucket'
          ? sub.lastValue === nextValue
          : sub.def.equals(sub.lastValue, nextValue);

      if (!unchanged) {
        sub.lastValue = nextValue;
        for (const listener of sub.listeners) {
          toNotify.push(listener);
        }
      }
    }

    return toNotify;
  }

  private getMemo(
    def: KeyedIndexInternal | SingletonIndexInternal,
    key: WorkspaceIndexKey | undefined
  ): MemoEntry | undefined {
    if (def.kind === 'singleton') {
      return this.singletonMemo.get(def);
    }
    if (key === undefined) return undefined;

    return this.keyedMemo.get(def)?.get(key);
  }

  private setMemo(
    def: KeyedIndexInternal | SingletonIndexInternal,
    key: WorkspaceIndexKey | undefined,
    entry: MemoEntry
  ): void {
    if (def.kind === 'singleton') {
      this.singletonMemo.set(def, entry);

      return;
    }
    if (key === undefined) return;

    let map = this.keyedMemo.get(def);

    if (!map) {
      map = new Map();
      this.keyedMemo.set(def, map);
    }
    map.delete(key);
    map.set(key, entry);
    if (map.size > def.maxEntries) {
      for (const candidateKey of map.keys()) {
        if (map.size <= def.maxEntries) break;
        const subKey = this.makeSubKey(def, candidateKey);

        if (this.subscriptions.has(subKey)) continue;
        map.delete(candidateKey);
      }
    }
  }

  private makeFrameId(
    def: KeyedIndexInternal | SingletonIndexInternal,
    key: WorkspaceIndexKey | undefined
  ): string {
    return def.kind === 'keyed'
      ? `${def.defId}:${typeof key}:${String(key)}`
      : `${def.defId}`;
  }

  private makeSubKey(
    def: WorkspaceIndexInternalDef,
    key: WorkspaceIndexKey | undefined
  ): string {
    return `${def.defId}:${key === undefined ? '' : `${typeof key}:${String(key)}`}`;
  }

  private isSubgraphPurelyClean(
    frameId: string,
    entry: MemoEntry,
    visiting: Set<string>,
    visitedEntries: MemoEntry[]
  ): boolean {
    if (entry.verifiedAt === this.revision) return true;
    if (visiting.has(frameId)) return true;

    visiting.add(frameId);
    visitedEntries.push(entry);

    for (const dep of entry.deps) {
      switch (dep.kind) {
        case 'all-docs': {
          if (this.allDocsRev !== dep.rev) return false;
          break;
        }
        case 'doc': {
          if (this.getDocRev(dep.id) !== dep.rev) return false;
          break;
        }
        case 'outgoing': {
          if (this.getOutgoingRev(dep.id) !== dep.rev) return false;
          break;
        }
        case 'backlinks': {
          if (this.getBacklinkRev(dep.id) !== dep.rev) return false;
          break;
        }
        case 'alias': {
          if (this.getAliasRev(dep.key) !== dep.rev) return false;
          break;
        }
        case 'unresolved': {
          if (this.unresolvedRev !== dep.rev) return false;
          break;
        }
        case 'bucket': {
          const state = this.ensureBucket(dep.def);
          const rev = state.revByKey.get(dep.key) ?? 0;

          if (rev !== dep.rev) return false;
          break;
        }
        case 'index': {
          const depFrameId = this.makeFrameId(dep.def, dep.key);
          const depMemo = this.getMemo(dep.def, dep.key);

          if (!depMemo) return false;
          if (depMemo.changedAt !== dep.changedAt) return false;
          if (
            !this.isSubgraphPurelyClean(
              depFrameId,
              depMemo,
              visiting,
              visitedEntries
            )
          ) {
            return false;
          }
          break;
        }
      }
    }

    return true;
  }

  private isMemoClean(
    frameId: string,
    frameLabel: string,
    entry: MemoEntry
  ): boolean {
    if (entry.verifiedAt === this.revision) return true;

    // Pass 1: Pure read-only verification across cached transitive dependencies.
    // Preserves cyclic `onCycle` caches across unrelated mutations without re-entering compute.
    const visitedEntries: MemoEntry[] = [];

    if (this.isSubgraphPurelyClean(frameId, entry, new Set(), visitedEntries)) {
      for (const item of visitedEntries) {
        item.verifiedAt = this.revision;
      }

      return true;
    }

    // Pass 2: Early-cutoff check. Check leaf dependencies first so direct dirtiness
    // returns false immediately without evaluating upstream indexes.
    for (const dep of entry.deps) {
      switch (dep.kind) {
        case 'all-docs': {
          if (this.allDocsRev !== dep.rev) return false;
          break;
        }
        case 'doc': {
          if (this.getDocRev(dep.id) !== dep.rev) return false;
          break;
        }
        case 'outgoing': {
          if (this.getOutgoingRev(dep.id) !== dep.rev) return false;
          break;
        }
        case 'backlinks': {
          if (this.getBacklinkRev(dep.id) !== dep.rev) return false;
          break;
        }
        case 'alias': {
          if (this.getAliasRev(dep.key) !== dep.rev) return false;
          break;
        }
        case 'unresolved': {
          if (this.unresolvedRev !== dep.rev) return false;
          break;
        }
        case 'bucket': {
          const state = this.ensureBucket(dep.def);
          const rev = state.revByKey.get(dep.key) ?? 0;

          if (rev !== dep.rev) return false;
          break;
        }
        case 'index': {
          break;
        }
      }
    }

    // Push this frame onto activeStack while recomputing upstream index dependencies
    // so dynamic cycles and `onCycle` fallbacks trigger deterministically.
    this.activeStack.push({ id: frameId, label: frameLabel });
    try {
      for (const dep of entry.deps) {
        if (dep.kind !== 'index') continue;
        const upstream = this.evaluateComputed(dep.def, dep.key);

        if (upstream.changedAt !== dep.changedAt) return false;
      }
    } finally {
      this.activeStack.pop();
    }

    entry.verifiedAt = this.revision;

    return true;
  }

  private evaluateComputed(
    def: KeyedIndexInternal | SingletonIndexInternal,
    key: WorkspaceIndexKey | undefined
  ): MemoEntry {
    if (def.kind === 'keyed') {
      assertValidIndexKey(key, def.name);
    }

    const frameId = this.makeFrameId(def, key);
    const frameLabel =
      def.kind === 'keyed' ? `${def.name}:${String(key)}` : def.name;
    const cycleAt = this.activeStack.findIndex((f) => f.id === frameId);

    if (cycleAt !== -1) {
      const cycle = [
        ...this.activeStack.slice(cycleAt).map((f) => f.label),
        frameLabel,
      ];

      if (def.kind === 'keyed' && def.onCycle && key !== undefined) {
        const fallback = def.onCycle(this.createUntrackedContext(), key, cycle);

        return {
          changedAt: this.revision,
          deps: [],
          value: fallback,
          verifiedAt: this.revision,
        };
      }
      throw new WorkspaceError(
        'index-cycle',
        `Cycle detected while evaluating workspace index: ${cycle.join(' -> ')}.`,
        { cycle }
      );
    }

    const existing = this.getMemo(def, key);

    if (existing && this.isMemoClean(frameId, frameLabel, existing)) {
      return existing;
    }

    const deps: IndexChannelDep[] = [];
    const ctx = this.createTrackedContext(deps);

    this.activeStack.push({ id: frameId, label: frameLabel });
    let nextValue: unknown;

    try {
      this.computeCount += 1;
      nextValue =
        def.kind === 'keyed' && key !== undefined
          ? def.compute(ctx, key)
          : def.kind === 'singleton'
            ? def.compute(ctx)
            : undefined;
    } finally {
      this.activeStack.pop();
    }

    if (existing && def.equals(existing.value, nextValue)) {
      // Salsa early cutoff: keep existing value and changedAt so downstream indexes stay clean!
      existing.deps = deps;
      existing.verifiedAt = this.revision;

      return existing;
    }

    const fresh: MemoEntry = {
      changedAt: this.revision,
      deps,
      value: nextValue,
      verifiedAt: this.revision,
    };

    this.setMemo(def, key, fresh);

    return fresh;
  }

  private createTrackedContext(deps: IndexChannelDep[]): WorkspaceIndexContext {
    const readIndex: WorkspaceIndexReader = ((
      handle: object,
      key?: WorkspaceIndexKey
    ) => {
      const def = getIndexDef(handle);

      if (def.kind === 'bucket') {
        assertValidIndexKey(key, def.name);
        const value = this.readBucket(def, key);
        const state = this.ensureBucket(def);

        deps.push({
          def,
          key,
          kind: 'bucket',
          rev: state.revByKey.get(key) ?? 0,
        });

        return value;
      }
      const entry = this.evaluateComputed(def, key);

      deps.push({
        changedAt: entry.changedAt,
        def,
        key,
        kind: 'index',
      });

      return entry.value;
    }) as WorkspaceIndexReader;

    return Object.freeze({
      backlinks: (id, options) => {
        deps.push({ id, kind: 'backlinks', rev: this.getBacklinkRev(id) });

        return this.graph.backlinks(id, options);
      },
      doc: (id) => {
        deps.push({ id, kind: 'doc', rev: this.getDocRev(id) });

        return this.graph.getSummary(id);
      },
      docs: () => {
        deps.push({ kind: 'all-docs', rev: this.allDocsRev });

        return this.graph.listSummaries();
      },
      index: readIndex,
      outgoing: (id, options) => {
        deps.push({ id, kind: 'outgoing', rev: this.getOutgoingRev(id) });

        return this.graph.outgoing(id, options);
      },
      resolveAlias: (target) => {
        deps.push({
          key: normalizeAliasKey(target),
          kind: 'alias',
          rev: this.getAliasRev(normalizeAliasKey(target)),
        });

        return this.graph.resolveAlias(target);
      },
      unresolved: (fromId) => {
        deps.push({ kind: 'unresolved', rev: this.unresolvedRev });

        return this.graph.unresolved(fromId);
      },
    });
  }

  private createUntrackedContext(): WorkspaceIndexContext {
    return this.createTrackedContext([]);
  }

  private readByDef(
    def: WorkspaceIndexInternalDef,
    key: WorkspaceIndexKey | undefined
  ): unknown {
    if (def.kind === 'bucket') {
      assertValidIndexKey(key, def.name);

      return this.readBucket(def, key);
    }

    return this.evaluateComputed(def, key).value;
  }

  readonly read: WorkspaceIndexReader = ((
    handle: object,
    key?: WorkspaceIndexKey
  ) => {
    const def = getIndexDef(handle);

    return this.readByDef(def, key);
  }) as WorkspaceIndexReader;

  subscribe(
    handle: object,
    keyOrListener: WorkspaceIndexKey | (() => void),
    maybeListener?: () => void
  ): () => void {
    const def = getIndexDef(handle);
    const key = typeof keyOrListener === 'function' ? undefined : keyOrListener;
    const listener =
      typeof keyOrListener === 'function' ? keyOrListener : maybeListener;

    if (typeof listener !== 'function') {
      throw new TypeError(
        `Workspace index "${def.name}" subscribe() requires a listener function.`
      );
    }

    if (def.kind === 'keyed' || def.kind === 'bucket') {
      assertValidIndexKey(key, def.name);
    }

    const subKey = this.makeSubKey(def, key);
    let target = this.subscriptions.get(subKey);

    if (!target) {
      target = {
        def,
        key,
        lastValue: this.readByDef(def, key),
        listeners: new Set(),
      };
      this.subscriptions.set(subKey, target);
    }
    target.listeners.add(listener);

    return () => {
      target.listeners.delete(listener);
      if (target.listeners.size === 0) {
        this.subscriptions.delete(subKey);
      }
    };
  }
}

/** Creates an isolated ephemeral index reader for `WorkspaceBranch.readIndex`. */
export const createEphemeralWorkspaceIndexReader = (
  graph: WorkspaceGraphStore
): WorkspaceIndexReader => {
  const runtime = new WorkspaceIndexRuntime(graph);

  return runtime.read;
};

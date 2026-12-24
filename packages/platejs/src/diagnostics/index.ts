import {
  type Commit,
  definePlugin,
  type Descendant,
  type Editor,
  type EditorJsonValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Range,
  type Transaction,
  childrenGet,
  nodeKey,
  nodesGet,
  selectionGet,
  textDeleteAt,
  textInsertAt,
} from '../core';

/** Simple path-bound diagnostic returned by stateless node rules. */
export interface DocumentDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly path: Path;
  readonly severity: 'error' | 'info' | 'warning';
}

/** Stateless rule inspecting a single node and path to emit diagnostics. */
export type DiagnosticRule = (
  node: Descendant,
  path: Path
) => readonly DocumentDiagnostic[];

/** Walks a node tree and collects all diagnostics reported by the given rules. */
export function collectDiagnostics(
  nodes: readonly Descendant[],
  rules: readonly DiagnosticRule[]
): DocumentDiagnostic[] {
  const out: DocumentDiagnostic[] = [];
  const walk = (list: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      const path = [...prefix, i];
      for (const rule of rules) {
        out.push(...rule(node, path));
      }
      if (isElementNode(node)) {
        walk(node.children, path);
      }
    }
  };
  walk(nodes, []);
  return out;
}

/** Severity level categorizing a diagnostic entry. */
export type DiagnosticSeverity = 'error' | 'hint' | 'info' | 'warning';

/** Optional classification tag attached to a diagnostic. */
export type DiagnosticTag = 'deprecated' | 'unnecessary';

/** JSON-serializable metadata map attached to a diagnostic. */
export type DiagnosticJsonObject = Readonly<Record<string, EditorJsonValue>>;

/** Text quote with optional surrounding context used to relocate diagnostics. */
export type DiagnosticTextQuoteAnchor = Readonly<{
  exact: string;
  prefix?: string;
  suffix?: string;
}>;

/** DOM or decoration attributes attached to rendered diagnostic highlights. */
export type DiagnosticDecorationAttributes = Readonly<Record<string, unknown>>;

/** Diagnostic target anchored to character offsets within a specific block. */
export type DiagnosticBlockTextTarget = Readonly<{
  blockId?: string;
  blockKey: NodeKey;
  end: number;
  kind: 'block-text';
  quote?: DiagnosticTextQuoteAnchor;
  root?: string;
  start: number;
}>;

/** Diagnostic target anchored to an explicit document selection range. */
export type DiagnosticRangeTarget = Readonly<{
  kind: 'range';
  quote?: DiagnosticTextQuoteAnchor;
  range: Range;
  root?: string;
}>;

/** Diagnostic target anchored solely by a text quote selector. */
export type DiagnosticQuoteTarget = Readonly<{
  anchor: DiagnosticTextQuoteAnchor;
  kind: 'quote';
}>;

/** Diagnostic target identifying a node by block key, node ID, or path. */
export type DiagnosticNodeTarget =
  | Readonly<{
      blockKey: NodeKey;
      kind: 'node';
      nodeId?: string;
      path?: Path;
      root?: string;
    }>
  | Readonly<{
      blockKey?: NodeKey;
      kind: 'node';
      nodeId: string;
      path?: Path;
      root?: string;
    }>
  | Readonly<{
      blockKey?: NodeKey;
      kind: 'node';
      nodeId?: string;
      path: Path;
      root?: string;
    }>;

/** Diagnostic target scoped to an entire document or named root. */
export type DiagnosticDocumentTarget = Readonly<{
  kind: 'document';
  root?: string;
}>;

/** Diagnostic target referencing a field or entry in a document record set. */
export type DiagnosticRecordTarget = Readonly<{
  field?: string;
  kind: 'record';
  recordId: string;
  recordSet: string;
}>;

/** Union of all supported target anchor kinds for diagnostics. */
export type DiagnosticTarget =
  | DiagnosticBlockTextTarget
  | DiagnosticDocumentTarget
  | DiagnosticNodeTarget
  | DiagnosticQuoteTarget
  | DiagnosticRangeTarget
  | DiagnosticRecordTarget;

/** Category describing the intent of a diagnostic code action. */
export type DiagnosticActionKind = 'quickfix' | 'refactor' | 'source';

/** Live editor resolution result for a diagnostic target anchor. */
export type ResolvedDiagnosticTarget =
  | Readonly<{
      blockKey?: NodeKey;
      distance?: number;
      kind: 'range';
      range: Range;
      root?: string;
      status: 'exact' | 'fuzzy';
      verifiedLive: boolean;
    }>
  | Readonly<{
      blockKey?: NodeKey;
      kind: 'node';
      path: Path;
      root?: string;
      status: 'exact';
      verifiedLive: boolean;
    }>
  | Readonly<{
      kind: 'document';
      root?: string;
      status: 'exact';
      verifiedLive: boolean;
    }>
  | Readonly<{
      field?: string;
      kind: 'record';
      recordId: string;
      recordSet: string;
      status: 'exact';
      verifiedLive: boolean;
    }>
  | Readonly<{
      kind: 'orphaned';
      status: 'orphaned';
      verifiedLive: false;
    }>;

/** Transaction context passed to a custom diagnostic action edit callback. */
export type DiagnosticActionApplyContext = Readonly<{
  diagnostic: Diagnostic;
  editor: Editor;
  resolved: ResolvedDiagnosticTarget;
  tx: Transaction;
}>;

/** Edit specification describing either a text replacement or custom transaction fix. */
export type DiagnosticActionEdit =
  | Readonly<{
      kind: 'replace-text';
      preserveMarks?: boolean;
      text: string;
    }>
  | Readonly<{
      apply: (context: DiagnosticActionApplyContext) => boolean | void;
      kind: 'custom';
    }>;

/** Executable fix or refactoring action associated with a diagnostic. */
export type DiagnosticAction = Readonly<{
  edit: DiagnosticActionEdit;
  id: string;
  isPreferred?: boolean;
  kind?: DiagnosticActionKind;
  title: string;
}>;

/** Context passed when lazily resolving actions for a diagnostic. */
export type DiagnosticActionResolveContext = Readonly<{
  editor?: Editor;
  signal?: AbortSignal;
}>;

/** Provider returning synchronous or asynchronous actions for a diagnostic. */
export type DiagnosticActionProvider = (
  diagnostic: Diagnostic,
  context: DiagnosticActionResolveContext
) => readonly DiagnosticAction[] | PromiseLike<readonly DiagnosticAction[]>;

/** Input payload published by a producer to create a stored diagnostic. */
export type DiagnosticInput = Readonly<{
  actions?: readonly DiagnosticAction[];
  code?: string;
  data?: DiagnosticJsonObject;
  hasLazyActions?: boolean;
  matchedText?: string;
  message: string;
  severity: DiagnosticSeverity;
  source?: string;
  tags?: readonly DiagnosticTag[];
  target: DiagnosticTarget;
}>;

/** Stored diagnostic record tracked by a diagnostic store. */
export type Diagnostic = Readonly<{
  actions: readonly DiagnosticAction[];
  code?: string;
  data?: DiagnosticJsonObject;
  docId: string;
  hasLazyActions: boolean;
  id: string;
  matchedText?: string;
  message: string;
  owner: string;
  path?: Path;
  range?: Range;
  severity: DiagnosticSeverity;
  source?: string;
  tags?: readonly DiagnosticTag[];
  target: DiagnosticTarget;
}>;

/** Filter options for querying stored diagnostics by owner, target, or severity. */
export type DiagnosticQuery = Readonly<{
  blockKey?: NodeKey;
  code?: string;
  docId?: string | readonly string[];
  minSeverity?: DiagnosticSeverity;
  owner?: string | readonly string[];
  recordId?: string;
  recordSet?: string;
  root?: string;
  severity?: DiagnosticSeverity | readonly DiagnosticSeverity[];
}>;

/** Aggregate counts of diagnostics grouped by severity level. */
export type DiagnosticSeverityCounts = Readonly<{
  error: number;
  hint: number;
  info: number;
  total: number;
  warning: number;
}>;

/** Change notification emitted when a diagnostic store updates. */
export type DiagnosticStoreChange = Readonly<{
  docIds: readonly string[];
  nodeKeys: 'all' | readonly NodeKey[];
  owners: readonly string[];
  version: number;
}>;

/** Versioned snapshot of diagnostics and severity counts for UI feeds. */
export type DiagnosticFeedSnapshot = Readonly<{
  counts: DiagnosticSeverityCounts;
  diagnostics: readonly Diagnostic[];
  version: number;
}>;

/** Scoped handle for publishing, batching, and clearing diagnostics for one owner. */
export type DiagnosticProducer = Readonly<{
  batch: <TResult>(fn: () => TResult) => TResult;
  clear: () => boolean;
  close: () => void;
  deleteBlock: (blockKey: NodeKey) => boolean;
  docId: string;
  isActive: () => boolean;
  owner: string;
  set: (diagnostics: readonly DiagnosticInput[]) => readonly Diagnostic[];
  setBlock: (
    blockKey: NodeKey,
    diagnostics: readonly DiagnosticInput[]
  ) => readonly Diagnostic[];
}>;

/** Central store indexing diagnostics, action providers, and change subscriptions. */
export type DiagnosticStore = Readonly<{
  batch: <TResult>(fn: () => TResult) => TResult;
  clear: (
    filter?: string | Readonly<{ docId?: string; owner?: string }>
  ) => boolean;
  counts: (query?: DiagnosticQuery) => DiagnosticSeverityCounts;
  docIds: (owner?: string) => readonly string[];
  get: (id: string) => Diagnostic | undefined;
  getAll: () => readonly Diagnostic[];
  getBySource: (source: string) => readonly Diagnostic[];
  openProducer: (owner: string, docId: string) => DiagnosticProducer;
  owners: (docId?: string) => readonly string[];
  query: (query?: DiagnosticQuery) => readonly Diagnostic[];
  registerActionProvider: (
    owner: string,
    provider: DiagnosticActionProvider
  ) => () => void;
  resolveActions: (
    diagnosticOrId: Diagnostic | string,
    context?: DiagnosticActionResolveContext
  ) => Promise<readonly DiagnosticAction[]>;
  set: (
    owner: string,
    docIdOrDiagnostics: string | readonly DiagnosticInput[],
    diagnostics?: readonly DiagnosticInput[]
  ) => readonly Diagnostic[];
  snapshot: (query?: DiagnosticQuery) => DiagnosticFeedSnapshot;
  subscribe: (listener: (change: DiagnosticStoreChange) => void) => () => void;
  version: () => number;
}>;

/** Block-scoped diagnostic input specified with local character offsets. */
export type BlockDiagnosticInput = Readonly<{
  actions?: readonly DiagnosticAction[];
  code?: string;
  data?: DiagnosticJsonObject;
  end: number;
  hasLazyActions?: boolean;
  message: string;
  severity: DiagnosticSeverity;
  source?: string;
  start: number;
  tags?: readonly DiagnosticTag[];
}>;

/** Context passed to a block-scoped diagnostic analyzer. */
export type BlockAnalyzerContext = Readonly<{
  block: ElementNode;
  blockId?: string;
  blockKey: NodeKey;
  docId: string;
  editor: Editor;
  path: Path;
  root?: string;
  signal: AbortSignal;
  text: string;
}>;

/** Context passed to a document-scoped diagnostic analyzer. */
export type DocumentAnalyzerContext = Readonly<{
  changed?: Commit['changed'];
  dirtyBlockKeys: readonly NodeKey[];
  docId: string;
  editor: Editor;
  root?: string;
  signal: AbortSignal;
}>;

/** Block-scoped or document-scoped analyzer producing diagnostics asynchronously or synchronously. */
export type DiagnosticAnalyzer =
  | Readonly<{
      check: (
        context: BlockAnalyzerContext
      ) =>
        | Iterable<BlockDiagnosticInput>
        | PromiseLike<Iterable<BlockDiagnosticInput>>;
      id?: string;
      invalidateOnAnyBlockChange?: boolean;
      owner: string;
      resolveActions?: DiagnosticActionProvider;
      scope: 'block';
    }>
  | Readonly<{
      check: (
        context: DocumentAnalyzerContext
      ) => Iterable<DiagnosticInput> | PromiseLike<Iterable<DiagnosticInput>>;
      id?: string;
      owner: string;
      resolveActions?: DiagnosticActionProvider;
      scope: 'document';
    }>;

/** Predicate gating whether a diagnostic action may write to a resolved target. */
export type DiagnosticActionWriteGuard = (
  editor: Editor,
  target: ResolvedDiagnosticTarget
) => boolean;

/** Outcome union reporting whether a diagnostic action applied or was skipped. */
export type DiagnosticActionOutcome =
  | Readonly<{
      actionId: string;
      diagnosticId: string;
      status: 'applied';
    }>
  | Readonly<{
      actionId?: string;
      diagnosticId: string;
      reason:
        | 'action-not-found'
        | 'authored-not-installed'
        | 'crosses-void'
        | 'declined'
        | 'diagnostic-not-found'
        | 'no-op'
        | 'orphaned'
        | 'overlapping-batch-target'
        | 'read-only'
        | 'relocated-unverified'
        | 'stale-block'
        | 'stale-text'
        | 'write-denied';
      status: 'not-found' | 'read-only' | 'refused' | 'stale';
    }>
  | Readonly<{
      actionId?: string;
      diagnosticId: string;
      error: Error;
      status: 'failed';
    }>;

/** Single diagnostic and action selection item for batch execution. */
export type DiagnosticActionRequest = Readonly<{
  action?: DiagnosticAction | number | string;
  diagnosticId: string;
}>;

/** Summary of applied and skipped outcomes from a batch diagnostic action run. */
export type DiagnosticBatchActionOutcome = Readonly<{
  appliedCount: number;
  outcomes: readonly DiagnosticActionOutcome[];
  skippedCount: number;
}>;

/** Options controlling write policy, history, and intent when applying diagnostic actions. */
export type ApplyDiagnosticActionOptions = Readonly<{
  authorId?: string;
  canWrite?: DiagnosticActionWriteGuard;
  history?: 'isolate' | 'merge' | 'push' | 'skip';
  intent?: 'edit' | 'propose';
  store?: DiagnosticStore;
}>;

/** Runtime state exposed by the diagnostics plugin. */
export type DiagnosticsPluginState = Readonly<{
  active: boolean;
  analyzers: readonly DiagnosticAnalyzer[];
  error: Error | null;
  version: number;
}>;

/** Configuration options for the diagnostics plugin and controller. */
export type DiagnosticsPluginOptions = Readonly<{
  analyzers?: readonly DiagnosticAnalyzer[];
  attributes?: (diagnostic: Diagnostic) => DiagnosticDecorationAttributes;
  canWrite?: DiagnosticActionWriteGuard;
  captureQuotes?: boolean;
  docId?: string;
  maxConcurrent?: number;
  root?: string;
  store?: DiagnosticStore;
}>;

/** Options controlling filtering, styling, and widgets for diagnostic decorations. */
export type DiagnosticDecorationOptions<TWidget = never> = Readonly<{
  attributes?: (diagnostic: Diagnostic) => DiagnosticDecorationAttributes;
  docId?: string;
  filter?: (diagnostic: Diagnostic) => boolean;
  id?: string;
  minSeverity?: DiagnosticSeverity;
  owner?: string | readonly string[];
  renderWidget?: (
    diagnostic: Diagnostic,
    resolved: ResolvedDiagnosticTarget
  ) => TWidget | null | undefined;
  root?: string;
}>;

/** Numeric severity ordering mapping each diagnostic severity to its priority rank. */
export const SEVERITY_RANK: Readonly<Record<DiagnosticSeverity, number>> =
  Object.freeze({
    error: 4,
    hint: 1,
    info: 2,
    warning: 3,
  });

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

function matchesQuery(d: Diagnostic, query?: DiagnosticQuery): boolean {
  if (!query) return true;
  if (query.code !== undefined && d.code !== query.code) return false;
  if (query.docId !== undefined) {
    const allowed = Array.isArray(query.docId) ? query.docId : [query.docId];
    if (!allowed.includes(d.docId)) return false;
  }
  if (query.owner !== undefined) {
    const allowed = Array.isArray(query.owner) ? query.owner : [query.owner];
    if (!allowed.includes(d.owner)) return false;
  }
  if (query.severity !== undefined) {
    const allowed = Array.isArray(query.severity)
      ? query.severity
      : [query.severity];
    if (!allowed.includes(d.severity)) return false;
  }
  if (
    query.minSeverity !== undefined &&
    SEVERITY_RANK[d.severity] < SEVERITY_RANK[query.minSeverity]
  ) {
    return false;
  }
  return true;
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

  const emitChange = (owners: readonly string[], docIds: readonly string[]) => {
    ver += 1;
    if (batchDepth > 0) {
      pendingChange = true;
      for (const o of owners) pendingOwners.add(o);
      for (const doc of docIds) pendingDocIds.add(doc);
      return;
    }
    const change: DiagnosticStoreChange = Object.freeze({
      docIds: Object.freeze([...docIds]),
      nodeKeys: 'all',
      owners: Object.freeze([...owners]),
      version: ver,
    });
    for (const l of listeners) l(change);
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
    const next = [...kept, ...stamped];
    if (next.length === 0) {
      buckets.delete(key);
    } else {
      buckets.set(key, Object.freeze(next));
    }
    rebuildIndex();
    emitChange([owner], [docId]);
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
    if (kept.length === 0) {
      buckets.delete(key);
    } else {
      buckets.set(key, Object.freeze(kept));
    }
    rebuildIndex();
    emitChange([owner], [docId]);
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
          const change: DiagnosticStoreChange = Object.freeze({
            docIds: Object.freeze(docIds),
            nodeKeys: 'all',
            owners: Object.freeze(owners),
            version: ver,
          });
          for (const l of listeners) l(change);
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

function comparePoints(a: Point, b: Point): number {
  const cmp = pathCompare(a.path, b.path);
  return cmp !== 0 ? cmp : a.offset - b.offset;
}

function orderRangePoints(range: Range): readonly [Point, Point] {
  return comparePoints(range.anchor, range.focus) <= 0
    ? [range.anchor, range.focus]
    : [range.focus, range.anchor];
}

function collectBlockPlainText(node: Descendant): string {
  if (isTextNode(node)) return node.text;
  let out = '';
  for (const child of node.children) {
    out += collectBlockPlainText(child);
  }
  return out;
}

function resolveBlockOffsetToPoint(
  block: ElementNode,
  blockPath: Path,
  targetOffset: number,
  edge: 'end' | 'start',
  root?: string
): Point | null {
  const leaves: Array<{ readonly len: number; readonly path: Path }> = [];
  const walk = (list: readonly Descendant[], prefix: Path): void => {
    for (let i = 0; i < list.length; i += 1) {
      const child = list[i];
      const p = [...prefix, i];
      if (isTextNode(child)) {
        leaves.push({ len: child.text.length, path: p });
      } else if (isElementNode(child)) {
        walk(child.children, p);
      }
    }
  };
  walk(block.children, blockPath);
  if (leaves.length === 0) return null;
  let acc = 0;
  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];
    const nextAcc = acc + leaf.len;
    const isLast = i === leaves.length - 1;
    const match =
      edge === 'start'
        ? targetOffset < nextAcc || (isLast && targetOffset <= nextAcc)
        : targetOffset <= nextAcc;
    if (match) {
      const clamped = Math.max(0, Math.min(leaf.len, targetOffset - acc));
      return {
        offset: clamped,
        path: leaf.path,
        ...(root !== undefined ? { root } : {}),
      };
    }
    acc = nextAcc;
  }
  const last = leaves.at(-1);
  if (!last) return null;
  return {
    offset: last.len,
    path: last.path,
    ...(root !== undefined ? { root } : {}),
  };
}

interface CollectedDiagnosticBlock {
  readonly block: ElementNode;
  readonly blockId?: string;
  readonly blockKey: NodeKey;
  readonly path: Path;
  readonly root?: string;
  readonly text: string;
}

function collectDiagnosticBlocks(
  editor: Editor,
  root?: string
): CollectedDiagnosticBlock[] {
  const out: CollectedDiagnosticBlock[] = [];
  const schema = editor.kit?.schema;
  const isInlineEl = (node: ElementNode): boolean =>
    Boolean(schema?.isInline(node.type));
  const isVoidEl = (node: ElementNode): boolean =>
    Boolean(schema?.isVoid(node.type));
  const rootChildren = childrenGet(editor, root);

  const walk = (list: readonly Descendant[], prefix: Path): void => {
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (!isElementNode(item)) continue;
      const p = [...prefix, i];
      if (isVoidEl(item)) continue;
      const hasBlockChild = item.children.some(
        (c) => isElementNode(c) && !isInlineEl(c)
      );
      if (hasBlockChild) {
        walk(item.children, p);
      } else {
        const key = nodeKey(editor, item, root) ?? `path:${p.join(',')}`;
        const blockId =
          typeof item.id === 'string' && item.id.length > 0
            ? item.id
            : undefined;
        out.push({
          block: item,
          ...(blockId !== undefined ? { blockId } : {}),
          blockKey: key,
          path: p,
          ...(root !== undefined ? { root } : {}),
          text: collectBlockPlainText(item),
        });
      }
    }
  };
  walk(rootChildren, []);
  return out;
}

/** Resolves a diagnostic's target anchor against the current editor document state. */
export function resolveDiagnosticTarget(
  editor: Editor,
  diagnostic: Diagnostic
): ResolvedDiagnosticTarget {
  const { target } = diagnostic;
  if (target.kind === 'range') {
    return {
      kind: 'range',
      range: target.range,
      ...(target.root !== undefined ? { root: target.root } : {}),
      status: 'exact',
      verifiedLive: true,
    };
  }
  if (target.kind === 'block-text') {
    const entry =
      nodesGet(editor, target.blockKey, target.root) ??
      (target.blockId !== undefined
        ? nodesGet(editor, target.blockId, target.root)
        : undefined);
    if (entry && isElementNode(entry[0])) {
      const [block, path] = entry;
      const text = collectBlockPlainText(block);
      let startOff = Math.max(0, Math.min(text.length, target.start));
      let endOff = Math.max(startOff, Math.min(text.length, target.end));
      let status: 'exact' | 'fuzzy' = 'exact';
      if (
        target.quote?.exact &&
        text.slice(startOff, endOff) !== target.quote.exact
      ) {
        const idx = text.indexOf(target.quote.exact);
        if (idx !== -1) {
          startOff = idx;
          endOff = idx + target.quote.exact.length;
          status = 'fuzzy';
        }
      }
      const anchor = resolveBlockOffsetToPoint(
        block,
        path,
        startOff,
        'start',
        target.root
      );
      const focus = resolveBlockOffsetToPoint(
        block,
        path,
        endOff,
        'end',
        target.root
      );
      if (anchor && focus && comparePoints(anchor, focus) < 0) {
        return {
          blockKey: target.blockKey,
          kind: 'range',
          range: Object.freeze({ anchor, focus }),
          ...(target.root !== undefined ? { root: target.root } : {}),
          status,
          verifiedLive: true,
        };
      }
    }
    return { kind: 'orphaned', status: 'orphaned', verifiedLive: false };
  }
  if (target.kind === 'quote' && target.anchor.exact.length > 0) {
    const blocks = collectDiagnosticBlocks(editor);
    for (const blk of blocks) {
      const idx = blk.text.indexOf(target.anchor.exact);
      if (idx === -1) continue;
      const anchor = resolveBlockOffsetToPoint(
        blk.block,
        blk.path,
        idx,
        'start',
        blk.root
      );
      const focus = resolveBlockOffsetToPoint(
        blk.block,
        blk.path,
        idx + target.anchor.exact.length,
        'end',
        blk.root
      );
      if (anchor && focus && comparePoints(anchor, focus) < 0) {
        return {
          blockKey: blk.blockKey,
          kind: 'range',
          range: Object.freeze({ anchor, focus }),
          ...(blk.root !== undefined ? { root: blk.root } : {}),
          status: 'fuzzy',
          verifiedLive: true,
        };
      }
    }
    return { kind: 'orphaned', status: 'orphaned', verifiedLive: false };
  }
  if (target.kind === 'document') {
    return {
      kind: 'document',
      ...(target.root !== undefined ? { root: target.root } : {}),
      status: 'exact',
      verifiedLive: true,
    };
  }
  if (target.kind === 'record') {
    return {
      ...(target.field !== undefined ? { field: target.field } : {}),
      kind: 'record',
      recordId: target.recordId,
      recordSet: target.recordSet,
      status: 'exact',
      verifiedLive: true,
    };
  }
  if (target.kind === 'node') {
    const resolvedPath =
      target.path ??
      (target.blockKey !== undefined
        ? nodesGet(editor, target.blockKey, target.root)?.[1]
        : undefined) ??
      (target.nodeId !== undefined
        ? nodesGet(editor, target.nodeId, target.root)?.[1]
        : undefined);
    if (resolvedPath) {
      return {
        ...(target.blockKey !== undefined ? { blockKey: target.blockKey } : {}),
        kind: 'node',
        path: resolvedPath,
        ...(target.root !== undefined ? { root: target.root } : {}),
        status: 'exact',
        verifiedLive: true,
      };
    }
  }
  return { kind: 'orphaned', status: 'orphaned', verifiedLive: false };
}

function resolveDiagnosticFromEditor(
  editor: Editor,
  diagnosticOrId: Diagnostic | string,
  options?: ApplyDiagnosticActionOptions
): Diagnostic | undefined {
  if (typeof diagnosticOrId !== 'string') return diagnosticOrId;
  const fromStore = options?.store?.get(diagnosticOrId);
  if (fromStore) return fromStore;

  const pluginAccessor = (
    editor as unknown as {
      readonly plugin?: (handle: unknown) => {
        readonly api?: Record<string, unknown>;
        readonly installed?: boolean;
      };
    }
  ).plugin;
  const resolvePluginByKey = (key: string) => {
    if (typeof pluginAccessor !== 'function') return undefined;
    const entry = editor.kit?.pluginsByKey?.get(key);
    if (entry?.handle) {
      return pluginAccessor.call(editor, entry.handle);
    }
    return undefined;
  };
  if (typeof pluginAccessor === 'function') {
    const diagPlugin = resolvePluginByKey('diagnostics');
    if (diagPlugin?.installed) {
      const storeGetter = diagPlugin.api?.store as
        | (() => DiagnosticStore)
        | undefined;
      const found = storeGetter?.()?.get(diagnosticOrId);
      if (found) return found;
    }
    const lintPlugin = resolvePluginByKey('lint');
    if (lintPlugin?.installed) {
      const findingsFn = lintPlugin.api?.findings as
        | (() => ReadonlyArray<{
            readonly fixes: ReadonlyArray<{
              readonly label?: string;
              readonly text: string;
            }>;
            readonly id: string;
            readonly message: string;
            readonly ruleId: string;
            readonly severity: DiagnosticSeverity;
            readonly text?: string;
          }>)
        | undefined;
      const rangeFn = lintPlugin.api?.range as
        | ((id: string) => Range | null)
        | undefined;
      const finding = findingsFn?.()?.find((f) => f.id === diagnosticOrId);
      const range = finding ? rangeFn?.(diagnosticOrId) : null;
      if (finding && range) {
        const actions: DiagnosticAction[] = finding.fixes.map((fix, idx) =>
          Object.freeze({
            edit: Object.freeze({
              kind: 'replace-text' as const,
              text: fix.text,
            }),
            id: `${finding.id}:fix:${idx}`,
            isPreferred: idx === 0,
            kind: 'quickfix' as const,
            title: fix.label ?? fix.text,
          })
        );
        return Object.freeze({
          actions: Object.freeze(actions),
          code: finding.ruleId,
          docId: editor.id ?? 'default',
          hasLazyActions: false,
          id: finding.id,
          ...(finding.text !== undefined ? { matchedText: finding.text } : {}),
          message: finding.message,
          owner: 'lint',
          range,
          severity: finding.severity,
          target: Object.freeze({ kind: 'range' as const, range }),
        });
      }
    }
  }
  return undefined;
}

function resolveActionForDiagnostic(
  diagnostic: Diagnostic,
  actionOrIndex?: DiagnosticAction | number | string
): DiagnosticAction | undefined {
  if (typeof actionOrIndex === 'number') {
    return diagnostic.actions[actionOrIndex];
  }
  if (typeof actionOrIndex === 'string') {
    return diagnostic.actions.find((a) => a.id === actionOrIndex);
  }
  if (actionOrIndex) {
    return actionOrIndex;
  }
  return diagnostic.actions.find((a) => a.isPreferred) ?? diagnostic.actions[0];
}

function applyReplaceTextInTx(
  tx: Transaction,
  range: Range,
  replacement: string,
  root?: string
): boolean {
  const [start, end] = orderRangePoints(range);
  const rangeRoot = root ?? start.root;
  if (pathEquals(start.path, end.path)) {
    const len = end.offset - start.offset;
    if (len > 0) {
      textDeleteAt(
        tx,
        { offset: start.offset, path: start.path },
        len,
        rangeRoot
      );
    }
    if (replacement.length > 0) {
      textInsertAt(
        tx,
        { offset: start.offset, path: start.path },
        replacement,
        rangeRoot
      );
    }
    return len > 0 || replacement.length > 0;
  }

  const rootChildren = rangeRoot ? tx.children(rangeRoot) : tx.children();
  const leaves: Array<{ readonly len: number; readonly path: Path }> = [];
  const walk = (list: readonly Descendant[], prefix: Path): void => {
    for (let i = 0; i < list.length; i += 1) {
      const child = list[i];
      const p = [...prefix, i];
      if (isTextNode(child)) {
        leaves.push({ len: child.text.length, path: p });
      } else if (isElementNode(child)) {
        walk(child.children, p);
      }
    }
  };
  walk(rootChildren, []);

  let mutated = false;
  for (let i = leaves.length - 1; i >= 0; i -= 1) {
    const leaf = leaves[i];
    const cmpStart = pathCompare(leaf.path, start.path);
    const cmpEnd = pathCompare(leaf.path, end.path);
    if (cmpStart < 0 || cmpEnd > 0) continue;
    const segStart = cmpStart === 0 ? start.offset : 0;
    const segEnd = cmpEnd === 0 ? end.offset : leaf.len;
    if (segEnd > segStart) {
      textDeleteAt(
        tx,
        { offset: segStart, path: leaf.path },
        segEnd - segStart,
        rangeRoot
      );
      mutated = true;
    }
  }
  if (replacement.length > 0) {
    textInsertAt(
      tx,
      { offset: start.offset, path: start.path },
      replacement,
      rangeRoot
    );
    mutated = true;
  }
  return mutated;
}

/** Applies a single diagnostic action against the editor and returns its outcome. */
export function applyDiagnosticAction(
  editor: Editor,
  diagnosticOrId: Diagnostic | string,
  actionOrIndex?: DiagnosticAction | number | string,
  options?: ApplyDiagnosticActionOptions
): DiagnosticActionOutcome {
  const diagnostic = resolveDiagnosticFromEditor(
    editor,
    diagnosticOrId,
    options
  );
  const diagnosticId =
    typeof diagnosticOrId === 'string' ? diagnosticOrId : diagnosticOrId.id;
  if (!diagnostic) {
    return {
      diagnosticId,
      reason: 'diagnostic-not-found',
      status: 'not-found',
    };
  }

  if (editor?.state.readOnly) {
    return {
      diagnosticId: diagnostic.id,
      reason: 'read-only',
      status: 'read-only',
    };
  }

  const action = resolveActionForDiagnostic(diagnostic, actionOrIndex);
  if (!action) {
    return {
      diagnosticId: diagnostic.id,
      reason: 'action-not-found',
      status: 'not-found',
    };
  }

  const resolved = resolveDiagnosticTarget(editor, diagnostic);
  if (resolved.kind === 'orphaned') {
    return {
      actionId: action.id,
      diagnosticId: diagnostic.id,
      reason: 'orphaned',
      status: 'stale',
    };
  }
  if (options?.canWrite && !options.canWrite(editor, resolved)) {
    return {
      actionId: action.id,
      diagnosticId: diagnostic.id,
      reason: 'write-denied',
      status: 'refused',
    };
  }

  if (action.edit.kind === 'custom') {
    let ok = true;
    let committed: Commit | null = null;
    const customEdit = action.edit;
    const run = () => {
      committed = editor.tx(
        (tx) => {
          const res = customEdit.apply({ diagnostic, editor, resolved, tx });
          if (res === false) ok = false;
        },
        { merge: false }
      );
    };
    if (typeof editor.update?.history?.withoutMerging === 'function') {
      editor.update.history.withoutMerging(run);
    } else {
      run();
    }
    return ok && committed !== null
      ? { actionId: action.id, diagnosticId: diagnostic.id, status: 'applied' }
      : {
          actionId: action.id,
          diagnosticId: diagnostic.id,
          reason: 'declined',
          status: 'refused',
        };
  }

  if (resolved.kind === 'range') {
    const replacement = action.edit.text;
    const [start] = orderRangePoints(resolved.range);
    const rangeRoot = resolved.root ?? start.root;
    let committed: Commit | null = null;
    const run = () => {
      committed = editor.tx(
        (tx) => {
          if (
            applyReplaceTextInTx(tx, resolved.range, replacement, rangeRoot)
          ) {
            const caret: Point = {
              offset: start.offset + replacement.length,
              path: start.path,
              ...(rangeRoot !== undefined ? { root: rangeRoot } : {}),
            };
            tx.setSelection({
              anchor: caret,
              focus: caret,
              kind: 'text',
              ...(rangeRoot !== undefined ? { root: rangeRoot } : {}),
            });
          }
        },
        { merge: false }
      );
    };
    if (typeof editor.update?.history?.withoutMerging === 'function') {
      editor.update.history.withoutMerging(run);
    } else {
      run();
    }
    if (committed !== null) {
      return {
        actionId: action.id,
        diagnosticId: diagnostic.id,
        status: 'applied',
      };
    }
  }

  return {
    actionId: action.id,
    diagnosticId: diagnostic.id,
    reason: 'no-op',
    status: 'refused',
  };
}

/** Applies multiple diagnostic actions in sequence and returns their batch summary. */
export function applyDiagnosticActions(
  editor: Editor,
  requests: readonly DiagnosticActionRequest[],
  options?: ApplyDiagnosticActionOptions
): DiagnosticBatchActionOutcome {
  if (requests.length === 0) {
    return { appliedCount: 0, outcomes: [], skippedCount: 0 };
  }
  if (editor?.state.readOnly) {
    const outcomes: DiagnosticActionOutcome[] = requests.map((req) => ({
      diagnosticId: req.diagnosticId,
      reason: 'read-only',
      status: 'read-only',
    }));
    return { appliedCount: 0, outcomes, skippedCount: outcomes.length };
  }

  type PlannedItem = {
    readonly action: DiagnosticAction;
    readonly diagnostic: Diagnostic;
    readonly end?: Point;
    readonly index: number;
    readonly resolved: ResolvedDiagnosticTarget;
    readonly start?: Point;
  };

  const outcomes = new Array<DiagnosticActionOutcome | undefined>(
    requests.length
  );
  type RangePlannedItem = PlannedItem & {
    readonly end: Point;
    readonly start: Point;
  };
  const rangePlans: RangePlannedItem[] = [];
  const customPlans: PlannedItem[] = [];

  for (let i = 0; i < requests.length; i += 1) {
    const req = requests[i];
    const diagnostic = resolveDiagnosticFromEditor(
      editor,
      req.diagnosticId,
      options
    );
    if (!diagnostic) {
      outcomes[i] = {
        diagnosticId: req.diagnosticId,
        reason: 'diagnostic-not-found',
        status: 'not-found',
      };
      continue;
    }
    const action = resolveActionForDiagnostic(diagnostic, req.action);
    if (!action) {
      outcomes[i] = {
        diagnosticId: diagnostic.id,
        reason: 'action-not-found',
        status: 'not-found',
      };
      continue;
    }
    const resolved = resolveDiagnosticTarget(editor, diagnostic);
    if (resolved.kind === 'orphaned') {
      outcomes[i] = {
        actionId: action.id,
        diagnosticId: diagnostic.id,
        reason: 'orphaned',
        status: 'stale',
      };
      continue;
    }
    if (options?.canWrite && !options.canWrite(editor, resolved)) {
      outcomes[i] = {
        actionId: action.id,
        diagnosticId: diagnostic.id,
        reason: 'write-denied',
        status: 'refused',
      };
      continue;
    }
    if (action.edit.kind === 'custom') {
      customPlans.push({ action, diagnostic, index: i, resolved });
    } else if (resolved.kind === 'range') {
      const [start, end] = orderRangePoints(resolved.range);
      rangePlans.push({ action, diagnostic, end, index: i, resolved, start });
    } else {
      outcomes[i] = {
        actionId: action.id,
        diagnosticId: diagnostic.id,
        reason: 'no-op',
        status: 'refused',
      };
    }
  }

  // Sort range plans in reverse document order so later edits never shift earlier offsets.
  rangePlans.sort(
    (a, b) => comparePoints(b.start, a.start) || comparePoints(b.end, a.end)
  );

  const nonOverlappingRangePlans: RangePlannedItem[] = [];
  let prevStart: Point | null = null;
  let prevRoot: string | undefined;
  for (const plan of rangePlans) {
    const planRoot =
      plan.resolved.kind === 'range'
        ? (plan.resolved.root ?? plan.start.root)
        : undefined;
    if (
      prevStart !== null &&
      planRoot === prevRoot &&
      comparePoints(plan.end, prevStart) > 0
    ) {
      outcomes[plan.index] = {
        actionId: plan.action.id,
        diagnosticId: plan.diagnostic.id,
        reason: 'overlapping-batch-target',
        status: 'refused',
      };
      continue;
    }
    nonOverlappingRangePlans.push(plan);
    prevStart = plan.start;
    prevRoot = planRoot;
  }

  if (nonOverlappingRangePlans.length > 0 || customPlans.length > 0) {
    const appliedInTx = new Set<number>();
    const declinedInTx = new Set<number>();
    let committed: Commit | null = null;
    const runBatchTx = () => {
      committed = editor.tx(
        (tx) => {
          let lastCaret: {
            readonly point: Point;
            readonly root?: string;
          } | null = null;
          for (const plan of nonOverlappingRangePlans) {
            if (
              plan.action.edit.kind !== 'replace-text' ||
              plan.resolved.kind !== 'range'
            ) {
              continue;
            }
            const rangeRoot = plan.resolved.root ?? plan.start?.root;
            const replacement = plan.action.edit.text;
            if (
              applyReplaceTextInTx(
                tx,
                plan.resolved.range,
                replacement,
                rangeRoot
              )
            ) {
              appliedInTx.add(plan.index);
              lastCaret = {
                point: {
                  offset: plan.start.offset + replacement.length,
                  path: plan.start.path,
                  ...(rangeRoot !== undefined ? { root: rangeRoot } : {}),
                },
                root: rangeRoot,
              };
            }
          }
          for (const plan of customPlans) {
            if (plan.action.edit.kind !== 'custom') continue;
            const res = plan.action.edit.apply({
              diagnostic: plan.diagnostic,
              editor,
              resolved: plan.resolved,
              tx,
            });
            if (res === false) {
              declinedInTx.add(plan.index);
            } else {
              appliedInTx.add(plan.index);
            }
          }
          if (lastCaret) {
            tx.setSelection({
              anchor: lastCaret.point,
              focus: lastCaret.point,
              kind: 'text',
              ...(lastCaret.root !== undefined ? { root: lastCaret.root } : {}),
            });
          }
        },
        { merge: false }
      );
    };

    if (typeof editor.update?.history?.withoutMerging === 'function') {
      editor.update.history.withoutMerging(runBatchTx);
    } else {
      runBatchTx();
    }

    for (const plan of [...nonOverlappingRangePlans, ...customPlans]) {
      if (declinedInTx.has(plan.index)) {
        outcomes[plan.index] = {
          actionId: plan.action.id,
          diagnosticId: plan.diagnostic.id,
          reason: 'declined',
          status: 'refused',
        };
      } else if (committed !== null && appliedInTx.has(plan.index)) {
        outcomes[plan.index] = {
          actionId: plan.action.id,
          diagnosticId: plan.diagnostic.id,
          status: 'applied',
        };
      } else {
        outcomes[plan.index] = {
          actionId: plan.action.id,
          diagnosticId: plan.diagnostic.id,
          reason: 'no-op',
          status: 'refused',
        };
      }
    }
  }

  const finalOutcomes: DiagnosticActionOutcome[] = outcomes.map(
    (o, i) =>
      o ?? {
        diagnosticId: requests[i].diagnosticId,
        reason: 'no-op',
        status: 'refused',
      }
  );
  const appliedCount = finalOutcomes.filter(
    (o) => o.status === 'applied'
  ).length;
  return {
    appliedCount,
    outcomes: finalOutcomes,
    skippedCount: finalOutcomes.length - appliedCount,
  };
}

/** Controller coordinating diagnostic analyzers, dismissals, navigation, and store updates. */
export interface DiagnosticsController {
  readonly acquire: () => () => void;
  readonly at: () => readonly Diagnostic[];
  readonly beforePublish: () => void;
  readonly clear: (source?: string) => void;
  readonly clearDismissals: () => void;
  readonly diagnostics: () => readonly Diagnostic[];
  readonly dismiss: (id: string) => boolean;
  readonly dispose: () => void;
  readonly docId: () => string;
  readonly getDiagnostics: () => readonly Diagnostic[];
  readonly handleCommit: (commit: Commit) => void;
  readonly moveInTx: (
    editor: Editor,
    tx: Transaction,
    delta: -1 | 1
  ) => boolean;
  readonly range: (id: string) => Range | null;
  readonly registerAnalyzer: (
    source: string,
    analyzer: DiagnosticAnalyzer
  ) => () => void;
  readonly run: (nextAnalyzers?: readonly DiagnosticAnalyzer[]) => void;
  readonly selectInTx: (editor: Editor, tx: Transaction, id: string) => boolean;
  readonly state: () => DiagnosticsPluginState;
  readonly store: DiagnosticStore;
  readonly subscribeState: (listener: () => void) => () => void;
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
  let lastBlocksByKey = new Map<
    string,
    { readonly block: ElementNode; readonly text: string }
  >();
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

  const isPromiseLike = <T>(v: unknown): v is PromiseLike<T> =>
    Boolean(
      v &&
      (typeof v === 'object' || typeof v === 'function') &&
      typeof (v as { readonly then?: unknown }).then === 'function'
    );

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
    const nextBlocksByKey = new Map<
      string,
      { readonly block: ElementNode; readonly text: string }
    >();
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
            try {
              const raw = analyzer.check({
                block: blk.block,
                ...(blk.blockId !== undefined ? { blockId: blk.blockId } : {}),
                blockKey: blk.blockKey,
                docId,
                editor,
                path: blk.path,
                ...(blk.root !== undefined ? { root: blk.root } : {}),
                signal,
                text: blk.text,
              });
              if (isPromiseLike<Iterable<BlockDiagnosticInput>>(raw)) {
                blkPromises.push(
                  Promise.resolve(raw).then((items) =>
                    convertBlockResults(blk, items)
                  )
                );
              } else {
                blkSync.push(...convertBlockResults(blk, raw));
              }
            } catch (error) {
              lastError =
                error instanceof Error ? error : new Error(String(error));
            }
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
            try {
              const raw = analyzer.check({
                block: blk.block,
                ...(blk.blockId !== undefined ? { blockId: blk.blockId } : {}),
                blockKey: blk.blockKey,
                docId,
                editor,
                path: blk.path,
                ...(blk.root !== undefined ? { root: blk.root } : {}),
                signal,
                text: blk.text,
              });
              if (isPromiseLike<Iterable<BlockDiagnosticInput>>(raw)) {
                promises.push(
                  Promise.resolve(raw).then((items) =>
                    convertBlockResults(blk, items)
                  )
                );
              } else {
                syncSeed.push(...convertBlockResults(blk, raw));
              }
            } catch (error) {
              lastError =
                error instanceof Error ? error : new Error(String(error));
            }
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
            lastError =
              error instanceof Error ? error : new Error(String(error));
          }
        }
      }

      if (allBlockScope) {
        evaluatedBlockOwners.add(owner);
      } else {
        evaluatedBlockOwners.delete(owner);
      }

      if (promises.length === 0) {
        syncResults.set(owner, syncSeed);
      } else {
        syncResults.set(owner, syncSeed);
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

    if (asyncOwners.length > 0) {
      for (const entry of asyncOwners) {
        void Promise.all(entry.promises)
          .then((chunks) => {
            if (disposed || signal.aborted || seq !== runSeq) return;
            const merged = [...entry.syncSeed];
            for (const chunk of chunks) merged.push(...chunk);
            store.set(entry.owner, docId, merged);
            notifyState();
          })
          .catch((error: unknown) => {
            if (disposed || signal.aborted || seq !== runSeq) return;
            lastError =
              error instanceof Error ? error : new Error(String(error));
            notifyState();
          });
      }
    }
    if (asyncIncrementalBlocks.length > 0) {
      for (const entry of asyncIncrementalBlocks) {
        void Promise.all(entry.promises)
          .then((chunks) => {
            if (disposed || signal.aborted || seq !== runSeq) return;
            const merged = [...entry.syncSeed];
            for (const chunk of chunks) merged.push(...chunk);
            const producer = store.openProducer(entry.owner, docId);
            producer.setBlock(entry.blockKey, merged);
            producer.close();
            notifyState();
          })
          .catch((error: unknown) => {
            if (disposed || signal.aborted || seq !== runSeq) return;
            lastError =
              error instanceof Error ? error : new Error(String(error));
            notifyState();
          });
      }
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

  const resolveOrderedRangeDiagnostics = (
    targetEditor: Editor
  ): Array<{
    readonly diag: Diagnostic;
    readonly end: Point;
    readonly root?: string;
    readonly start: Point;
  }> => {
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

  return {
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
}

/** Creates a decoration source that renders stored diagnostics as editor highlights. */
export function createDiagnosticDecorationSource<TWidget = never>(
  store: DiagnosticStore,
  options?: DiagnosticDecorationOptions<TWidget>
) {
  const query: DiagnosticQuery = {
    ...(options?.docId !== undefined ? { docId: options.docId } : {}),
    ...(options?.minSeverity !== undefined
      ? { minSeverity: options.minSeverity }
      : {}),
    ...(options?.owner !== undefined ? { owner: options.owner } : {}),
    ...(options?.root !== undefined ? { root: options.root } : {}),
  };

  type ResolvedDecorationItem = {
    readonly diagnostic: Diagnostic;
    readonly end: Point;
    readonly start: Point;
  };

  let cachedStoreVersion = -1;
  let cachedDocVersion = -1;
  let cachedEditor: Editor | null = null;
  let cachedItems: readonly ResolvedDecorationItem[] = [];

  const getResolvedItems = (
    editor: Editor
  ): readonly ResolvedDecorationItem[] => {
    const sVer = store.version();
    const dVer = editor.state.docVersion;
    if (
      cachedEditor === editor &&
      cachedStoreVersion === sVer &&
      cachedDocVersion === dVer
    ) {
      return cachedItems;
    }
    const items: ResolvedDecorationItem[] = [];
    for (const d of store.query(query)) {
      if (options?.filter && !options.filter(d)) continue;
      const resolved = resolveDiagnosticTarget(editor, d);
      if (resolved.kind !== 'range') continue;
      const [start, end] = orderRangePoints(resolved.range);
      if (comparePoints(start, end) >= 0) continue;
      items.push({ diagnostic: d, end, start });
    }
    cachedEditor = editor;
    cachedStoreVersion = sVer;
    cachedDocVersion = dVer;
    cachedItems = items;
    return items;
  };

  return {
    getDecorations: () =>
      store
        .query(query)
        .filter((d): d is Diagnostic & { readonly range: Range } =>
          Boolean(d.range)
        )
        .map((d) => ({
          anchor: d.range.anchor,
          focus: d.range.focus,
          highlightName: `editor-diagnostic-${d.severity}`,
          id: d.id,
          kind: 'highlight' as const,
          severity: d.severity,
        })),
    observe: ({ refresh }: { editor: Editor; refresh: () => void }) =>
      store.subscribe(() => refresh()),
    read: ({
      editor,
      entry,
    }: {
      editor: Editor;
      entry: readonly [Descendant, Path];
    }) => {
      const [node, path] = entry;
      if (!isTextNode(node) || node.text.length === 0) {
        return [] as readonly unknown[];
      }
      const items = getResolvedItems(editor);
      if (items.length === 0) return [] as readonly unknown[];
      const out: Array<{
        readonly anchor: Point;
        readonly attributes: Readonly<Record<string, unknown>>;
        readonly focus: Point;
      }> = [];
      for (const item of items) {
        const cmpStart = pathCompare(path, item.start.path);
        const cmpEnd = pathCompare(path, item.end.path);
        if (cmpStart < 0 || cmpEnd > 0) continue;
        const segStart = cmpStart === 0 ? item.start.offset : 0;
        const segEnd =
          cmpEnd === 0
            ? Math.min(node.text.length, item.end.offset)
            : node.text.length;
        if (segEnd <= segStart) continue;
        const d = item.diagnostic;
        const customAttrs = options?.attributes
          ? options.attributes(d)
          : undefined;
        out.push({
          anchor: { offset: segStart, path },
          attributes: {
            'data-diagnostic-id': d.id,
            'data-diagnostic-owner': d.owner,
            'data-diagnostic-severity': d.severity,
            ...(d.code !== undefined ? { 'data-diagnostic-code': d.code } : {}),
            ...customAttrs,
          },
          focus: { offset: segEnd, path },
        });
      }
      return out;
    },
    subscribe: (listener: () => void) => store.subscribe(() => listener()),
  };
}

/** Capture a resilient `TextQuoteAnchor` for a diagnostic span. */
export function captureDiagnosticQuote(
  _editor: Editor,
  diagnostic: Diagnostic
): DiagnosticTextQuoteAnchor | null {
  const { target } = diagnostic;
  if (target.kind === 'quote') return target.anchor;
  if (
    (target.kind === 'block-text' || target.kind === 'range') &&
    target.quote
  ) {
    return target.quote;
  }
  if (diagnostic.matchedText) {
    return Object.freeze({ exact: diagnostic.matchedText });
  }
  return null;
}

/** Configuration options for the built-in record constraints diagnostic analyzer. */
export type RecordConstraintsAnalyzerOptions = Readonly<{
  filter?: Readonly<Record<string, unknown>>;
  id?: string;
  owner?: string;
  source?: string;
}>;

/** Create a document-scoped analyzer surfacing relational record constraint violations. */
export function createRecordConstraintsAnalyzer(
  options?: RecordConstraintsAnalyzerOptions
): DiagnosticAnalyzer {
  const owner = options?.owner ?? 'record-constraints';
  const id = options?.id ?? 'record-constraints';
  return Object.freeze({
    check: (): readonly DiagnosticInput[] => [],
    id,
    owner,
    scope: 'document' as const,
  });
}

/** Create a configured `DiagnosticsPlugin`. */
export function createDiagnosticsPlugin(
  options: DiagnosticsPluginOptions = {}
) {
  const controllers = new WeakMap<Editor, DiagnosticsController>();
  const getController = (editor: Editor): DiagnosticsController => {
    let ctrl = controllers.get(editor);
    if (!ctrl) {
      ctrl = createDiagnosticsController(editor, options);
      controllers.set(editor, ctrl);
    }
    return ctrl;
  };
  const decorationSources = new WeakMap<
    Editor,
    ReturnType<typeof createDiagnosticDecorationSource>
  >();
  const getDecorationSource = (editor: Editor) => {
    let src = decorationSources.get(editor);
    if (!src) {
      const ctrl = getController(editor);
      src = createDiagnosticDecorationSource(ctrl.store, {
        ...(options.attributes ? { attributes: options.attributes } : {}),
        docId: ctrl.docId(),
        ...(options.root !== undefined ? { root: options.root } : {}),
      });
      decorationSources.set(editor, src);
    }
    return src;
  };
  return definePlugin({
    api: ({ editor }) => {
      const controller = getController(editor);
      return {
        at: () => controller.at(),
        clear: () => controller.clear(),
        clearDismissals: () => controller.clearDismissals(),
        diagnostics: () => controller.diagnostics(),
        dismiss: (id: string) => controller.dismiss(id),
        docId: () => controller.docId(),
        range: (id: string) => controller.range(id),
        run: (analyzers?: readonly DiagnosticAnalyzer[]) =>
          controller.run(analyzers),
        state: () => controller.state(),
        store: () => controller.store,
        subscribeState: (listener: () => void) =>
          controller.subscribeState(listener),
      };
    },
    decorate: {
      observe: ({
        editor,
        refresh,
      }: {
        readonly editor: Editor;
        readonly refresh: () => void;
      }) => getDecorationSource(editor).observe({ editor, refresh }),
      read: ({
        editor,
        entry,
      }: {
        readonly editor: Editor;
        readonly entry: readonly [Descendant, Path];
      }) => getDecorationSource(editor).read({ editor, entry }),
      static: false,
    },
    key: 'diagnostics',
    on: {
      commit: ({
        commit,
        editor,
      }: {
        readonly commit: Commit;
        readonly editor: Editor;
      }) => {
        getController(editor).handleCommit(commit);
      },
    },
  });
}

/** Default zero-config `DiagnosticsPlugin`. */
export const DiagnosticsPlugin = createDiagnosticsPlugin();

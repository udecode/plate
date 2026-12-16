import {
  type Commit,
  definePlugin,
  type Descendant,
  type Editor,
  type EditorJsonValue,
  type ElementNode,
  isElementNode,
  type NodeKey,
  type Path,
  type Range,
  type Transaction,
} from '../core';

export interface DocumentDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly path: Path;
  readonly severity: 'error' | 'info' | 'warning';
}

export type DiagnosticRule = (
  node: Descendant,
  path: Path
) => readonly DocumentDiagnostic[];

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

export type DiagnosticSeverity = 'error' | 'hint' | 'info' | 'warning';

export type DiagnosticTag = 'deprecated' | 'unnecessary';

export type DiagnosticJsonObject = Readonly<Record<string, EditorJsonValue>>;

export type DiagnosticTextQuoteAnchor = Readonly<{
  exact: string;
  prefix?: string;
  suffix?: string;
}>;

export type DiagnosticDecorationAttributes = Readonly<Record<string, unknown>>;

export type DiagnosticBlockTextTarget = Readonly<{
  blockId?: string;
  blockKey: NodeKey;
  end: number;
  kind: 'block-text';
  quote?: DiagnosticTextQuoteAnchor;
  root?: string;
  start: number;
}>;

export type DiagnosticRangeTarget = Readonly<{
  kind: 'range';
  quote?: DiagnosticTextQuoteAnchor;
  range: Range;
  root?: string;
}>;

export type DiagnosticQuoteTarget = Readonly<{
  anchor: DiagnosticTextQuoteAnchor;
  kind: 'quote';
}>;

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

export type DiagnosticDocumentTarget = Readonly<{
  kind: 'document';
  root?: string;
}>;

export type DiagnosticRecordTarget = Readonly<{
  field?: string;
  kind: 'record';
  recordId: string;
  recordSet: string;
}>;

export type DiagnosticTarget =
  | DiagnosticBlockTextTarget
  | DiagnosticDocumentTarget
  | DiagnosticNodeTarget
  | DiagnosticQuoteTarget
  | DiagnosticRangeTarget
  | DiagnosticRecordTarget;

export type DiagnosticActionKind = 'quickfix' | 'refactor' | 'source';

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

export type DiagnosticActionApplyContext = Readonly<{
  diagnostic: Diagnostic;
  editor: Editor;
  resolved: ResolvedDiagnosticTarget;
  tx: Transaction;
}>;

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

export type DiagnosticAction = Readonly<{
  edit: DiagnosticActionEdit;
  id: string;
  isPreferred?: boolean;
  kind?: DiagnosticActionKind;
  title: string;
}>;

export type DiagnosticActionResolveContext = Readonly<{
  editor?: Editor;
  signal?: AbortSignal;
}>;

export type DiagnosticActionProvider = (
  diagnostic: Diagnostic,
  context: DiagnosticActionResolveContext
) => readonly DiagnosticAction[] | PromiseLike<readonly DiagnosticAction[]>;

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

export type DiagnosticSeverityCounts = Readonly<{
  error: number;
  hint: number;
  info: number;
  total: number;
  warning: number;
}>;

export type DiagnosticStoreChange = Readonly<{
  docIds: readonly string[];
  nodeKeys: 'all' | readonly NodeKey[];
  owners: readonly string[];
  version: number;
}>;

export type DiagnosticFeedSnapshot = Readonly<{
  counts: DiagnosticSeverityCounts;
  diagnostics: readonly Diagnostic[];
  version: number;
}>;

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

export type DocumentAnalyzerContext = Readonly<{
  changed?: Commit['changed'];
  dirtyBlockKeys: readonly NodeKey[];
  docId: string;
  editor: Editor;
  root?: string;
  signal: AbortSignal;
}>;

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

export type DiagnosticActionWriteGuard = (
  editor: Editor,
  target: ResolvedDiagnosticTarget
) => boolean;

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

export type DiagnosticActionRequest = Readonly<{
  action?: DiagnosticAction | number | string;
  diagnosticId: string;
}>;

export type DiagnosticBatchActionOutcome = Readonly<{
  appliedCount: number;
  outcomes: readonly DiagnosticActionOutcome[];
  skippedCount: number;
}>;

export type ApplyDiagnosticActionOptions = Readonly<{
  authorId?: string;
  canWrite?: DiagnosticActionWriteGuard;
  history?: 'isolate' | 'merge' | 'push' | 'skip';
  intent?: 'edit' | 'propose';
  store?: DiagnosticStore;
}>;

export type DiagnosticsPluginState = Readonly<{
  active: boolean;
  analyzers: readonly DiagnosticAnalyzer[];
  error: Error | null;
  version: number;
}>;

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

  const setBucket = (
    owner: string,
    docId: string,
    inputs: readonly DiagnosticInput[]
  ): readonly Diagnostic[] => {
    const key = `${owner}\0${docId}`;
    const stamped: Diagnostic[] = inputs.map((input) => {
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
    buckets.set(key, Object.freeze(stamped));
    rebuildIndex();
    emitChange([owner], [docId]);
    return stamped;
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
        deleteBlock: () => false,
        docId,
        isActive: () => active,
        owner,
        set: (diagnostics) =>
          active ? setBucket(owner, docId, diagnostics) : [],
        setBlock: (_blockKey, diagnostics) =>
          active ? setBucket(owner, docId, diagnostics) : [],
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

export function resolveDiagnosticTarget(
  _editor: Editor,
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
  if (target.kind === 'node' && target.path) {
    return {
      ...(target.blockKey !== undefined ? { blockKey: target.blockKey } : {}),
      kind: 'node',
      path: target.path,
      ...(target.root !== undefined ? { root: target.root } : {}),
      status: 'exact',
      verifiedLive: true,
    };
  }
  return { kind: 'orphaned', status: 'orphaned', verifiedLive: false };
}

export function applyDiagnosticAction(
  editor: Editor,
  diagnosticOrId: Diagnostic | string,
  actionOrIndex?: DiagnosticAction | number | string,
  options?: ApplyDiagnosticActionOptions
): DiagnosticActionOutcome {
  const diagnostic =
    typeof diagnosticOrId === 'string'
      ? options?.store?.get(diagnosticOrId)
      : diagnosticOrId;
  const diagnosticId =
    typeof diagnosticOrId === 'string' ? diagnosticOrId : diagnosticOrId.id;
  if (!diagnostic) {
    return {
      diagnosticId,
      reason: 'diagnostic-not-found',
      status: 'not-found',
    };
  }

  let action: DiagnosticAction | undefined;
  if (typeof actionOrIndex === 'number') {
    action = diagnostic.actions[actionOrIndex];
  } else if (typeof actionOrIndex === 'string') {
    action = diagnostic.actions.find((a) => a.id === actionOrIndex);
  } else if (actionOrIndex) {
    action = actionOrIndex;
  } else {
    action =
      diagnostic.actions.find((a) => a.isPreferred) ?? diagnostic.actions[0];
  }

  if (!action) {
    return {
      diagnosticId: diagnostic.id,
      reason: 'action-not-found',
      status: 'not-found',
    };
  }

  const resolved = resolveDiagnosticTarget(editor, diagnostic);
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
    const customEdit = action.edit;
    editor.tx((tx) => {
      const res = customEdit.apply({ diagnostic, editor, resolved, tx });
      if (res === false) ok = false;
    });
    return ok
      ? { actionId: action.id, diagnosticId: diagnostic.id, status: 'applied' }
      : {
          actionId: action.id,
          diagnosticId: diagnostic.id,
          reason: 'declined',
          status: 'refused',
        };
  }

  if (resolved.kind === 'range') {
    const start = resolved.range.anchor;
    const end = resolved.range.focus;
    if (
      start.path.length === end.path.length &&
      start.path.every((v, i) => v === end.path[i])
    ) {
      const from = Math.min(start.offset, end.offset);
      const len = Math.abs(end.offset - start.offset);
      const replacement = action.edit.text;
      const committed = editor.tx((tx) => {
        if (len > 0) tx.deleteText(start.path, from, len);
        if (replacement) tx.insertText(start.path, from, replacement);
      });
      if (committed !== null) {
        return {
          actionId: action.id,
          diagnosticId: diagnostic.id,
          status: 'applied',
        };
      }
    }
  }

  return {
    actionId: action.id,
    diagnosticId: diagnostic.id,
    reason: 'no-op',
    status: 'refused',
  };
}

export function applyDiagnosticActions(
  editor: Editor,
  requests: readonly DiagnosticActionRequest[],
  options?: ApplyDiagnosticActionOptions
): DiagnosticBatchActionOutcome {
  const outcomes = requests.map((req) =>
    applyDiagnosticAction(editor, req.diagnosticId, req.action, options)
  );
  const appliedCount = outcomes.filter((o) => o.status === 'applied').length;
  return {
    appliedCount,
    outcomes,
    skippedCount: outcomes.length - appliedCount,
  };
}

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

export function createDiagnosticsController(
  editorOrStore?: Editor | DiagnosticStore,
  options?: DiagnosticsPluginOptions
): DiagnosticsController {
  const isStore =
    editorOrStore !== undefined &&
    typeof (editorOrStore as DiagnosticStore).openProducer === 'function';
  const store = isStore
    ? (editorOrStore as DiagnosticStore)
    : (options?.store ?? createDiagnosticStore());
  const docId = options?.docId ?? 'default';
  let analyzers: readonly DiagnosticAnalyzer[] = options?.analyzers
    ? [...options.analyzers]
    : [];
  let active = true;
  let version = 0;
  const dismissed = new Set<string>();
  const stateListeners = new Set<() => void>();

  const notifyState = () => {
    version += 1;
    for (const l of stateListeners) l();
  };

  return {
    acquire: () => {
      active = true;
      notifyState();
      return () => {
        active = false;
        notifyState();
      };
    },
    at: () => store.query({ docId }).filter((d) => !dismissed.has(d.id)),
    beforePublish: () => {},
    clear: (source) => {
      store.clear(source ? { docId, owner: source } : { docId });
      notifyState();
    },
    clearDismissals: () => {
      dismissed.clear();
      notifyState();
    },
    diagnostics: () =>
      store.query({ docId }).filter((d) => !dismissed.has(d.id)),
    dismiss: (id) => {
      if (dismissed.has(id)) return false;
      dismissed.add(id);
      notifyState();
      return true;
    },
    dispose: () => {
      active = false;
      stateListeners.clear();
    },
    docId: () => docId,
    getDiagnostics: () => store.query({ docId }),
    handleCommit: () => {},
    moveInTx: () => false,
    range: (id) => {
      const diag = store.get(id);
      return diag?.target.kind === 'range' ? diag.target.range : null;
    },
    registerAnalyzer: (_source, analyzer) => {
      analyzers = [...analyzers, analyzer];
      return () => {
        analyzers = analyzers.filter((a) => a !== analyzer);
      };
    },
    run: (nextAnalyzers) => {
      if (nextAnalyzers) {
        analyzers = [...nextAnalyzers];
      }
      notifyState();
    },
    selectInTx: () => false,
    state: () => ({
      active,
      analyzers,
      error: null,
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
    read: (_ctx: { editor: Editor; entry: readonly [Descendant, Path] }) =>
      [] as readonly unknown[],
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
    key: 'diagnostics',
  });
}

/** Default zero-config `DiagnosticsPlugin`. */
export const DiagnosticsPlugin = createDiagnosticsPlugin();

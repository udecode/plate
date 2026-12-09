import type {
  DecorationAttributes,
  Editor,
  EditorCommit,
  EditorJsonObject,
  EditorUpdateTransaction,
  Element,
  NodeKey,
  Path,
  Range,
  RootKey,
  TextQuoteAnchor,
} from '../index';

/** Severity level assigned to a diagnostic finding (`error`, `warning`, `info`, or `hint`). */
export type DiagnosticSeverity = 'error' | 'hint' | 'info' | 'warning';

/** Optional display classification tag on a diagnostic (`deprecated` or `unnecessary`). */
export type DiagnosticTag = 'deprecated' | 'unnecessary';

/** Inline text span target anchored to a specific text block and UTF-16 offset range. */
export type DiagnosticBlockTextTarget = Readonly<{
  blockId?: string;
  blockKey: NodeKey;
  end: number;
  kind: 'block-text';
  quote?: TextQuoteAnchor;
  root?: RootKey;
  start: number;
}>;

/** Explicit document `Range` target with an optional fallback quote anchor. */
export type DiagnosticRangeTarget = Readonly<{
  kind: 'range';
  quote?: TextQuoteAnchor;
  range: Range;
  root?: RootKey;
}>;

/** Resilient `TextQuoteAnchor` target for display and navigation across edits or evictions. */
export type DiagnosticQuoteTarget = Readonly<{
  anchor: TextQuoteAnchor;
  kind: 'quote';
}>;

/** Block or element target identified by live key, durable node ID, or document path. */
export type DiagnosticNodeTarget =
  | Readonly<{
      blockKey: NodeKey;
      kind: 'node';
      nodeId?: string;
      path?: Path;
      root?: RootKey;
    }>
  | Readonly<{
      blockKey?: NodeKey;
      kind: 'node';
      nodeId: string;
      path?: Path;
      root?: RootKey;
    }>
  | Readonly<{
      blockKey?: NodeKey;
      kind: 'node';
      nodeId?: string;
      path: Path;
      root?: RootKey;
    }>;

/** Whole-document or named-root diagnostic target without a narrower span or node. */
export type DiagnosticDocumentTarget = Readonly<{
  kind: 'document';
  root?: RootKey;
}>;

/** Keyed record diagnostic target pointing to a record set, record id, and optional field. */
export type DiagnosticRecordTarget = Readonly<{
  field?: string;
  kind: 'record';
  recordId: string;
  recordSet: string;
}>;

/** Discriminated union of all location targets a diagnostic can point to. */
export type DiagnosticTarget =
  | DiagnosticBlockTextTarget
  | DiagnosticDocumentTarget
  | DiagnosticNodeTarget
  | DiagnosticQuoteTarget
  | DiagnosticRangeTarget
  | DiagnosticRecordTarget;

/** Intent classification for a diagnostic action (`quickfix`, `refactor`, or `source`). */
export type DiagnosticActionKind = 'quickfix' | 'refactor' | 'source';

/** Result of resolving a diagnostic target against a live editor view, including live write verification status. */
export type ResolvedDiagnosticTarget =
  | Readonly<{
      blockKey?: NodeKey;
      distance?: number;
      kind: 'range';
      range: Range;
      root?: RootKey;
      status: 'exact' | 'fuzzy';
      verifiedLive: boolean;
    }>
  | Readonly<{
      blockKey?: NodeKey;
      kind: 'node';
      path: Path;
      root?: RootKey;
      status: 'exact';
      verifiedLive: boolean;
    }>
  | Readonly<{
      kind: 'document';
      root?: RootKey;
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

/** Transactional context passed to a custom diagnostic action's `apply` callback. */
export type DiagnosticActionApplyContext = Readonly<{
  diagnostic: Diagnostic;
  editor: Editor;
  resolved: ResolvedDiagnosticTarget;
  tx: EditorUpdateTransaction;
}>;

/** Edit payload executed by a diagnostic action: either a text replacement or a synchronous transaction callback. */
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

/** Actionable quick-fix or refactor attached to (or lazily resolved for) a diagnostic. */
export type DiagnosticAction = Readonly<{
  edit: DiagnosticActionEdit;
  id: string;
  isPreferred?: boolean;
  kind?: DiagnosticActionKind;
  title: string;
}>;

/** Optional editor and abort-signal context passed when lazily resolving actions for a diagnostic. */
export type DiagnosticActionResolveContext = Readonly<{
  editor?: Editor;
  signal?: AbortSignal;
}>;

/** Callback that lazily computes additional `DiagnosticAction`s for diagnostics owned by a namespace. */
export type DiagnosticActionProvider = (
  diagnostic: Diagnostic,
  context: DiagnosticActionResolveContext
) => readonly DiagnosticAction[] | PromiseLike<readonly DiagnosticAction[]>;

/** Input payload published into a `DiagnosticStore` before store-owned ID and owner metadata are stamped. */
export type DiagnosticInput = Readonly<{
  actions?: readonly DiagnosticAction[];
  code?: string;
  data?: EditorJsonObject;
  hasLazyActions?: boolean;
  matchedText?: string;
  message: string;
  severity: DiagnosticSeverity;
  source?: string;
  tags?: readonly DiagnosticTag[];
  target: DiagnosticTarget;
}>;

/** Immutable diagnostic record stored under an `(owner, docId)` namespace with a unique store-minted `id`. */
export type Diagnostic = Readonly<{
  actions: readonly DiagnosticAction[];
  code?: string;
  data?: EditorJsonObject;
  docId: string;
  hasLazyActions: boolean;
  id: string;
  matchedText?: string;
  message: string;
  owner: string;
  severity: DiagnosticSeverity;
  source?: string;
  tags?: readonly DiagnosticTag[];
  target: DiagnosticTarget;
}>;

/** Filter predicate for querying, counting, or snapshotting diagnostics from a `DiagnosticStore`. */
export type DiagnosticQuery = Readonly<{
  blockKey?: NodeKey;
  code?: string;
  docId?: string | readonly string[];
  minSeverity?: DiagnosticSeverity;
  owner?: string | readonly string[];
  recordId?: string;
  recordSet?: string;
  root?: RootKey;
  severity?: DiagnosticSeverity | readonly DiagnosticSeverity[];
}>;

/** Aggregated diagnostic counts broken down by severity level and total. */
export type DiagnosticSeverityCounts = Readonly<{
  error: number;
  hint: number;
  info: number;
  total: number;
  warning: number;
}>;

/** Change notification emitted by `DiagnosticStore.subscribe` listing affected documents, owners, and block keys. */
export type DiagnosticStoreChange = Readonly<{
  docIds: readonly string[];
  nodeKeys: 'all' | readonly NodeKey[];
  owners: readonly string[];
  version: number;
}>;

/** Memoized, referentially stable feed snapshot (`counts`, `diagnostics`, `version`) for UI subscriptions. */
export type DiagnosticFeedSnapshot = Readonly<{
  counts: DiagnosticSeverityCounts;
  diagnostics: readonly Diagnostic[];
  version: number;
}>;

/** Generation-fenced producer lease for publishing diagnostics into one `(owner, docId)` store bucket. */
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

/** Multi-owner, multi-document diagnostic store with secondary block indexes, severity counts, and lazy action resolution. */
export type DiagnosticStore = Readonly<{
  batch: <TResult>(fn: () => TResult) => TResult;
  clear: (filter?: Readonly<{ docId?: string; owner?: string }>) => boolean;
  counts: (query?: DiagnosticQuery) => DiagnosticSeverityCounts;
  docIds: (owner?: string) => readonly string[];
  get: (id: string) => Diagnostic | undefined;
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
    docId: string,
    diagnostics: readonly DiagnosticInput[]
  ) => readonly Diagnostic[];
  snapshot: (query?: DiagnosticQuery) => DiagnosticFeedSnapshot;
  subscribe: (listener: (change: DiagnosticStoreChange) => void) => () => void;
  version: () => number;
}>;

/** Block-scoped diagnostic match returned by a block analyzer using UTF-16 offsets within the block's projected text. */
export type BlockDiagnosticInput = Readonly<{
  actions?: readonly DiagnosticAction[];
  code?: string;
  data?: EditorJsonObject;
  end: number;
  hasLazyActions?: boolean;
  message: string;
  severity: DiagnosticSeverity;
  source?: string;
  start: number;
  tags?: readonly DiagnosticTag[];
}>;

/** Context supplied to a `scope: 'block'` diagnostic analyzer for one projected text block. */
export type BlockAnalyzerContext = Readonly<{
  block: Element;
  blockId?: string;
  blockKey: NodeKey;
  docId: string;
  editor: Editor;
  path: Path;
  root?: RootKey;
  signal: AbortSignal;
  text: string;
}>;

/** Context supplied to a `scope: 'document'` diagnostic analyzer with the dirty block keys from the latest commit. */
export type DocumentAnalyzerContext = Readonly<{
  changed?: EditorCommit['changed'];
  dirtyBlockKeys: readonly NodeKey[];
  docId: string;
  editor: Editor;
  root?: RootKey;
  signal: AbortSignal;
}>;

/** Incremental block- or document-scoped diagnostic analyzer belonging to a named `owner` namespace. */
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

/** Predicate checked before applying a diagnostic action to verify whether the target range or node is writable. */
export type DiagnosticActionWriteGuard = (
  editor: Editor,
  target: ResolvedDiagnosticTarget
) => boolean;

/** Discriminated outcome returned after attempting to apply a diagnostic action (`applied`, `refused`, `stale`, `not-found`, `read-only`, or `failed`). */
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

/** Single diagnostic and action selector pair passed to batch action execution APIs. */
export type DiagnosticActionRequest = Readonly<{
  action?: DiagnosticAction | number | string;
  diagnosticId: string;
}>;

/** Aggregated result returned by `applyDiagnosticActions` for a single-editor batch transaction. */
export type DiagnosticBatchActionOutcome = Readonly<{
  appliedCount: number;
  outcomes: readonly DiagnosticActionOutcome[];
  skippedCount: number;
}>;

/** Options controlling write authorization, history grouping, proposing intent, and store lookup when applying diagnostic actions. */
export type ApplyDiagnosticActionOptions = Readonly<{
  authorId?: string;
  canWrite?: DiagnosticActionWriteGuard;
  history?: 'isolate' | 'merge' | 'push' | 'skip';
  intent?: 'edit' | 'propose';
  store?: DiagnosticStore;
}>;

/** Snapshot of `DiagnosticsPlugin` active state, configured analyzers, last analyzer error, and state version. */
export type DiagnosticsPluginState = Readonly<{
  active: boolean;
  analyzers: readonly DiagnosticAnalyzer[];
  error: Error | null;
  version: number;
}>;

/** Configuration options for `createDiagnosticsPlugin` and `createDiagnosticsController`. */
export type DiagnosticsPluginOptions = Readonly<{
  analyzers?: readonly DiagnosticAnalyzer[];
  attributes?: (diagnostic: Diagnostic) => DecorationAttributes;
  canWrite?: DiagnosticActionWriteGuard;
  captureQuotes?: boolean;
  docId?: string;
  maxConcurrent?: number;
  root?: RootKey;
  store?: DiagnosticStore;
}>;

/** Configuration options for `createDiagnosticDecorationSource`, including owner/severity filtering and optional widget rendering. */
export type DiagnosticDecorationOptions<TWidget = never> = Readonly<{
  attributes?: (diagnostic: Diagnostic) => DecorationAttributes;
  docId?: string;
  filter?: (diagnostic: Diagnostic) => boolean;
  id?: string;
  minSeverity?: DiagnosticSeverity;
  owner?: string | readonly string[];
  renderWidget?: (
    diagnostic: Diagnostic,
    resolved: ResolvedDiagnosticTarget
  ) => TWidget | null | undefined;
  root?: RootKey;
}>;

/** Numeric severity precedence map (`error: 4`, `warning: 3`, `info: 2`, `hint: 1`) used for overlap flattening and sorting. */
export const SEVERITY_RANK: Readonly<Record<DiagnosticSeverity, number>> =
  Object.freeze({
    error: 4,
    hint: 1,
    info: 2,
    warning: 3,
  });

import type {
  Editor,
  ElementNode,
  Json,
  NodeJSON,
  NodeKey,
  Receipt,
  Span,
  Transaction,
} from '../../core';

/** Tree index path used by stateless node diagnostics. */
export type DiagnosticPath = readonly number[];

/** Simple path-bound diagnostic returned by stateless node rules. */
export interface DocumentDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly path: DiagnosticPath;
  readonly severity: Exclude<DiagnosticSeverity, 'hint'>;
}

/** Stateless rule inspecting a single node and path to emit diagnostics. */
export type DiagnosticRule = (
  node: NodeJSON,
  path: DiagnosticPath
) => readonly DocumentDiagnostic[];

/** Severity level categorizing a diagnostic entry. */
export type DiagnosticSeverity = 'error' | 'hint' | 'info' | 'warning';

/** Optional classification tag attached to a diagnostic. */
export type DiagnosticTag = 'deprecated' | 'unnecessary';

/** JSON-serializable metadata map attached to a diagnostic. */
export type DiagnosticJsonObject = Readonly<Record<string, Json>>;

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
  range: Span;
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
      path?: DiagnosticPath;
      root?: string;
    }>
  | Readonly<{
      blockKey?: NodeKey;
      kind: 'node';
      nodeId: string;
      path?: DiagnosticPath;
      root?: string;
    }>
  | Readonly<{
      blockKey?: NodeKey;
      kind: 'node';
      nodeId?: string;
      path: DiagnosticPath;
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
      range: Span;
      root?: string;
      status: 'exact' | 'fuzzy';
      verifiedLive: boolean;
    }>
  | Readonly<{
      blockKey?: NodeKey;
      kind: 'node';
      path: DiagnosticPath;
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
  path?: DiagnosticPath;
  range?: Span;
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
  path: DiagnosticPath;
  root?: string;
  signal: AbortSignal;
  text: string;
}>;

/** Context passed to a document-scoped diagnostic analyzer. */
export type DocumentAnalyzerContext = Readonly<{
  receipt?: Receipt;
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

/** Configuration options for the built-in record constraints diagnostic analyzer. */
export type RecordConstraintsAnalyzerOptions = Readonly<{
  filter?: Readonly<Record<string, unknown>>;
  id?: string;
  owner?: string;
  source?: string;
}>;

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
  readonly handleCommit: (receipt: Receipt) => void;
  readonly moveInTx: (
    editor: Editor,
    tx: Transaction,
    delta: -1 | 1
  ) => boolean;
  readonly range: (id: string) => Span | null;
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

/** Numeric severity ordering mapping each diagnostic severity to its priority rank. */
export const SEVERITY_RANK: Readonly<Record<DiagnosticSeverity, number>> =
  Object.freeze({
    error: 4,
    hint: 1,
    info: 2,
    warning: 3,
  });

/** A replacement option on a finding, with an optional UI button label. */
export type LintFix = Readonly<{
  label?: string;
  text: string;
}>;

/** A live diagnostic produced for one text block, with no stored offsets. */
export type LintFinding = Readonly<{
  fixes: readonly LintFix[];
  id: string;
  message: string;
  ruleId: string;
  severity: DocumentDiagnostic['severity'];
  text: string;
}>;

/** A rule's match: UTF-16 offsets into the checked text, a message and fixes. */
export type LintMatch = Readonly<{
  end: number;
  fixes?: ReadonlyArray<LintFix | string>;
  message: string;
  start: number;
}>;

/** A sync or async content check that runs on one text block at a time. */
export type LintRule = Readonly<{
  check: (
    text: string,
    context: Readonly<{
      block: ElementNode;
      editor: Editor;
      signal: AbortSignal;
    }>
  ) => Iterable<LintMatch> | PromiseLike<Iterable<LintMatch>>;
  id: string;
  severity: LintFinding['severity'];
}>;

/** Public reactive state for `LintPlugin`. */
export type LintPluginState = Readonly<{
  active: boolean;
  error: Error | null;
  rules: readonly LintRule[];
  version: number;
}>;

/** Configuration options for the document lint plugin. */
export interface LintOptions {
  readonly component?: unknown;
  readonly decorate?: Readonly<{
    readonly attributes?: Readonly<Record<string, string>>;
  }>;
  readonly initialState?: Partial<LintPluginState>;
  readonly rules?: readonly LintRule[];
  readonly [key: string]: unknown;
}

/** Read API exposed by the lint plugin for querying and running rules. */
export type LintApi = Readonly<{
  at: () => readonly LintFinding[];
  clear: () => void;
  dismiss: (id: string) => boolean;
  findings: () => readonly LintFinding[];
  range: (id: string) => Span | null;
  run: (rules?: readonly LintRule[]) => readonly LintFinding[];
}>;

/** Commands exposed by the lint plugin to fix or navigate findings. */
export type LintCommands = Readonly<{
  fix: (id: string, index?: number, tx?: Transaction) => boolean;
  move: (delta: -1 | 1, tx?: Transaction) => boolean;
  select: (id: string, tx?: Transaction) => boolean;
}>;

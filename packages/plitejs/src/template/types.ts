import type {
  DecorationAttributes,
  Editor,
  EditorDocumentValue,
  EditorJsonValue,
  NodeKey,
  Path,
  ReadElement,
  RootKey,
} from '../index';

/** Primitive or array value kind supported by typed template variable slots. */
export type TemplateValueKind =
  | 'array'
  | 'boolean'
  | 'date'
  | 'json'
  | 'number'
  | 'string';

/** Comparison operator supported by leaf template condition tests. */
export type TemplateConditionOp =
  | 'above'
  | 'below'
  | 'blank'
  | 'equals'
  | 'filled'
  | 'includes'
  | 'not-equals'
  | 'not-includes';

/** Leaf predicate evaluating one variable path against an operator and optional operand. */
export type TemplateConditionTest = Readonly<{
  op: TemplateConditionOp;
  value?: boolean | number | string;
  var: string;
}>;

/** Composable boolean expression tree (`all`, `any`, `not`, or leaf test) guarding conditional blocks. */
export type TemplateCondition =
  | TemplateConditionTest
  | Readonly<{ all: readonly TemplateCondition[] }>
  | Readonly<{ any: readonly TemplateCondition[] }>
  | Readonly<{ not: TemplateCondition }>;

/** Block-level branching (`if`/`elseIf`/`else`) and iteration (`repeat`/`as`/`keyBy`) rule stored on an element. */
export type TemplateClauseRule = Readonly<{
  as?: string;
  else?: true;
  elseIf?: TemplateCondition;
  if?: TemplateCondition;
  keyBy?: string;
  repeat?: string;
  slotId?: string;
}>;

/** Optional safety caps bounding condition complexity, nesting depth, repeat expansion, output nodes, and text length. */
export type TemplateLimits = Readonly<{
  maxConditionClauses?: number;
  maxConditionDepth?: number;
  maxDepth?: number;
  maxOutputNodes?: number;
  maxRepeatItems?: number;
  maxRows?: number;
  maxTextLength?: number;
}>;

/** Resolved non-optional safety limits enforced across template evaluation and instantiation. */
export type ResolvedTemplateLimits = Readonly<{
  maxConditionClauses: number;
  maxConditionDepth: number;
  maxDepth: number;
  maxOutputNodes: number;
  maxRepeatItems: number;
  maxRows: number;
  maxTextLength: number;
}>;

/** Default safety limits preventing adversarial condition, depth, repeat, or text blowups. */
export const DEFAULT_TEMPLATE_LIMITS: ResolvedTemplateLimits = Object.freeze({
  maxConditionClauses: 32,
  maxConditionDepth: 6,
  maxDepth: 64,
  maxOutputNodes: 20_000,
  maxRepeatItems: 500,
  maxRows: 500,
  maxTextLength: 100_000,
});

/** Policy for unresolved variables and missing repeat collections. */
export type TemplateMissingPolicy = 'blank' | 'error' | 'keep';

/** View-local display mode for live template projection (`author` shows all branches; `live` hides inactive branches). */
export type TemplateProjectionMode = 'author' | 'live';

/** Schema-neutral descriptor for a typed inline or block variable slot (OOXML `w:sdt` / Accord `TemplateMark` shape). */
export type TemplateVariableSlot = Readonly<{
  fallback?: string;
  format?: string;
  kind?: TemplateValueKind;
  path: string;
  readOnly?: boolean;
  slotId: string;
}>;

/** Schema-neutral descriptor for a conditional block branch (`if`, `elseIf`, or `else`). */
export type TemplateConditionalSlot = Readonly<{
  branch: 'else' | 'elseIf' | 'if';
  condition?: TemplateCondition;
  slotId?: string;
}>;

/** Schema-neutral descriptor for a repeating block/row slot. */
export type TemplateRepeatSlot = Readonly<{
  as?: string;
  collection: string;
  keyBy?: string;
  slotId: string;
}>;

/** Schema-neutral descriptor for a clause library transclusion slot. */
export type TemplateClauseSlot = Readonly<{
  clauseId: string;
  locked?: boolean;
  slotId: string;
  sourceDocId?: string;
  version?: string;
}>;

/** Schema-neutral adapter teaching the template runtime how to recognize slots in any element schema. */
export type TemplateSlotAdapter = Readonly<{
  getClauseSlot?: (
    node: ReadElement | Readonly<Record<string, unknown>>
  ) => TemplateClauseSlot | null | undefined;
  getConditionalSlot?: (
    node: ReadElement | Readonly<Record<string, unknown>>
  ) => TemplateConditionalSlot | null | undefined;
  getRepeatSlot?: (
    node: ReadElement | Readonly<Record<string, unknown>>
  ) => TemplateRepeatSlot | null | undefined;
  getVariableSlot?: (
    node: ReadElement | Readonly<Record<string, unknown>>
  ) => TemplateVariableSlot | null | undefined;
  /** Scan coalesced text leaves for inline `{{var}}` tokens (default `true`). */
  inlineTokens?: boolean;
}>;

/** Serializable template document shape accepted by pure instantiation and mail-merge functions. */
export type TemplateDocumentInput = Readonly<{
  children: readonly unknown[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, unknown>>;
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

/** Formula getter passed to derived variable definitions evaluated inside `#29` `CalcGraph`. */
export type TemplateFormulaReader = (path: string) => unknown;

/** Pure derived variable formula evaluated incrementally via `#29` `CalcGraph`. */
export type TemplateVariableFormula = Readonly<{
  compute: (get: TemplateFormulaReader) => unknown;
  deps?: readonly string[];
  format?: string;
  path: string;
}>;

/** Diagnostic code emitted during live reactive evaluation or static instantiation. */
export type TemplateProblemCode =
  | 'calc-budget-exceeded'
  | 'clause-not-found'
  | 'cycle'
  | 'dangling-condition-ref'
  | 'duplicate-field-id'
  | 'duplicate-key'
  | 'duplicate-node-id'
  | 'forbidden-rule-target'
  | 'invalid-repeat-data'
  | 'invalid-rule'
  | 'invalid-token'
  | 'limit-exceeded'
  | 'missing-variable'
  | 'orphan-branch';

/** Structured diagnostic describing a validation, cycle, budget, or data error. */
export type TemplateProblem = Readonly<{
  code: TemplateProblemCode;
  detail: string;
  path?: ReadonlyArray<number | string>;
}>;

/** Resolved live state of one variable slot (`variableRef` element or inline `{{var}}` token). */
export type TemplateVariableProjection = Readonly<{
  cycle: boolean;
  deps: readonly string[];
  formattedValue: string;
  missing: boolean;
  nodeId?: string;
  nodeKey?: NodeKey;
  path: string;
  rawValue: unknown;
  slotId: string;
}>;

/** Resolved live state of one conditional block branch. */
export type TemplateConditionalProjection = Readonly<{
  active: boolean;
  branch: 'else' | 'elseIf' | 'if';
  chainHeadPath: Path;
  deps: readonly string[];
  nodeId?: string;
  nodeKey?: NodeKey;
  orphan: boolean;
  path: Path;
  root: RootKey;
  slotId?: string;
}>;

/** Incrementally evaluated item entry for a `repeatBlock`. */
export type TemplateRepeatItemProjection = Readonly<{
  index: number;
  itemKey: string;
  scope: Readonly<Record<string, unknown>>;
  value: unknown;
}>;

/** Resolved live state of one `repeatBlock` slot. */
export type TemplateRepeatProjection = Readonly<{
  as?: string;
  collection: string;
  invalid: boolean;
  itemCount: number;
  items: readonly TemplateRepeatItemProjection[];
  keyBy?: string;
  nodeId?: string;
  nodeKey?: NodeKey;
  path: Path;
  root: RootKey;
  slotId: string;
}>;

/** Immutable snapshot exposed by `TemplateController.snapshot()` for `useSyncExternalStore`. */
export type TemplateSnapshot = Readonly<{
  allBlocksInactive: boolean;
  conditionalsByPathKey: ReadonlyMap<string, TemplateConditionalProjection>;
  diagnostics: readonly TemplateProblem[];
  evalCount: number;
  inactiveNodeKeys: ReadonlySet<NodeKey>;
  mode: TemplateProjectionMode;
  repeatsBySlotId: ReadonlyMap<string, TemplateRepeatProjection>;
  variables: Readonly<Record<string, unknown>>;
  variableSlotsByNodeKey: ReadonlyMap<NodeKey, TemplateVariableProjection>;
  version: number;
}>;

/** Options for `createTemplateController(editor, options)`. */
export type TemplateControllerOptions = Readonly<{
  adapter?: TemplateSlotAdapter;
  /** External read-only data merged beneath `#1` document variable records (or prioritized via `dataPrecedence`). */
  data?: Readonly<Record<string, unknown>>;
  /** When `'records'` (default), `#1` document variable records override external `data`; when `'external'`, external `data` overrides records. */
  dataPrecedence?: 'external' | 'records';
  formatValue?: (value: unknown, format?: string) => string;
  formulas?: readonly TemplateVariableFormula[];
  limits?: TemplateLimits;
  /** Maximum `#29` `CalcGraph` work units per flush (default `200_000`). */
  maxCalcWork?: number;
  missingPolicy?: TemplateMissingPolicy;
  mode?: TemplateProjectionMode;
  root?: RootKey;
}>;

/** Options for `TemplateController.remerge(nextData, options?)`. */
export type TemplateRemergeOptions = Readonly<{
  /** How duplicate `itemKey`s are handled: `'error'` (default, fail-closed pre-write) or `'index'` (append `#ordinal` with diagnostic). */
  duplicateKeyPolicy?: 'error' | 'index';
  /** Whether user-edited repeat rows are preserved (`'preserve'`, default) or overwritten (`'overwrite'`). */
  editedRowPolicy?: 'overwrite' | 'preserve';
  /** Optional predicate identifying blocks with comments/annotations that should not be silently deleted on item removal. */
  hasProtectedAnnotations?: (blockId: string) => boolean;
  /** Undo history behavior (`'record'` default for user-initiated remerge; `'skip'` for external CRM feeds). */
  history?: 'record' | 'skip';
  /** Deterministic seed for minting new repeat-row block IDs (default `'remerge'`). */
  idSeed?: string;
  /** Whether to materialize/reconcile keyed `repeatBlock` rows in place (default `true`). */
  reconcileRepeats?: boolean;
}>;

/** Outcome returned by `TemplateController.remerge(...)`. */
export type TemplateRemergeResult =
  | Readonly<{
      diagnostics: readonly TemplateProblem[];
      insertedRowIds: readonly string[];
      movedRowIds: readonly string[];
      ok: true;
      preservedEditedRowIds: readonly string[];
      removedRowIds: readonly string[];
      retainedProtectedRowIds: readonly string[];
      updatedVariables: readonly string[];
    }>
  | Readonly<{
      diagnostics: readonly TemplateProblem[];
      duplicates?: readonly string[];
      ok: false;
      reason: 'duplicate-key' | 'invalid-data' | 'propose-only' | 'read-only';
    }>;

/** Live reactive template controller bound to one `Editor`. */
export type TemplateController = Readonly<{
  adapter: TemplateSlotAdapter;
  destroy: () => void;
  editor: Editor;
  getConditionalState: (
    path: Path,
    root?: RootKey
  ) => TemplateConditionalProjection | undefined;
  getMode: () => TemplateProjectionMode;
  getRepeatProjection: (slotId: string) => TemplateRepeatProjection | undefined;
  getVariable: (path: string) => unknown;
  isBlockActive: (path: Path, root?: RootKey) => boolean;
  remerge: (
    nextData: Readonly<Record<string, unknown>>,
    options?: TemplateRemergeOptions
  ) => TemplateRemergeResult;
  root: RootKey;
  setData: (
    nextData: Readonly<Record<string, unknown>>,
    options?: Readonly<{ merge?: boolean }>
  ) => void;
  setMode: (mode: TemplateProjectionMode) => void;
  setVariable: (
    path: string,
    value: EditorJsonValue,
    options?: Readonly<{
      history?: 'record' | 'skip';
      kind?: TemplateValueKind;
    }>
  ) => boolean;
  snapshot: () => TemplateSnapshot;
  subscribe: (listener: () => void) => () => void;
}>;

/** Options for `createTemplateDecorationSource(controller, options?)`. */
export type TemplateDecorationSourceOptions<TWidget = never> = Readonly<{
  /** Extra attributes attached to inactive blocks in `'author'` mode. */
  authorInactiveAttributes?: DecorationAttributes;
  /** Hide inactive conditional blocks via `BlockReplaceDecoration` in `'live'` mode (default `true`). */
  hideInactiveInLiveMode?: boolean;
  id?: string;
  /** Render custom widget for inline `{{var}}` tokens or void `variableRef` elements. */
  renderVariable?: (projection: TemplateVariableProjection) => TWidget;
  /** Optional placeholder rendered on the sole remaining host when `allBlocksInactive` is true. */
  renderAllInactive?: () => TWidget;
  /** Element type name for table rows requiring `as: 'tr'` on `BlockReplaceDecoration` (default `'tableRow'`). */
  tableRowType?: string;
}>;

/** Options for pure `#4`/`#13` `createTemplateLens(options)`. */
export type TemplateLensOptions = Readonly<{
  adapter?: TemplateSlotAdapter;
  /** Explicit allowlist of variable keys visible in `template.variable` records (when `variableAccess !== 'none'`). */
  allowedVariables?: readonly string[];
  formulas?: readonly TemplateVariableFormula[];
  /** Explicit denylist of variable keys hidden from `template.variable` records. */
  hiddenVariables?: readonly string[];
  id?: string;
  /**
   * How nested inactive conditional blocks are handled by top-level `#4` `EditorLens` filtering:
   * - `'hide-enclosing'` (default): fail closed by hiding any enclosing top-level block containing an inactive nested conditional (zero wire leak over `#13`).
   * - `'ignore'`: filter top-level conditional blocks only.
   */
  nestedPolicy?: 'hide-enclosing' | 'ignore';
  /** Make the projected lens view read-only (default `false`). */
  readOnly?: boolean;
  /** Immutable static data snapshot (merged with `ctx.records` according to `dataPrecedence`). */
  staticData?: Readonly<Record<string, unknown>>;
  /** Precedence between `ctx.records` and `staticData` (default `'records'`). */
  dataPrecedence?: 'external' | 'records';
  /** Access level for `template.variable` records over the lens (default `'none'` for zero-leak counterparty portals). */
  variableAccess?: 'none' | 'read' | 'write';
}>;

/** One versioned entry in an external or workspace clause library. */
export type ClauseLibraryEntry = Readonly<{
  blocks: ReadonlyArray<Record<string, unknown>>;
  clauseId: string;
  digest?: string;
  sourceDocId?: string;
  title?: string;
  version: string;
}>;

/** Source interface resolving master clauses and historical base versions on demand. */
export type ClauseLibrarySource = Readonly<{
  getLatest: (clauseId: string) => ClauseLibraryEntry | null | undefined;
  getVersion?: (
    clauseId: string,
    version: string
  ) => ClauseLibraryEntry | null | undefined;
}>;

/** Structural diff/merge adapter matching the diff subpath (`compare`, `merge`, `conflictHunksOf`) without coupling `diff-match-patch-ts`. */
export type ClauseDiffAdapter = Readonly<{
  compare: (input: {
    after: unknown;
    before: unknown;
    identity?: 'authoritative' | 'heuristic';
    schema: Editor['read']['schema'];
  }) => Promise<unknown>;
  conflictHunksOf?: (mergeResult: unknown) => readonly unknown[];
  merge: (input: {
    base: unknown;
    current: unknown;
    incoming: unknown;
    resolutions?: readonly unknown[];
    schema: Editor['read']['schema'];
  }) => Promise<
    | Readonly<{ diff: { after: EditorDocumentValue }; kind: 'ready' }>
    | Readonly<{ conflicts: readonly unknown[]; kind: 'conflicts' }>
    | Readonly<{ kind: 'blocked'; reason: string }>
  >;
}>;

/** Atomic pinned base metadata stored inside `#1` `template.clauseBinding` records. */
export type ClauseBindingBase = Readonly<{
  digest: string;
  inlineBlocks?: ReadonlyArray<Record<string, unknown>>;
  version: string;
}>;

/** Stored `#1` CRDT record describing one clause occurrence in a document. */
export type ClauseBindingRecord = Readonly<{
  base: ClauseBindingBase;
  blockIds: readonly string[];
  clauseId: string;
  idSeed: string;
  overriddenAt?: string;
  overriddenBy?: string;
  rootKey: string;
  slotId: string;
  sourceDocId?: string;
  status: 'linked' | 'overridden';
}>;

/** Options for `createClauseLibraryController(editor, options)`. */
export type ClauseLibraryControllerOptions = Readonly<{
  /** Element type for linked clause portal nodes (default `'clauseRef'`). */
  clauseElementType?: string;
  /** Optional structural diff adapter required only for `diffClauseOverride` / `rebaseClauseOverride`. */
  diff?: ClauseDiffAdapter;
  /** Optional byte cap for inline `base.inlineBlocks` fallback when `source.getVersion` is absent (default `65_536`). */
  inlineBaseMaxBytes?: number;
  /** Named root prefix for `#16`-compatible shared clause bodies (default `'synced:'`). */
  rootPrefix?: string;
  /** `childRoots` slot name on linked portal elements (default `'body'`). */
  rootSlot?: string;
  source: ClauseLibrarySource;
}>;

/** Result union for `ClauseLibraryController.rebaseClauseOverride(...)`. */
export type ClauseRebaseResult =
  | Readonly<{
      appliedVersion: string;
      blockIds: readonly string[];
      kind: 'ready';
    }>
  | Readonly<{
      conflicts: readonly unknown[];
      hunks: readonly unknown[];
      kind: 'conflicts';
    }>
  | Readonly<{
      kind: 'stale';
      reason: 'document-changed';
    }>
  | Readonly<{
      kind: 'blocked';
      reason: string;
    }>;

/** Copy-on-override clause library controller over shared portal roots, typed CRDT records, and 3-way semantic diff/merge. */
export type ClauseLibraryController = Readonly<{
  diffClauseOverride: (
    slotId: string,
    options?: Readonly<{ against?: 'base' | 'latest' }>
  ) => Promise<
    | Readonly<{ comparison: unknown; ok: true }>
    | Readonly<{ ok: false; reason: string }>
  >;
  getBinding: (slotId: string) => ClauseBindingRecord | undefined;
  insertLinkedClause: (
    input: Readonly<{
      at?: Path;
      clauseId: string;
      idSeed?: string;
      slotId?: string;
    }>
  ) =>
    | Readonly<{ ok: true; rootKey: string; slotId: string }>
    | Readonly<{ ok: false; reason: string }>;
  listBindings: () => readonly ClauseBindingRecord[];
  overrideClause: (
    slotId: string,
    options?: Readonly<{
      actor?: string;
      at?: string;
      idSeed?: string;
      storeInlineBase?: boolean;
    }>
  ) =>
    | Readonly<{ blockIds: readonly string[]; ok: true; slotId: string }>
    | Readonly<{ ok: false; reason: string }>;
  rebaseClauseOverride: (
    slotId: string,
    options?: Readonly<{
      latest?: ClauseLibraryEntry;
      resolutions?: readonly unknown[];
    }>
  ) => Promise<ClauseRebaseResult>;
  revertClauseToLibrary: (
    slotId: string
  ) =>
    | Readonly<{ ok: true; rootKey: string; slotId: string }>
    | Readonly<{ ok: false; reason: string }>;
  syncLinkedClauses: () => Readonly<{
    skippedOverridden: readonly string[];
    synced: readonly string[];
  }>;
}>;

/** Hook allowing framework callers (e.g. `platejs/template`) to plug field-prefill or container normalization into `freezeTemplate`. */
export type FreezeTemplateNodeHook = Readonly<{
  /** Optional element types that cannot carry `templateRule` (e.g. `summary`, `tableCell`). */
  forbiddenRuleTargets?: ReadonlySet<string>;
  /** Transform an emitted element after variable substitution and deterministic ID minting. */
  onElement?: (
    element: Record<string, unknown>,
    ctx: Readonly<{
      intraRowRenames: ReadonlyMap<string, string>;
      itemIndex?: number;
      itemKey?: string;
      path: ReadonlyArray<number | string>;
      repeatSlotId?: string;
      scope: Readonly<Record<string, unknown>>;
    }>
  ) => Record<string, unknown> | null;
  /** Optional post-pass over a finalized element container (e.g. emptying tables/details). */
  onFinalizeContainer?: (
    element: Record<string, unknown>
  ) => Record<string, unknown> | null;
}>;

/** Input for live identity-preserving `instantiateTemplate(template, input)`. */
export type InstantiateTemplateInput = Readonly<{
  adapter?: TemplateSlotAdapter;
  data: Readonly<Record<string, unknown>>;
  formulas?: readonly TemplateVariableFormula[];
  /** Explicit deterministic seed used for all minted node, slot, and repeat-row IDs. */
  idSeed: string;
  limits?: TemplateLimits;
  /** Materialize keyed `repeatBlock` rows with `#1` `template.repeatInstance` tracking records (default `false`). */
  materializeRepeats?: boolean;
}>;

/** Output of live identity-preserving `instantiateTemplate(...)`. */
export type InstantiateTemplateResult =
  | Readonly<{
      document: TemplateDocumentInput;
      ok: true;
      stats: Readonly<{
        materializedRepeatRows: number;
        seededVariables: number;
        totalNodes: number;
      }>;
    }>
  | Readonly<{
      ok: false;
      problems: readonly [TemplateProblem, ...TemplateProblem[]];
    }>;

/** Input for deterministic frozen `freezeTemplate(template, input)`. */
export type FreezeTemplateInput = Readonly<{
  adapter?: TemplateSlotAdapter;
  clauseResolver?: (
    clauseId: string,
    version?: string
  ) => ClauseLibraryEntry | null | undefined;
  data: Readonly<Record<string, unknown>>;
  formatValue?: (value: unknown, format?: string) => string;
  formulas?: readonly TemplateVariableFormula[];
  hooks?: FreezeTemplateNodeHook;
  /** Explicit deterministic seed for repeat expansion and clause flattening (default `'freeze'`). */
  idSeed?: string;
  /** Custom repeat-ID strategy (`'seeded'` default uses `deriveTemplateNodeId`; `'suffix'` uses `${id}__r${index}`). */
  idStrategy?: 'seeded' | 'suffix';
  limits?: TemplateLimits;
  missingPolicy?: TemplateMissingPolicy;
}>;

/** Counters summarizing one `freezeTemplate` execution. */
export type FreezeTemplateStats = Readonly<{
  expandedRows: number;
  outputNodes: number;
  prunedBranches: number;
  resolvedClauses: number;
  substitutedTokens: number;
}>;

/** Output of `freezeTemplate(...)`. */
export type FreezeTemplateResult =
  | Readonly<{
      document: TemplateDocumentInput;
      ok: true;
      stats: FreezeTemplateStats;
    }>
  | Readonly<{
      ok: false;
      problems: readonly [TemplateProblem, ...TemplateProblem[]];
    }>;

/** Single recipient row for `runTemplateMailMerge(...)`. */
export type TemplateMailMergeRow = Readonly<{
  data: Readonly<Record<string, unknown>>;
  recipientId: string;
  recipientLabel?: string;
}>;

/** Options for `runTemplateMailMerge(...)`. */
export type TemplateMailMergeOptions = Readonly<{
  adapter?: TemplateSlotAdapter;
  clauseResolver?: (
    clauseId: string,
    version?: string
  ) => ClauseLibraryEntry | null | undefined;
  formatValue?: (value: unknown, format?: string) => string;
  formulas?: readonly TemplateVariableFormula[];
  hooks?: FreezeTemplateNodeHook;
  /** Base deterministic seed combined injectively with each `row.recipientId` (default `'merge'`). */
  idSeed?: string;
  idStrategy?: 'seeded' | 'suffix';
  limits?: TemplateLimits;
  missingPolicy?: TemplateMissingPolicy;
  /** Output mode per packet: `'frozen'` (default) or `'live'`. */
  mode?: 'frozen' | 'live';
}>;

/** Outcome for one recipient packet in `runTemplateMailMerge(...)`. */
export type TemplateMailMergePacket = Readonly<{
  document?: TemplateDocumentInput;
  ok: boolean;
  problems?: readonly TemplateProblem[];
  recipientId: string;
  recipientLabel?: string;
  rowIndex: number;
  seed: string;
}>;

/** Aggregate batch mail-merge report with isolated per-row outcomes. */
export type TemplateMailMergeBatchResult = Readonly<{
  failed: number;
  ok: boolean;
  packets: readonly TemplateMailMergePacket[];
  problems: readonly TemplateProblem[];
  succeeded: number;
}>;

/** Pure-TS OOXML `<w:sdtPr>` structured descriptor for DOCX boundary round-tripping. */
export type OoxmlSdtDescriptor = Readonly<{
  alias?: string;
  dataBinding?: Readonly<{
    prefixMappings?: string;
    storeItemId?: string;
    xpath: string;
  }>;
  kind: 'clause' | 'conditional' | 'repeat' | 'variable';
  lock?: 'contentLocked' | 'sdtContentLocked' | 'sdtLocked' | 'unlocked';
  preservedXml?: Readonly<Record<string, string>>;
  slotId?: string;
  tag?: string;
}>;

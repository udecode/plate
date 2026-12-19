/** 2D spreadsheet/grid cell address inside a `CalcGraph`. */
export type CalcCellRef = Readonly<{
  col: number;
  docId?: string;
  kind: 'cell';
  row: number;
  sheet: string;
}>;

/** Rectangular 2D range address inside a `CalcGraph`. */
export type CalcRangeRef = Readonly<{
  docId?: string;
  endCol: number;
  endRow: number;
  kind: 'range';
  sheet: string;
  startCol: number;
  startRow: number;
}>;

/** Single `#1` record field address inside a `CalcGraph`. */
export type CalcFieldRef = Readonly<{
  docId?: string;
  field: string;
  kind: 'field';
  recordId: string;
  recordSet: string;
}>;

/** Arbitrary domain-defined node address inside a `CalcGraph`. */
export type CalcCustomRef = Readonly<{
  docId?: string;
  id: string;
  kind: 'custom';
}>;

/** Unified typed node address supported by `CalcGraph`. */
export type CalcNodeRef =
  | CalcCellRef
  | CalcCustomRef
  | CalcFieldRef
  | CalcRangeRef;

/** Query addressing all values of `field` across `recordSet` (optionally scoped to `docId`). */
export type CalcFieldSetQuery = Readonly<{
  docId?: string;
  field: string;
  recordSet: string;
}>;

/** Canonical collision-free string identity for a `CalcNodeRef`. */
export type CalcNodeKey = string;

/** Pluggable summation arithmetic for `createSumReducer`. */
export type CalcSumArithmetic<TValue> = Readonly<{
  add: (left: TValue, right: TValue) => TValue | undefined;
  /**
   * Set `true` only for exact associative/invertible arithmetic (e.g., `BigInt` decimals or safe integers).
   * Floating-point arithmetic must leave this `false`/omitted so `createSumReducer` uses chunked monoid trees
   * and avoids catastrophic cancellation drift.
   */
  exact?: boolean;
  isError?: (value: TValue) => boolean;
  isNumeric?: (value: TValue) => boolean;
  sub?: (left: TValue, right: TValue) => TValue | undefined;
  zero: TValue;
}>;

/** Pluggable ordering arithmetic for `createMinReducer` and `createMaxReducer`. */
export type CalcCompareArithmetic<TValue> = Readonly<{
  compare: (left: TValue, right: TValue) => number | undefined;
  isError?: (value: TValue) => boolean;
  isNumeric?: (value: TValue) => boolean;
}>;

/**
 * Incremental range/field-set reducer passed directly to `ctx.reduceRange` or `ctx.reduceFieldSet`.
 * - Supply `combine` (associative monoid) for `O(chunk + log chunks)` incremental updates and prefix-range chaining.
 * - Supply `exactUpdate: true` + `update` for `O(1)` exact invertible updates (returning `undefined` falls back).
 */
export type CalcRangeReducer<TValue, TAcc = TValue> = Readonly<{
  combine?: (left: TAcc, right: TAcc) => TAcc;
  empty: () => TAcc;
  exactUpdate?: boolean;
  finalize?: (acc: TAcc) => TValue;
  fold: (acc: TAcc, value: TValue) => TAcc;
  /** Optional stable identity string for sharing cached range summaries across reducer instances. */
  id?: string;
  update?: (
    acc: TAcc,
    prev: TValue | undefined,
    next: TValue | undefined
  ) => TAcc | undefined;
}>;

/** Cycle metadata reported to `CalcCyclePolicy.onCycle` and `CalcGraph.getCycleInfo`. */
export type CalcCycleInfo = Readonly<{
  iterations: number;
  nodes: readonly CalcNodeRef[];
  reason: 'cycle' | 'non-convergent';
}>;

/** Deterministic cycle handling policy for strongly connected components in `CalcGraph`. */
export type CalcCyclePolicy<TValue> =
  | Readonly<{
      mode: 'error';
      onCycle: (info: CalcCycleInfo, node: CalcNodeRef) => TValue;
    }>
  | Readonly<{
      initialValue: TValue | ((node: CalcNodeRef) => TValue);
      maxIterations?: number;
      mode: 'fixed-point';
      onCycle: (info: CalcCycleInfo, node: CalcNodeRef) => TValue;
    }>;

/** One occupied cell inside a positional `CalcRangeSnapshot`. */
export type CalcRangeEntry<TValue> = Readonly<{
  col: number;
  row: number;
  value: TValue;
}>;

/** Positional snapshot returned by `ctx.readRange(range)`, preserving exact `(row, col)` alignment. */
export type CalcRangeSnapshot<TValue> = Readonly<{
  endCol: number;
  endRow: number;
  entries: () => ReadonlyArray<CalcRangeEntry<TValue>>;
  get: (row: number, col: number) => TValue | undefined;
  startCol: number;
  startRow: number;
}>;

/** Evaluation context passed to a formula's `compute(ctx)` callback. */
export type CalcEvalContext<TValue> = Readonly<{
  /** Read a node and record a dependency (registers a placeholder if the target is currently absent). */
  read: (ref: CalcNodeRef) => TValue | undefined;
  /** Read a positional 2D range snapshot via a compressed `RangeNode` edge. */
  readRange: (range: CalcRangeRef) => CalcRangeSnapshot<TValue>;
  /** Reduce all `#1` record fields matching `(docId?, recordSet, field)` incrementally. */
  reduceFieldSet: <TAcc>(
    query: CalcFieldSetQuery,
    reducer: CalcRangeReducer<TValue, TAcc>
  ) => TValue;
  /** Reduce a 2D range via a compressed `RangeNode` edge using chunked/chained or exact incremental updates. */
  reduceRange: <TAcc>(
    range: CalcRangeRef,
    reducer: CalcRangeReducer<TValue, TAcc>
  ) => TValue;
}>;

/** Formula node definition registered via `CalcGraph.setFormula`. */
export type CalcFormulaSpec<TValue> = Readonly<{
  compute: (ctx: CalcEvalContext<TValue>) => TValue;
  /** Optional static dependencies registered eagerly before first evaluation. */
  deps?: readonly CalcNodeRef[];
}>;

/** Summary returned by `CalcGraph.flush()` and delivered to `CalcGraph.subscribe(...)` listeners. */
export type CalcFlushResult = Readonly<{
  changed: readonly CalcNodeRef[];
  cycles: readonly CalcNodeRef[];
  revision: number;
}>;

/**
 * Structural join-semilattice contract accepted by `CalcGraphOptions.sensitivity`
 * (satisfied directly by `SensitivityLattice` with zero package coupling).
 */
export type CalcSensitivityLatticeLike<TLabel = unknown> = Readonly<{
  bottom: TLabel;
  equals?: (left: TLabel, right: TLabel) => boolean;
  join: (left: TLabel, right: TLabel) => TLabel;
  normalize?: (label: TLabel) => TLabel;
  top?: TLabel;
}>;

/** Sensitivity/taint propagation configuration on `createCalcGraph`. */
export type CalcSensitivityOptions<TLabel = unknown> = Readonly<{
  /** Cycle taint strategy (`'fail-closed'` default joins cycles with `lattice.top`; `'join-inputs'` joins SCC inputs). */
  cyclePolicy?: 'fail-closed' | 'join-inputs';
  /** Optional explicit declassification hook per node. */
  declassify?: (
    ref: CalcNodeRef
  ) => Readonly<{ label: TLabel; sever?: boolean }> | undefined;
  lattice: CalcSensitivityLatticeLike<TLabel>;
}>;

/** Configuration options for `createCalcGraph`. */
export type CalcGraphOptions<TValue, TLabel = unknown> = Readonly<{
  cycle?: CalcCyclePolicy<TValue>;
  equals?: (left: TValue, right: TValue) => boolean;
  /** Maximum node evaluations per flush before throwing `CalcBudgetExceededError` (default `1_000_000`). */
  maxWork?: number;
  /** Optional monotonic sensitivity-label propagation across dynamic deps, ranges, field sets, and cycles. */
  sensitivity?: CalcSensitivityOptions<TLabel>;
}>;

/** Thrown when a `CalcGraph.flush()` exceeds its configured `maxWork` DoS budget. */
export class CalcBudgetExceededError extends Error {
  readonly limit: number;

  constructor(limit: number) {
    super(`CalcGraph flush exceeded maxWork budget (${limit}).`);
    this.name = 'CalcBudgetExceededError';
    this.limit = limit;
  }
}

/** Static dependency analysis result returned by `analyzeCalcDependencies`. */
export type CalcDependencyAnalysis = Readonly<{
  cycleBlocked: ReadonlySet<string>;
  cycleNodes: ReadonlySet<string>;
  cycles: ReadonlyArray<readonly string[]>;
  depths: ReadonlyMap<string, number>;
  topoOrder: readonly string[];
}>;

/** Incremental range-compressed dependency graph engine. */
export type CalcGraph<TValue, TLabel = unknown> = Readonly<{
  batch: <TResult>(fn: () => TResult) => TResult;
  clear: () => void;
  clearDoc: (docId: string) => void;
  cycleNodes: () => readonly CalcNodeRef[];
  flush: () => CalcFlushResult;
  /** Flushes dirty state if needed so callers never read stale values. */
  get: (ref: CalcNodeRef) => TValue | undefined;
  getCycleInfo: (ref: CalcNodeRef) => CalcCycleInfo | null;
  /** Direct recorded dependencies of a formula node (flushes dirty state if needed). */
  getDependencies: (ref: CalcNodeRef) => readonly CalcNodeRef[];
  /** Propagated sensitivity label for `ref` (returns `undefined` when `options.sensitivity` is unset). */
  getSensitivity: (ref: CalcNodeRef) => TLabel | undefined;
  has: (ref: CalcNodeRef) => boolean;
  invalidate: (ref: CalcNodeRef) => void;
  removeNode: (ref: CalcNodeRef) => boolean;
  revision: () => number;
  setFormula: (ref: CalcNodeRef, spec: CalcFormulaSpec<TValue>) => void;
  setInput: (ref: CalcNodeRef, value: TValue) => void;
  /** Attach or clear an input sensitivity label on `ref` (marks sensitivity dirty even when value is unchanged). */
  setInputSensitivity: (ref: CalcNodeRef, label: TLabel | undefined) => void;
  subscribe: (listener: (result: CalcFlushResult) => void) => () => void;
}>;

/** Structural editor contract accepted by `connectEditorCalc` (satisfied by `Editor`). */
export type CalcEditorSource = Readonly<{
  read: Readonly<{
    records: Readonly<{
      entries: (
        set: string
      ) => ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>]>;
      get: (
        set: string,
        id: string
      ) => Readonly<Record<string, unknown>> | undefined;
    }>;
  }>;
  subscribeCommit: (
    listener: (
      commit: Readonly<{
        changed: Readonly<{
          records: (set?: string) => ReadonlyArray<
            Readonly<{
              action: 'drop' | 'patch' | 'put';
              changedFields: readonly string[];
              id: string;
              recordSet: string;
            }>
          >;
        }>;
      }>
    ) => void
  ) => () => void;
}>;

/** Options for `connectEditorCalc`. */
export type ConnectEditorCalcOptions<TValue> = Readonly<{
  docId?: string;
  flushOnCommit?: boolean;
  mapFieldValue: (
    value: unknown,
    context: Readonly<{ field: string; recordId: string; recordSet: string }>
  ) => TValue | undefined;
  recordSets: readonly string[];
}>;

/** Structural workspace contract accepted by `connectWorkspaceCalc` (satisfied by `Workspace`). */
export type CalcWorkspaceSource = Readonly<{
  doc: (id: string) => Readonly<{
    editor: () => CalcEditorSource | null;
  }>;
  list: () => ReadonlyArray<Readonly<{ id: string }>>;
  readDocument: (id: string) => Promise<Readonly<{
    records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  }> | null>;
  subscribeDeltas: (
    listener: (
      delta: Readonly<{
        entries: ReadonlyArray<
          | Readonly<{
              docId: string;
              kind: 'upsert';
              recordDelta:
                | Readonly<{ kind: 'unchanged' }>
                | Readonly<{
                    kind: 'ops';
                    ops: Readonly<
                      Record<string, Readonly<Record<string, string | null>>>
                    >;
                  }>
                | Readonly<{ kind: 'replace' }>;
            }>
          | Readonly<{ docId: string; kind: 'invalidate-content' | 'remove' }>
          | Readonly<{ kind: 'clear' }>
        >;
        grantGeneration: number;
      }>
    ) => void
  ) => () => void;
}>;

/** Options for `connectWorkspaceCalc`. */
export type ConnectWorkspaceCalcOptions<TValue> = Readonly<{
  flushOnDelta?: boolean;
  mapFieldValue: (
    value: unknown,
    context: Readonly<{
      docId: string;
      field: string;
      recordId: string;
      recordSet: string;
    }>
  ) => TValue | undefined;
  recordSets?: readonly string[];
}>;

/** Structural live query handle accepted by `connectWorkspaceQueryCalc` (satisfied by `WorkspaceLiveQuery`). */
export type CalcQuerySubscriptionSource<TRow> = Readonly<{
  snapshot: () => Readonly<{
    data: readonly TRow[] | undefined;
    status?: string;
  }>;
  subscribe: (listener: () => void) => () => void;
}>;

/** Options for `connectWorkspaceQueryCalc`. */
export type ConnectWorkspaceQueryCalcOptions<TRow, TValue> = Readonly<{
  flushOnChange?: boolean;
  getRowKey: (row: TRow) => string;
  mapRow: (
    row: TRow,
    rowKey: string
  ) => ReadonlyArray<readonly [CalcNodeRef, TValue]>;
}>;

/** Dependency edge relationship between predecessor (`id`) and successor task. */
export type ScheduleDependencyType = 'FF' | 'FS' | 'SF' | 'SS';

/** Single predecessor constraint on a `ScheduleTaskInput`. */
export type ScheduleDependency = Readonly<{
  /** Predecessor task ID. */
  id: string;
  /** Signed lag/lead offset (finite number, default `0`). */
  lag?: number;
  /** Dependency type (default `'FS'`). */
  type?: ScheduleDependencyType;
}>;

/** Input task passed to `computeCriticalPath`. */
export type ScheduleTaskInput = Readonly<{
  /** Predecessor task constraints (string shorthand defaults to `{ id, type: 'FS', lag: 0 }`). */
  dependencies?: ReadonlyArray<ScheduleDependency | string>;
  /** Non-negative finite duration (`>= 0`). */
  duration: number;
  /** Unique task identifier. */
  id: string;
  /** Optional upper bound on late finish (`LF <= maxFinish`, finite number). */
  maxFinish?: number;
  /** Optional lower bound on early start (`ES >= minStart`, finite number, default `0`). */
  minStart?: number;
}>;

/** Scheduled task output from `computeCriticalPath` (100% JSON-safe). */
export type ScheduledTask = Readonly<{
  cycleBlocked: boolean;
  duration: number;
  earlyFinish: number | null;
  earlyStart: number | null;
  freeFloat: number | null;
  id: string;
  inCycle: boolean;
  isCritical: boolean;
  lateFinish: number | null;
  lateStart: number | null;
  totalFloat: number | null;
}>;

/** Options for `computeCriticalPath`. */
export type CriticalPathOptions = Readonly<{
  /** Float threshold for `isCritical` (`totalFloat <= epsilon`, finite `>= 0`, default `1e-9`). */
  epsilon?: number;
  /** Optional target project finish deadline (finite number; defaults to computed `projectFinish`). */
  projectDeadline?: number;
}>;

/** Compact JSON-safe Critical Path Method (CPM) schedule result. */
export type CriticalPathResult = Readonly<{
  cycles: ReadonlyArray<readonly string[]>;
  projectFinish: number;
  tasks: readonly ScheduledTask[];
}>;

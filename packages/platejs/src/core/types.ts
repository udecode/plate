// Branded process-monotonic integer live identity vs persisted string NodeId.
/** Branded process-monotonic integer identity preserved across node edits. */
export type NodeKey = string & { readonly __nodeKey?: unique symbol };

/** Read-only integer index path locating a node inside a root tree. */
export type Path = readonly number[];

/** Caret location defined by a text leaf Path and UTF-16 character offset. */
export interface Point {
  /** Soft-wrap visual caret side (-1 = end of previous visual line, 1 = start of next). */
  readonly assoc?: -1 | 1;
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
}

/** Leaf node storing plain text and arbitrary mark properties. */
export interface TextNode {
  readonly text: string;
  readonly [mark: string]: unknown;
}

/** Container node with a semantic type string and child descendants. */
export interface ElementNode {
  readonly childRoots?: Readonly<Record<string, string | undefined>>;
  readonly children: readonly Descendant[];
  readonly id?: string;
  readonly type: string;
  readonly [prop: string]: unknown;
}

/** Union of ElementNode and TextNode representing any document tree node. */
export type Descendant = ElementNode | TextNode;

// Persisted document value (immutable data).
/** Immutable persisted document snapshot with children, named roots, records, and meta. */
export interface DocumentValue {
  readonly children: readonly Descendant[];
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly records?: Readonly<
    Record<string, Readonly<Record<string, Readonly<Record<string, unknown>>>>>
  >;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
}

// Structured selections preserved across core, DOM, React, history, and sync.
/** Structured anchor/focus text selection optionally scoped to a named root. */
export interface TextSelection {
  readonly anchor: Point;
  readonly focus: Point;
  readonly grid?: any;
  readonly kind?: 'text';
  readonly root?: string;
}

/** Structured selection containing multiple text ranges in one root. */
export interface MultiRangeSelection {
  readonly grid?: any;
  readonly kind: 'multi-range';
  readonly ranges: ReadonlyArray<{
    readonly anchor: Point;
    readonly focus: Point;
  }>;
  readonly root?: string;
}

/** Structured selection spanning a cell rectangle inside a table. */
export interface GridSelection {
  readonly anchorCell: readonly [number, number];
  readonly anchorCellPath?: Path;
  readonly focusCell: readonly [number, number];
  readonly focusCellPath?: Path;
  readonly grid?: any;
  readonly kind: 'grid';
  readonly root?: string;
  readonly tablePath: Path;
}

/** Structured selection referencing record ids within a named collection. */
export interface RecordSelection {
  readonly collection: string;
  readonly grid?: any;
  readonly ids: readonly string[];
  readonly kind: 'record';
}

/** Structured node-level selection targeting one or more element paths. */
export interface NodeSelectionType {
  readonly anchorPath?: Path;
  readonly focusPath?: Path;
  readonly grid?: any;
  readonly kind: 'node';
  readonly mode?: 'block' | 'inline' | (string & {});
  readonly paths: readonly Path[];
  readonly root?: string | null;
}

/** Discriminated union of text, multi-range, grid, node, and record selections. */
export type Selection =
  | GridSelection
  | MultiRangeSelection
  | NodeSelectionType
  | RecordSelection
  | TextSelection;

// Canonical invertible, multi-root, structural-intent + record Step union.
/** Target placement for v4 sync wire node steps. */
export type WirePlaceV4 =
  | Readonly<{ readonly index: number; readonly root: string }>
  | Readonly<{ readonly id: string; readonly index: number }>
  | Readonly<{ readonly id: string; readonly offset: number }>;

/** Property delta carried by v4 sync wire steps. */
export type WirePropDeltaV4 = Readonly<{
  readonly add?: Readonly<Record<string, readonly unknown[]>>;
  readonly remove?: Readonly<Record<string, readonly unknown[]>>;
  readonly set?: Readonly<Record<string, unknown>>;
  readonly unset?: readonly string[];
}>;

/** V4 sync wire step variants emitted on SyncSettledEvent changes. */
export type WireStepV4 =
  | Readonly<{
      readonly kind?: undefined;
      readonly marks?: Readonly<Record<string, unknown>>;
      readonly offset: number;
      readonly op: 'insert_text';
      readonly target: string;
      readonly text: string;
    }>
  | Readonly<{
      readonly kind?: undefined;
      readonly length: number;
      readonly offset: number;
      readonly op: 'delete_text';
      readonly target: string;
    }>
  | (WirePropDeltaV4 &
      Readonly<{
        readonly kind?: undefined;
        readonly length: number;
        readonly offset: number;
        readonly op: 'format_text';
        readonly target: string;
      }>)
  | Readonly<{
      readonly kind?: undefined;
      readonly node: ElementNode;
      readonly op: 'insert_node';
      readonly to: WirePlaceV4;
    }>
  | Readonly<{
      readonly id: string;
      readonly kind?: undefined;
      readonly op: 'remove_node';
    }>
  | Readonly<{
      readonly id: string;
      readonly kind?: undefined;
      readonly op: 'move_node';
      readonly to: WirePlaceV4;
    }>
  | Readonly<{
      readonly at: number;
      readonly id: string;
      readonly kind?: undefined;
      readonly newId: string;
      readonly op: 'split_node';
      readonly props?: Readonly<Record<string, unknown>>;
    }>
  | Readonly<{
      readonly kind?: undefined;
      readonly op: 'join_nodes';
      readonly source: string;
      readonly target: string;
    }>
  | (WirePropDeltaV4 &
      Readonly<{
        readonly id: string;
        readonly kind?: undefined;
        readonly op: 'set_props';
      }>)
  | Readonly<{
      readonly kind?: undefined;
      readonly length: number;
      readonly node: ElementNode;
      readonly offset: number;
      readonly op: 'wrap_inline';
      readonly target: string;
    }>
  | Readonly<{
      readonly id: string;
      readonly kind?: undefined;
      readonly op: 'unwrap_inline';
      readonly parent: string;
    }>
  | Readonly<{
      readonly kind?: undefined;
      readonly op: 'create_root';
      readonly root: string;
    }>
  | Readonly<{
      readonly kind?: undefined;
      readonly op: 'delete_root';
      readonly root: string;
    }>
  | Readonly<{
      readonly action: 'drop' | 'patch' | 'put';
      readonly delta?: WirePropDeltaV4 & {
        readonly increment?: Readonly<Record<string, number>>;
      };
      readonly expectedWriteId?: string | null;
      readonly expectedWriteIds?: Readonly<Record<string, string | null>>;
      readonly fieldWriteIds?: Readonly<Record<string, string>>;
      readonly id: string;
      readonly kind?: undefined;
      readonly op: 'patch_record';
      readonly record?: Readonly<Record<string, unknown>>;
      readonly recordSet: string;
      readonly writeId: string;
    }>;

/** Canonical invertible edit step covering text, marks, structure, roots, and records. */
export type Step =
  | {
      readonly insert: string;
      readonly kind: 'spliceText';
      readonly offset: number;
      readonly op?: undefined;
      readonly path: Path;
      readonly removed: string;
      readonly root?: string;
    }
  | {
      readonly kind: 'setLeafMarks';
      readonly next: Readonly<Record<string, unknown>>;
      readonly op?: undefined;
      readonly path: Path;
      readonly prev: Readonly<Record<string, unknown>>;
      readonly root?: string;
    }
  | {
      readonly index: number;
      readonly insert: readonly Descendant[];
      readonly kind: 'spliceChildren';
      readonly op?: undefined;
      readonly path: Path;
      readonly removed: readonly Descendant[];
      readonly root?: string;
    }
  | {
      readonly from: Path;
      readonly fromRoot?: string;
      readonly kind: 'moveNode';
      readonly op?: undefined;
      readonly to: Path;
      readonly toRoot?: string;
    }
  | {
      readonly kind: 'splitNode';
      readonly op?: undefined;
      readonly path: Path;
      readonly position: number;
      readonly props: Readonly<Record<string, unknown>>;
      readonly root?: string;
    }
  | {
      readonly kind: 'joinNodes';
      readonly op?: undefined;
      readonly path: Path;
      readonly position: number;
      readonly prevProps: Readonly<Record<string, unknown>>;
      readonly root?: string;
    }
  | {
      readonly kind: 'setProps';
      readonly next: Readonly<Record<string, unknown>>;
      readonly op?: undefined;
      readonly path: Path;
      readonly prev: Readonly<Record<string, unknown>>;
      readonly root?: string;
    }
  | {
      readonly kind: 'rootOp';
      readonly next?: readonly Descendant[];
      readonly op: 'create' | 'delete';
      readonly prev?: readonly Descendant[];
      readonly root: string;
    }
  | {
      readonly collection: string;
      readonly id: string;
      readonly kind: 'recordOp';
      readonly next: unknown;
      readonly op?: undefined;
      readonly prev: unknown;
    }
  | {
      readonly kind: 'setMeta';
      readonly next: Readonly<Record<string, unknown>>;
      readonly op?: undefined;
      readonly prev: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: 'setSelection';
      readonly next: Selection | null;
      readonly op?: undefined;
      readonly prev: Selection | null;
    }
  | WireStepV4;

/** Metadata tags, origin, history save/merge flags, and author info for a commit. */
export interface CommitMeta {
  readonly merge?: boolean;
  readonly origin?: string;
  readonly save?: boolean;
  readonly skipViewCaret?: boolean;
  readonly tags?: string | readonly string[];
  readonly userId?: string;
  readonly withoutPlacement?: boolean;
  readonly [key: string]: unknown;
}

/** Commit metadata requiring an explicit origin for step replay. */
export interface ReplayMeta extends CommitMeta {
  readonly origin: string;
}

/** Queryable set of keys, node keys, and anchors touched by a commit. */
export interface CommitChangedSet {
  readonly anchors: () => readonly any[];
  readonly has: (key: string) => boolean;
  readonly hasAny: (...keys: string[]) => boolean;
  readonly nodeKeys: (...args: any[]) => readonly NodeKey[];
  readonly [key: string]: unknown;
}

/** Effect emitted alongside a published commit. */
export interface CommitEffect<T = any> {
  readonly label?: string;
  readonly type: any;
  readonly value: T;
  readonly [key: string]: unknown;
}

/** Published transaction record containing before/after values, steps, and metadata. */
export interface Commit {
  readonly after: DocumentValue;
  readonly before: DocumentValue;
  readonly changed: CommitChangedSet;
  readonly changes: {
    readonly empty: boolean;
    readonly steps?: readonly Step[];
    readonly toJSON: () => Readonly<{
      readonly empty: boolean;
      readonly steps: readonly Step[];
      readonly version: number;
    }>;
  };
  readonly dirtyStateKeys: readonly string[];
  readonly docChanged: boolean;
  readonly effects: readonly CommitEffect[];
  readonly kitChanged?: {
    readonly affectedNodeTypes: readonly string[];
    readonly hasNewLeafSpecs?: boolean;
  };
  readonly id?: string;
  readonly meta: CommitMeta;
  readonly selectionAfter: Selection | null;
  readonly selectionBefore: Selection | null;
  readonly selectionChanged: boolean;
  readonly replaced?: boolean;
  readonly sessionSwapped?: boolean;
  readonly steps: readonly Step[];
  readonly tags: readonly string[];
  readonly value?: any;
  readonly version: number;
}

/** Final outcome of a history replay that settled or terminated. */
export type HistorySettlement =
  | Readonly<{ readonly status: 'applied'; readonly truncated?: boolean }>
  | Readonly<{
      readonly missingParents?: readonly string[];
      readonly reason: string;
      readonly status: 'blocked';
    }>
  | Readonly<{ readonly status: 'empty' }>
  | Readonly<{ readonly status: 'failed' }>
  | Readonly<{ readonly reason?: string; readonly status: 'skipped' }>;

/** Outcome of an undo, redo, or revert that completed synchronously. */
export type HistoryOutcome =
  | HistorySettlement
  | Readonly<{ readonly status: 'busy' }>;

/** Result of one `editor.api.history.undo()` or `redo()` call. */
export type HistoryResult =
  | HistoryOutcome
  | Readonly<{
      readonly settled: Promise<HistorySettlement>;
      readonly status: 'pending';
    }>;

/** Replay handler registration for custom history effects. */
export interface HistoryEffectRegistration<T = any> {
  readonly flush?: () => void;
  readonly replay?: (
    value: T,
    ctx: {
      readonly direction?: 'redo' | 'undo';
      readonly editor: any;
      readonly firstWrite: Promise<any> | null;
    }
  ) => unknown;
}

/** Recorded effect metadata exposed on history stack entries. */
export interface HistoryRecordedEffectItem {
  readonly label: string;
  readonly type?: unknown;
  readonly value?: any;
}

/** Read-only view of a single history stack entry. */
export interface HistoryEntryView {
  readonly effects: readonly HistoryRecordedEffectItem[];
  readonly id?: number;
  readonly origin?: string;
  readonly timestamp: number;
  readonly userId?: string;
}

/** Snapshot returned by `editor.read.history()`. */
export interface HistoryReadSnapshot {
  readonly pending: () => 'redo' | 'undo' | null;
  readonly redos: readonly HistoryEntryView[];
  readonly undos: readonly HistoryEntryView[];
}

/** Result returned by `history.record(...)`. */
export type HistoryRecordResult =
  | Readonly<{
      readonly settled?: Promise<any>;
      readonly status: 'recorded' | 'skipped';
    }>
  | Readonly<{
      readonly reason: string;
      readonly status: 'blocked';
    }>;

/** Extended runtime methods exposed by the history port for effect replay and stack inspection. */
export interface HistoryReplayExtensions {
  readonly allowsReplay?: (
    editor: import('./editor').Editor,
    direction: 'undo' | 'redo',
    options?: Readonly<Record<string, unknown>>
  ) => boolean | 'unavailable';
  readonly getSnapshot?: () => HistoryReadSnapshot;
  readonly pending?: () => 'redo' | 'undo' | null;
  readonly record?: (
    effect: unknown,
    value: unknown,
    options?: Readonly<Record<string, unknown>>
  ) => HistoryRecordResult;
  readonly redoResult?: (
    options?: Readonly<Record<string, unknown>>
  ) => HistoryResult;
  readonly register?: <T = any>(
    effect: unknown,
    options: HistoryEffectRegistration<T>
  ) => () => void;
  readonly revert?: (
    target: unknown,
    options?: Readonly<Record<string, unknown>>
  ) => HistoryResult;
  readonly undoResult?: (
    options?: Readonly<Record<string, unknown>>
  ) => HistoryResult;
}

/** Typed `editor.api.history` facade surface. */
export interface EditorHistoryApi {
  readonly canRedo: () => boolean;
  readonly canUndo: () => boolean;
  readonly clear?: () => void;
  readonly hasRedo?: () => boolean;
  readonly hasUndo?: () => boolean;
  readonly pending: () => 'redo' | 'undo' | null;
  readonly record: (
    effect: unknown,
    value: unknown,
    options?: Readonly<Record<string, unknown>>
  ) => HistoryRecordResult;
  readonly redo: (options?: Readonly<Record<string, unknown>>) => HistoryResult;
  readonly register: <T = any>(
    effect: unknown,
    options: HistoryEffectRegistration<T>
  ) => () => void;
  readonly revert?: (
    target: unknown,
    options?: Readonly<Record<string, unknown>>
  ) => HistoryResult;
  readonly undo: (options?: Readonly<Record<string, unknown>>) => HistoryResult;
}

/** Projected immutable snapshot returned by read pipelines. */
export interface ReadView {
  readonly children: readonly Descendant[];
  readonly dom?: Readonly<Record<string, unknown>>;
  readonly isFocused?: () => boolean;
  readonly isReadOnly?: () => boolean;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly records: Readonly<
    Record<string, Readonly<Record<string, Readonly<Record<string, unknown>>>>>
  >;
  readonly root?: () => string | null;
  readonly roots: Readonly<Record<string, readonly Descendant[]>>;
  readonly selection: Selection | null;
  readonly storedMarks: Readonly<Record<string, unknown>> | null;
  readonly [key: string]: unknown;
}

/** Result returned by beforeCommit hooks allowing or vetoing a commit. */
export type CommitAdmission =
  | { readonly allow: true }
  | {
      readonly allow: false;
      readonly reason: string;
      readonly refusal?: unknown;
    };

/** Pending transaction payload inspected by beforeCommit and prepareCommit hooks. */
export interface CommitDraft {
  readonly replaced?: boolean;
  readonly after: DocumentValue;
  readonly before: DocumentValue;
  readonly id?: string;
  readonly meta: CommitMeta;
  readonly selectionAfter: Selection | null;
  readonly selectionBefore: Selection | null;
  readonly steps: readonly Step[];
}

/** Type guard returning true when a value is a TextNode. */
export const isTextNode = (node: unknown): node is TextNode =>
  typeof node === 'object' &&
  node !== null &&
  typeof (node as TextNode).text === 'string';

/** Type guard returning true when a value is an ElementNode. */
export const isElementNode = (node: unknown): node is ElementNode =>
  typeof node === 'object' &&
  node !== null &&
  Array.isArray((node as ElementNode).children);

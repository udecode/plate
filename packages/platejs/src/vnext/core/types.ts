// Branded process-monotonic integer live identity vs persisted string NodeId.
/** Branded process-monotonic integer identity preserved across node edits. */
export type NodeKey = string & { readonly __nodeKey?: unique symbol };

/** Read-only integer index path locating a node inside a root tree. */
export type Path = readonly number[];

/** Caret location defined by a text leaf Path and UTF-16 character offset. */
export interface Point {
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
    Record<string, Readonly<Record<string, unknown>>>
  >;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  readonly [key: string]: unknown;
}

// Structured selections preserved across core, DOM, React, history, and sync.
/** Structured anchor/focus text selection optionally scoped to a named root. */
export interface TextSelection {
  readonly anchor: Point;
  readonly focus: Point;
  readonly kind?: 'text';
  readonly root?: string;
}

/** Structured selection containing multiple text ranges in one root. */
export interface MultiRangeSelection {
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
  readonly focusCell: readonly [number, number];
  readonly kind: 'grid';
  readonly root?: string;
  readonly tablePath: Path;
}

/** Structured selection referencing record ids within a named collection. */
export interface RecordSelection {
  readonly collection: string;
  readonly ids: readonly string[];
  readonly kind: 'record';
}

/** Structured node-level selection targeting one or more element paths. */
export interface NodeSelectionType {
  readonly anchorPath?: Path;
  readonly focusPath?: Path;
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
/** Canonical invertible edit step covering text, marks, structure, roots, and records. */
export type Step =
  | {
      readonly insert: string;
      readonly kind: 'spliceText';
      readonly offset: number;
      readonly path: Path;
      readonly removed: string;
      readonly root?: string;
    }
  | {
      readonly kind: 'setLeafMarks';
      readonly next: Readonly<Record<string, unknown>>;
      readonly path: Path;
      readonly prev: Readonly<Record<string, unknown>>;
      readonly root?: string;
    }
  | {
      readonly index: number;
      readonly insert: readonly Descendant[];
      readonly kind: 'spliceChildren';
      readonly path: Path;
      readonly removed: readonly Descendant[];
      readonly root?: string;
    }
  | {
      readonly from: Path;
      readonly fromRoot?: string;
      readonly kind: 'moveNode';
      readonly to: Path;
      readonly toRoot?: string;
    }
  | {
      readonly kind: 'splitNode';
      readonly path: Path;
      readonly position: number;
      readonly props: Readonly<Record<string, unknown>>;
      readonly root?: string;
    }
  | {
      readonly kind: 'joinNodes';
      readonly path: Path;
      readonly position: number;
      readonly prevProps: Readonly<Record<string, unknown>>;
      readonly root?: string;
    }
  | {
      readonly kind: 'setProps';
      readonly next: Readonly<Record<string, unknown>>;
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
      readonly prev: unknown;
    }
  | {
      readonly kind: 'setMeta';
      readonly next: Readonly<Record<string, unknown>>;
      readonly prev: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: 'setSelection';
      readonly next: Selection | null;
      readonly prev: Selection | null;
    };

/** Metadata tags, origin, history save/merge flags, and author info for a commit. */
export interface CommitMeta {
  readonly merge?: boolean;
  readonly origin?: string;
  readonly save?: boolean;
  readonly tags?: string | readonly string[];
  readonly userId?: string;
  readonly [key: string]: unknown;
}

/** Commit metadata requiring an explicit origin for step replay. */
export interface ReplayMeta extends CommitMeta {
  readonly origin: string;
}

export interface CommitChangedSet {
  readonly has: (key: string) => boolean;
  readonly hasAny: (...keys: string[]) => boolean;
  readonly nodeKeys: (...args: any[]) => readonly NodeKey[];
  readonly [key: string]: unknown;
}

/** Published transaction record containing before/after values, steps, and metadata. */
export interface Commit {
  readonly after: DocumentValue;
  readonly before: DocumentValue;
  readonly changed: CommitChangedSet;
  readonly changes: {
    readonly empty: boolean;
  };
  readonly docChanged: boolean;
  readonly kitChanged?: {
    readonly affectedNodeTypes: readonly string[];
    readonly hasNewLeafSpecs?: boolean;
  };
  readonly id?: string;
  readonly meta: CommitMeta;
  readonly selectionAfter: Selection | null;
  readonly selectionBefore: Selection | null;
  readonly selectionChanged: boolean;
  readonly sessionSwapped?: boolean;
  readonly steps: readonly Step[];
  readonly tags: readonly string[];
  readonly value?: any;
  readonly version: number;
}

/** Replay handler registration for custom history effects. */
export interface HistoryEffectRegistration<T = any> {
  readonly replay: (
    value: T,
    ctx: {
      readonly direction?: 'redo' | 'undo';
      readonly editor?: any;
      readonly firstWrite?: Promise<any>;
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

/** Extended runtime methods exposed by the history port for effect replay and stack inspection. */
export interface HistoryReplayExtensions {
  readonly getSnapshot?: () => HistoryReadSnapshot;
  readonly pending?: () => 'redo' | 'undo' | null;
  readonly record?: (
    effect: unknown,
    value: unknown,
    options?: Readonly<Record<string, unknown>>
  ) => void;
  readonly register?: <T = any>(
    effect: unknown,
    options: HistoryEffectRegistration<T>
  ) => () => void;
}

/** Projected immutable snapshot returned by read pipelines. */
export interface ReadView {
  readonly children: readonly Descendant[];
  readonly dom?: Readonly<Record<string, unknown>>;
  readonly isFocused?: () => boolean;
  readonly isReadOnly?: () => boolean;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly records: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly root?: () => string | null;
  readonly roots: Readonly<Record<string, readonly Descendant[]>>;
  readonly selection: Selection | null;
  readonly storedMarks: Readonly<Record<string, unknown>> | null;
  readonly [key: string]: unknown;
}

/** Result returned by beforeCommit hooks allowing or vetoing a commit. */
export type CommitAdmission =
  | { readonly allow: true }
  | { readonly allow: false; readonly reason: string };

/** Pending transaction payload inspected by beforeCommit and prepareCommit hooks. */
export interface CommitDraft {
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

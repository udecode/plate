/** Public contract of the record core: types, the id parsers and the kinds of columns. */
import { isReserved } from '../internal/engine-kit';
import type { DecimalWire } from '../internal/exact-number';
import type { DatabaseModel } from './schema';

export { isReserved };
export type { DecimalWire };

declare const brand: unique symbol;
type Id<Name extends string> = string & { readonly [brand]: Name };
/** Branded identifier for a database table. */
export type DatabaseId = Id<'DatabaseId'>;
/** Branded identifier for a row in a database table. */
export type RowId = Id<'RowId'>;
/** Branded identifier for a column in a database table. */
export type ColumnId = Id<'ColumnId'>;

const MAX_ID = 128;
/** Whether text can be stored in a document, in SQLite and in a record key without a change. */
export const isStorableText = (text: string): boolean =>
  !text.includes('\u0000') && text.isWellFormed();
const parse = <T extends string>(raw: unknown): T | null =>
  typeof raw === 'string' &&
  raw !== '' &&
  raw.length <= MAX_ID &&
  isStorableText(raw) &&
  !isReserved(raw)
    ? (raw as T)
    : null;
/** Validates and brands a raw value as a DatabaseId, or returns null. */
export const databaseId = (raw: unknown): DatabaseId | null => parse(raw);
/** Validates and brands a raw value as a RowId, or returns null. */
export const rowId = (raw: unknown): RowId | null => parse(raw);
/** Validates and brands a raw value as a ColumnId, or returns null. */
export const columnId = (raw: unknown): ColumnId | null => parse(raw);

/** An exact decimal, `m / 10 ** s`. `m` is a safe integer, or a BigInt past 2^53 - 1. */
export interface DecimalValue {
  readonly m: number | bigint;
  readonly s: number;
}
/** Formula evaluation error code string. */
export type ErrorCode =
  | '#BUDGET!'
  | '#CYCLE!'
  | '#DIV/0!'
  | '#N/A'
  | '#NAME?'
  | '#REF!'
  | '#VALUE!';
/** Formula result representing an evaluation error. */
export interface ErrorValue {
  readonly error: ErrorCode;
}
/** What a formula computes with. */
export type ScalarValue =
  | null
  | boolean
  | string
  | DecimalValue
  | ErrorValue
  | readonly ScalarValue[];
/** What a cell stores. An empty cell is absent, never `''` or `[]`. */
export type CellValue =
  | boolean
  | number
  | string
  | DecimalWire
  | readonly string[];

/** What the cells of each type sort and filter as. */
export const COLUMN_KINDS = {
  checkbox: 'truth',
  'created-time': 'time',
  date: 'time',
  'edited-time': 'time',
  files: 'list',
  formula: 'text',
  'multi-select': 'option',
  number: 'number',
  person: 'list',
  select: 'option',
  status: 'option',
  text: 'text',
  title: 'text',
  url: 'text',
} as const;
/** Supported column data type in a table schema. */
export type ColumnType = keyof typeof COLUMN_KINDS;
/** Selectable option definition for select, multi-select, and status columns. */
export interface ColumnOption {
  readonly id: string;
  readonly name: string;
  readonly color?: string;
}
/** Column definition in a table schema. */
export interface ColumnSpec {
  readonly id: ColumnId;
  readonly name: string;
  readonly type: ColumnType;
  readonly options?: readonly ColumnOption[];
  /** The expression of a `formula` column, and what its answers sort and filter as. */
  readonly formula?: string;
  readonly result?: 'checkbox' | 'date' | 'number' | 'text';
}
/** Identifier and ordered column definitions for a table. */
export interface TableSchema {
  readonly id: DatabaseId;
  readonly columns: readonly ColumnSpec[];
}

/** The column that a formula names, by its id or else by its name. */
export const columnNamed = (
  { columns }: Pick<TableSchema, 'columns'>,
  name: string
) =>
  columns.find(({ id }) => id === name) ??
  columns.find((column) => column.name === name);

/** Path segments addressing a field within a record row. */
export type FieldPath = readonly string[];
/** Comparison operator used in predicate expressions. */
export type CompareOp = 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq';
/** Primitive literal value allowed in predicate expressions. */
export type Literal = boolean | number | string;
/** The only predicate language. Filters, grants, portals and automations all lower to it. */
export type PredicateIR =
  | Readonly<{ kind: 'bool'; value: boolean }>
  | Readonly<{ kind: 'and'; items: readonly PredicateIR[] }>
  | Readonly<{ kind: 'or'; items: readonly PredicateIR[] }>
  | Readonly<{ kind: 'not'; item: PredicateIR }>
  | Readonly<{
      kind: 'cmp';
      op: CompareOp;
      path: FieldPath;
      value: Literal | DecimalWire | Readonly<{ path: FieldPath }>;
      /** Compares trimmed lower case text. */
      fold?: boolean;
    }>
  | Readonly<{
      kind: 'str';
      op: 'contains' | 'endsWith' | 'fts' | 'startsWith';
      path: FieldPath;
      value: string;
      fold?: boolean;
    }>
  | Readonly<{
      kind: 'date';
      op: 'after' | 'before' | 'onOrAfter' | 'onOrBefore';
      path: FieldPath;
      /** A day such as `2026-12-31`. Days of UTC timestamps compare too. */
      value: string;
    }>
  | Readonly<{
      kind: 'arr';
      op: 'hasAll' | 'hasAny' | 'in';
      path: FieldPath;
      values: readonly Literal[] | Readonly<{ path: FieldPath }>;
    }>
  | Readonly<{ kind: 'null'; op: 'isNotNull' | 'isNull'; path: FieldPath }>
  | Readonly<{ kind: 'unknown'; reason: string }>;

/**
 * `count` counts filled cells of any column, and is 0 when there are none. The others read number columns. They give
 * null for every other column, and when there is no number to read.
 */
export type AggregateOp = 'avg' | 'count' | 'max' | 'median' | 'min' | 'sum';
/** Query specification for filtering, sorting, grouping, and aggregating a view. */
export interface ViewSpec {
  readonly filter?: PredicateIR;
  readonly sorts?: ReadonlyArray<
    Readonly<{ column: ColumnId; direction: 'asc' | 'desc' }>
  >;
  readonly groupBy?: ColumnId;
  readonly aggregates?: ReadonlyArray<
    Readonly<{ column: ColumnId; op: AggregateOp }>
  >;
  readonly search?: string;
  /** The columns that a search reads. All of them when it is missing. */
  readonly searchIn?: readonly ColumnId[];
  /** Rows that stay in the view when the filter stops matching them. */
  readonly pinned?: ReadonlySet<RowId>;
  /** What a pinned row still has to pass. A policy goes here and into the filter. */
  readonly guard?: PredicateIR;
}

/** What the page of a row shows. A row without a page has null for both. */
export interface PageFields {
  /** The title of the page. It is no cell, also when a column has the id `title`. */
  readonly title: string | null;
  readonly icon: string | null;
}
/** Stored row in a record source, including its cells, position, and page metadata. */
export interface RecordRow extends PageFields {
  readonly id: RowId;
  /** A key that sorts by code point and says nothing else. The row id breaks ties. */
  readonly pos: string;
  /**
   * The request that put the row where it is, for a host that numbers its rows again with every move. Only an `insert`,
   * a `duplicate` or a `move` of this row changes it, and never the numbers that others get on the way. The host keeps
   * it with the row.
   */
  readonly orderToken?: string;
  readonly cells: Readonly<Record<string, CellValue>>;
  /** Whether this reader may open the page of the row. */
  readonly canOpen: boolean;
  /** UTC ISO timestamps, for sources that keep them. */
  readonly createdAt?: string;
  readonly updatedAt?: string;
  /** Rows in the archive are not among the `rows` of a source. */
  readonly isArchived?: boolean;
  /** The archiving that took the row away. */
  readonly batchId?: string;
  /** Goes up with every change of the row, for a host that counts them. */
  readonly version?: number;
}
type Cells = Readonly<Record<string, CellValue | null>>;
/** Refuses when somebody put the row in a place since. Null is a row that nobody placed since the host counts. */
type Placed = Readonly<{ expectOrderToken?: string | null }>;
/** Gives back the token of an earlier place, as an inverse does. Without it, the id of the request is the token. */
type Replaced = Readonly<{ orderToken?: string | null }>;
/**
 * All of a row, as whoever takes it away saw it. A cell that is not named is empty, and the title and the icon are null
 * when there are none, so a row that somebody else filled in, named or moved stays.
 */
export interface RowContent extends PageFields {
  readonly cells: Cells;
  /** An `expectOrderToken` beside it takes its place, because `pos` also changes when somebody moves another row. */
  readonly pos: string;
  /**
   * Also refuses a row that has the same content again after two changes. An inverse does not name it, because the later
   * edits of the same person and their undo count too.
   */
  readonly version?: number;
}
/**
 * One change of one row. `duplicate`, `page` and the titles of new rows need a source whose rows have pages. An
 * `expect` refuses the whole request when it does not hold.
 */
export type RecordOp =
  | (Readonly<{ kind: 'insert'; row: RowId; pos: string; cells?: Cells }> &
      Partial<PageFields> &
      Replaced)
  | Readonly<{ kind: 'set'; row: RowId; cells: Cells; expect?: Cells }>
  | (Readonly<{ kind: 'page'; row: RowId; expect?: Partial<PageFields> }> &
      Partial<PageFields>)
  /**
   * A host that keeps an order of its own puts the row behind `after`, or else by `pos`. Null is the start. `expect` is
   * the `pos` that the row still has, and `expectOrderToken` takes its place.
   */
  | (Readonly<{
      kind: 'move';
      row: RowId;
      pos: string;
      expect?: string;
      after?: RowId | null;
    }> &
      Placed &
      Replaced)
  | (Readonly<{
      kind: 'archive';
      row: RowId;
      batchId?: string;
      expect?: RowContent;
    }> &
      Placed)
  /** Refuses when another archiving than `batchId` took the row away since. */
  | Readonly<{ kind: 'restore'; row: RowId; batchId?: string }>
  | (Readonly<{ kind: 'remove'; row: RowId; expect?: RowContent }> & Placed)
  /** The source picks the id of the copy, and the receipt has it in `created`. */
  | Readonly<{ kind: 'duplicate'; row: RowId }>;

/** Everything about a table besides its rows. A change gives a new object, so a reader can compare it by identity. */
export interface RecordMeta {
  readonly schema: TableSchema;
  /** What a table is as a page. Null when it is none. `recordMetaOf` makes both from one. */
  readonly model: DatabaseModel | null;
}

/** Lifecycle state of a record source. */
export type SourceStatus =
  | 'error'
  | 'loading'
  | 'missing'
  | 'ready'
  | 'revoked';
/** Reason a record source reset its state and requires a full re-read. */
export type ResetReason =
  | 'acl-revoked'
  | 'checkpoint'
  | 'compacted'
  | 'schema-changed';
/** Map of changed row IDs to their updated rows or null when removed. */
export type ChangedRows = ReadonlyMap<RowId, RecordRow | null>;
/** What changed between two revisions. After a `reset` the reader has to read everything again. */
export type RecordDelta =
  | Readonly<{
      kind: 'rows';
      from: number;
      to: number;
      /** Empty when only `meta` changed. */
      changed: ChangedRows;
      /** The new metadata, when it changed too. */
      meta?: RecordMeta;
    }>
  | Readonly<{ kind: 'reset'; to: number; reason: ResetReason }>
  /** The rows stay as they were. Read `status`. */
  | Readonly<{ kind: 'status'; to: number }>;

/** Idempotent write payload sent to a record adapter or server. */
export interface WriteRequest {
  /** The same for every try and unlike any other, so that a server applies the request once. */
  readonly requestId: string;
  readonly ops: readonly RecordOp[];
  readonly databaseId: DatabaseId;
  /** Who wrote it, as the server knows them. */
  readonly actor: string;
  /**
   * The generation of the server that the writer saw. A server refuses every other one with `stale-generation`, before
   * it looks for an earlier answer, because a restore can take the answers away.
   */
  readonly generation: number;
  /** What the writer saw. A server may refuse with `CONFLICT` when a row changed after it. */
  readonly baseRevision?: number;
}
/** Optional request metadata and cancellation controls for a record write. */
export interface WriteOptions {
  readonly requestId?: string;
  readonly baseRevision?: number;
  /** Refuses with `CONFLICT` when the server has another generation by now. */
  readonly generation?: number;
  /** Takes the request back for as long as it did not leave. After that it only ends with its answer. */
  readonly signal?: AbortSignal;
}
/** The write did not happen, and trying again gives the same answer. */
export type WriteFailure = Readonly<{
  ok: false;
  code:
    | 'CANCELLED'
    | 'CAPACITY_EXCEEDED'
    | 'CONFLICT'
    | 'DENIED'
    | 'INVALID'
    | 'NOT_FOUND'
    | 'NOT_LOADED';
  message: string;
  /** Says that the request is about a state that the server does not continue. */
  reason?: 'stale-generation';
}>;
/** Nobody knows whether the write happened. The same request again tells. This is no refusal. */
export type WriteUnknown = Readonly<{
  ok: false;
  code: 'UNKNOWN';
  message: string;
}>;
/** Receipt returned when a record write commits successfully. */
export interface WriteReceipt {
  readonly ok: true;
  readonly requestId: string;
  /** The generation that `revision` and `inverse` belong to. A document has only one, which is 0. */
  readonly generation: number;
  /** The revision that has this write. On a server it is the number that the server gave to the commit. */
  readonly revision: number;
  /** Takes the write back, made from what was there right before it. Every part that destroys something has an `expect`. */
  readonly inverse: readonly RecordOp[];
  /** The rows that `duplicate` made. */
  readonly created: readonly RowId[];
  /** Names what `archive` took away. Null when nothing was. */
  readonly batchId: string | null;
  /** The write is there, and nobody can say any more what it replaced. `inverse` and `created` are empty then. */
  readonly committedOnly?: true;
}
/** Outcome of a record write: committed, failed, or unknown. */
export type WriteResult = WriteFailure | WriteReceipt | WriteUnknown;
/** The last word about a request. `UNKNOWN` is none, because a later try can still tell. */
export type WriteSettlement = WriteFailure | WriteReceipt;
/** Outcome of flushing pending writes on a record source. */
export type FlushResult =
  /** The newest state that has all of it. On a server it has the numbers of the server. */
  | Readonly<{ ok: true; generation: number; revision: number }>
  | WriteFailure
  | WriteUnknown;

/** Request parameters for AI autofilling values in a column. */
export interface AutofillRequest {
  readonly column: ColumnId;
  readonly rows: readonly RowId[];
  readonly action:
    | 'custom'
    | 'key-info'
    | 'keywords'
    | 'summarize'
    | 'translate';
  readonly prompt?: string;
  readonly model?: string;
  readonly targetLanguage?: string;
  readonly signal?: AbortSignal;
}
/** Proposed record operations and new options returned by column autofill. */
export interface AutofillResult {
  /** They expect what the proposal was made from, and go through `write`. */
  readonly ops: readonly RecordOp[];
  /** Options that the column needs before the operations fit. The host adds them to its schema. */
  readonly options?: readonly ColumnOption[];
}
/** Proposes values for one column. */
export type Autofill = (request: AutofillRequest) => Promise<AutofillResult>;

/** Reactive data source providing rows, metadata, writes, and subscriptions for a table. */
export interface RecordSource {
  /** Stays the same for as long as the table exists. */
  readonly id: DatabaseId;
  /** Who undoes a write: the history of the document, or an action on the coordinator. */
  readonly undo: 'action' | 'document';
  /** Whether its rows are pages, with a title and an icon. In a table without them, the title is the cell `title`. */
  readonly hasPages: boolean;
  /** Goes up with everything that a subscriber hears, also through a reset. With `id` it names one state of one table. */
  readonly revision: number;
  readonly status: SourceStatus;
  /** Null until it is loaded, and for a table that has no metadata. */
  readonly meta: RecordMeta | null;
  /** Null until the rows are loaded, and once the reader lost access. An empty map means that there are none. */
  rows(): ReadonlyMap<RowId, RecordRow> | null;
  subscribe(listener: (delta: RecordDelta) => void): () => void;
  /** A text is short for `{ requestId }`. */
  write(
    ops: readonly RecordOp[],
    options?: WriteOptions | string
  ): Promise<WriteResult> | WriteResult;
  /**
   * Tells once about each request how it ended, whoever asked for the answer. A write that is part of a larger
   * transaction ends with that one, so nobody hears here that it went in.
   */
  settled(
    listener: (requestId: string, result: WriteSettlement) => void
  ): () => void;
  /**
   * Waits until everything about these rows is saved that was open at the call, or about all rows. It asks again about
   * requests without an answer, and gives the first one that failed.
   */
  flush(rowIds?: readonly RowId[]): Promise<FlushResult>;
  /** Only there when the host can do it. */
  readonly autofill?: Autofill | undefined;
  dispose(): void;
}

/** Row group within a view snapshot with its count, aggregates, and row IDs. */
export interface ViewGroup {
  readonly key: string | null;
  readonly count: number;
  readonly aggregates: readonly ScalarValue[];
  ids(from?: number, to?: number): readonly RowId[];
}
/** One revision of a view. It never changes, so React can keep it. */
export interface ViewSnapshot {
  readonly revision: number;
  readonly count: number;
  readonly aggregates: readonly ScalarValue[];
  readonly groups: readonly ViewGroup[];
  ids(from?: number, to?: number): readonly RowId[];
}
/** Subscribable live view that keeps a ViewSnapshot updated as source rows change. */
export interface LiveView {
  get(): ViewSnapshot | null;
  subscribe(listener: () => void): () => void;
  configure(spec: ViewSpec): void;
  dispose(): void;
}

/** What transclusion and search need to know about open documents. A host implements it with its own sessions. */
export interface DocSource<Editor = unknown> {
  editor(id: string): Editor | null;
  subscribe(listener: (id: string) => void): () => void;
}

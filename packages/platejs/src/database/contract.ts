/** Public contract of the record core: where rows come from, and how they change. */
import type {
  CellValue,
  ColumnId,
  ColumnOption,
  DatabaseId,
  PageFields,
  RecordRow,
  RowId,
  ScalarValue,
  TableSchema,
  ViewSpec,
  WriteFailure,
} from './data';
import type { DatabaseModel } from './schema';

export {
  COLUMN_KINDS,
  columnId,
  columnNamed,
  databaseId,
  isStorableText,
  rowId,
} from './data';
export type {
  AggregateOp,
  CellValue,
  ColumnId,
  ColumnOption,
  ColumnSpec,
  ColumnType,
  CompareOp,
  DatabaseId,
  DecimalValue,
  DecimalWire,
  ErrorCode,
  ErrorValue,
  FieldPath,
  Literal,
  PageFields,
  PredicateIR,
  RecordRow,
  RowId,
  ScalarValue,
  TableSchema,
  ViewSpec,
  WriteFailure,
} from './data';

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

export type { DocSource } from '../internal/doc-source';

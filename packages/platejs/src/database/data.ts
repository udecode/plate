/** What a table holds and how a query asks for it. The formula engine, the predicates and the policies only know this. */
import { isReserved } from '../internal/engine-kit';
import type { DecimalWire } from '../internal/exact-number';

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
  !/[\0\p{Cs}]/u.test(text);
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

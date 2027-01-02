import {
  type CellValue,
  type ChangedRows,
  columnId,
  isStorableText,
  type PageFields,
  type RecordDelta,
  type RecordMeta,
  type RecordOp,
  type RecordRow,
  type ResetReason,
  type RowContent,
  type RowId,
  rowId,
  type SourceStatus,
  type WriteFailure,
  type WriteUnknown,
} from './contract';
import { exactNumber, isWire } from './exact';

export type Rows = Map<RowId, RecordRow>;
const MAX_TEXT = 10_000;
const MAX_LIST = 100;
export const fail = (
  code: WriteFailure['code'],
  message: string
): WriteFailure => ({ ok: false, code, message });
export const unknown = (message: string): WriteUnknown => ({
  ok: false,
  code: 'UNKNOWN',
  message,
});
export const same = (a: unknown, b: unknown): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b);
const isText = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= MAX_TEXT &&
  isStorableText(value);
/** The value that a cell keeps. Null when it is empty, undefined when no cell can hold it. */
export function cellOf(value: unknown): CellValue | null | undefined {
  if (value === null || value === '') return null;
  if (typeof value === 'boolean' || isText(value)) return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value + 0 : undefined;
  }
  if (isWire(value)) return exactNumber(value.value) ?? undefined;
  if (!Array.isArray(value)) return undefined;
  if (!value.length) return null;
  return value.length <= MAX_LIST && value.every(isText) ? value : undefined;
}
/** Printable ASCII, so that JavaScript, SQLite and every peer sort positions in one way. */
export const isPosition = (pos: unknown): pos is string =>
  typeof pos === 'string' && /^[!-~]{1,64}$/.test(pos);
/**
 * One position out of several numbers, for a host that orders by columns of its own. Null comes first, and each number
 * takes 18 characters, so that text sorts as the numbers do.
 */
export const rankKey = (
  ...parts: ReadonlyArray<Readonly<{ value: number | null; isDown?: boolean }>>
): string =>
  parts
    .map(({ value, isDown }) => {
      if (value === null) return '0'.repeat(18);
      const whole = BigInt(Math.trunc(value)) * (isDown ? -1n : 1n);
      return `1${String(whole + 2n ** 53n).padStart(17, '0')}`;
    })
    .join('');

/** One more than a position of up to six characters, so that rows at the end keep short ones. */
function following(pos: string): string {
  const digits = Array.from(pos.slice(0, 6).padEnd(6, '!'), (digit) =>
    digit.charCodeAt(0)
  );
  let at = digits.length - 1;
  for (; at >= 0 && digits[at] === 126; at -= 1) digits[at] = 33;
  if (at < 0) return `${pos}P`;
  digits[at] += 1;
  return String.fromCharCode(...digits);
}
/**
 * A position between two rows. Null is an end of the table. Nothing fits between two rows that share a position, so the
 * row then gets the one of `before`, and its id decides.
 */
export function positionBetween(
  before: string | null,
  after: string | null
): string {
  if (after === null) return before === null ? 'P' : following(before);
  let isBounded = true;
  let pos = '';
  while (pos.length < 63) {
    const low = before?.charCodeAt(pos.length) || 33;
    const high = isBounded ? after.charCodeAt(pos.length) : 127;
    // This is also false once `after` has ended.
    if (!(high >= low)) break;
    if (high - low > 1) return pos + String.fromCharCode((low + high) >> 1);
    pos += String.fromCharCode(low);
    if (high > low) isBounded = false;
  }
  return before ?? after;
}
/** A position behind all of the rows. */
export function positionAtEnd(rows: Iterable<RecordRow>): string {
  let last: string | null = null;
  for (const { pos } of rows) if (last === null || pos > last) last = pos;
  return positionBetween(last, null);
}
/** What somebody types into one row. */
export interface RowValues {
  readonly title?: string | null;
  readonly cells?: Readonly<Record<string, CellValue | null>>;
}
/** In a table whose rows are no pages, the title is a cell. */
const splitValues = ({ title, cells }: RowValues, hasPages: boolean) => {
  const isCell = !hasPages && title !== undefined;
  return {
    cells: isCell ? { ...cells, title } : cells,
    ...(!isCell && title !== undefined && { title }),
  };
};
/** Returns the row title from its page title or title cell. */
export const titleOf = ({ cells, title }: RecordRow): string | null =>
  title ?? (typeof cells.title === 'string' ? cells.title : null);
/** The operations that put values into a row. `hasPages` is the one of the source. */
export function writeOps(
  row: RowId,
  values: RowValues,
  hasPages: boolean
): RecordOp[] {
  const { cells, ...page } = splitValues(values, hasPages);
  return [
    ...(page.title === undefined
      ? []
      : [{ kind: 'page', row, ...page } as const]),
    ...(cells && Object.keys(cells).length
      ? [{ kind: 'set', row, cells } as const]
      : []),
  ];
}
/** Builds an insert operation for a row at the given position. */
export function insertOp(
  row: RowId,
  pos: string,
  values: RowValues,
  hasPages: boolean
): RecordOp {
  const { cells, ...page } = splitValues(values, hasPages);
  return { kind: 'insert', row, pos, ...(cells && { cells }), ...page };
}

const PAGE = ['title', 'icon'] as const;
/** What somebody writes. Text without a letter empties the field, as in every host. */
const pageOf = (from: Partial<PageFields>): Partial<PageFields> =>
  Object.fromEntries(
    PAGE.flatMap((key) =>
      from[key] === undefined ? [] : [[key, from[key] || null]]
    )
  );
const hasCells = (
  row: RecordRow,
  cells: Readonly<Record<string, unknown>>,
  names = Object.keys(cells)
): boolean =>
  names.every((name) =>
    same(cellOf(row.cells[name] ?? null), cellOf(cells[name] ?? null))
  );
/** A host can have a row whose title is `''` from before. That is not one without a title. */
const hasPage = (
  row: RecordRow,
  page: Partial<PageFields>,
  names: ReadonlyArray<keyof PageFields> = PAGE.filter(
    (key) => page[key] !== undefined
  )
): boolean => names.every((key) => (row[key] ?? null) === page[key]);
/** Whether the row still has all that somebody saw. An expectation that leaves something out does not hold. */
const isUntouched = (
  row: RecordRow,
  { cells, pos: _, version, ...page }: RowContent
): boolean =>
  hasCells(row, cells, Object.keys({ ...cells, ...row.cells })) &&
  hasPage(row, page, PAGE) &&
  (version === undefined || row.version === version);
const contentOf = ({ cells, title, icon, pos }: RecordRow): RowContent => ({
  cells,
  title: title ?? null,
  icon: icon ?? null,
  pos,
});

/** Successful result of applying record operations in memory. */
export interface Applied {
  readonly ok: true;
  /** The rows that the operations touch, as they are afterwards. */
  readonly after: ChangedRows;
  readonly inverse: readonly RecordOp[];
  readonly created: readonly RowId[];
  readonly batchId: string | null;
}
/** Host rules that control how record operations are validated and applied. */
export interface ApplyRules {
  /** Names the archiving, when the operation has no name for it. */
  readonly batchId: string;
  /** Whether rows are pages, with a title and an icon of their own. */
  readonly hasPages: boolean;
  /** Marks the rows that the operations place. Without it, a row is in its place for as long as it has its `pos`. */
  readonly orderToken?: string;
  /** Whether the server knows more than what is in here: archived rows, and who placed a row last. */
  readonly isPartial?: boolean;
  /** The id of a copy. Without it, only the server can copy a row, and nothing shows until it answers. */
  readonly copyId?: (row: RowId) => RowId;
}
/** What the operations do. Every source uses this, so an operation means the same in each. It writes nothing. */
export function applyOps(
  read: (id: RowId) => RecordRow | null,
  ops: readonly RecordOp[],
  { batchId, hasPages, orderToken, isPartial, copyId }: ApplyRules
): Applied | WriteFailure {
  /** The row in a new place, or back in an earlier one. */
  const placed = (
    { orderToken: _, ...row }: RecordRow,
    token: string | null = orderToken ?? null
  ): RecordRow => (token === null ? row : { ...row, orderToken: token });
  const tokenOf = (row: RecordRow) => row.orderToken ?? null;
  /** What an inverse expects of a row that these operations placed. */
  const expectPlace = (row: RecordRow) =>
    orderToken !== undefined && { expectOrderToken: tokenOf(row) };
  const givePlace = (row: RecordRow) =>
    orderToken !== undefined && { orderToken: tokenOf(row) };
  const isInPlace = (row: RecordRow, pos?: string, token?: string | null) =>
    token === undefined
      ? pos === undefined || row.pos === pos
      : isPartial || tokenOf(row) === token;
  const after = new Map<RowId, RecordRow | null>();
  /** Archived rows that only the server has. It checks whatever follows for them, together with the rest. */
  const hidden = new Set<RowId>();
  const inverse: RecordOp[] = [];
  const created: RowId[] = [];
  let batch: string | null = null;
  const at = (id: RowId) =>
    after.has(id) ? (after.get(id) ?? null) : read(id);
  const insert = (row: RecordRow) => {
    after.set(row.id, row);
    inverse.unshift({
      kind: 'remove',
      row: row.id,
      expect: contentOf(row),
      ...expectPlace(row),
    });
  };
  for (const op of ops) {
    const id = rowId(op.row);
    if (!id) return fail('INVALID', 'This is no row id');
    const row = at(id);
    if (isPartial && op.kind === 'restore' && !row && !after.has(id)) {
      hidden.add(id);
    }
    if (hidden.has(id)) continue;
    if (op.kind === 'insert' ? row : !row) {
      return row
        ? fail('CONFLICT', 'There is a row with this id')
        : fail('NOT_FOUND', 'There is no such record');
    }
    const old: RecordRow = row ?? {
      id,
      pos: '',
      title: null,
      icon: null,
      canOpen: hasPages,
      cells: {},
    };
    if ('pos' in op && !isPosition(op.pos)) {
      return fail('INVALID', 'This is no position');
    }
    const page = op.kind === 'insert' || op.kind === 'page' ? pageOf(op) : {};
    const isBad = Object.values(page).some((text) => text && !isText(text));
    if (
      isBad ||
      (!hasPages && (op.kind === 'page' || Object.keys(page).length))
    ) {
      return fail('INVALID', 'The rows of this table have no such page');
    }
    if (op.kind === 'remove' || op.kind === 'archive') {
      if (op.expect && !isUntouched(old, op.expect)) {
        return fail('CONFLICT', 'Somebody changed this row');
      }
      if (!isInPlace(old, op.expect?.pos, op.expectOrderToken)) {
        return fail('CONFLICT', 'Somebody moved this row');
      }
    }
    if (op.kind === 'remove') {
      after.set(id, null);
      if (old.isArchived) {
        const { batchId: by } = old;
        inverse.unshift({
          kind: 'archive',
          row: id,
          ...(by && { batchId: by }),
        });
      }
      const { cells, icon, pos, title } = old;
      inverse.unshift({
        kind: 'insert',
        row: id,
        pos,
        cells,
        ...((title ?? null) !== null && { title }),
        ...((icon ?? null) !== null && { icon }),
        ...givePlace(old),
      });
    } else if (op.kind === 'archive') {
      if (old.isArchived) continue;
      batch = op.batchId ?? batchId;
      after.set(id, { ...old, isArchived: true, batchId: batch });
      inverse.unshift({ kind: 'restore', row: id, batchId: batch });
    } else if (op.kind === 'restore') {
      if (!old.isArchived) continue;
      const { isArchived: _, batchId: by, ...back } = old;
      if (op.batchId !== undefined && op.batchId !== by) {
        return fail('CONFLICT', 'Somebody archived this row again');
      }
      after.set(id, back);
      const again = {
        kind: 'archive',
        row: id,
        expect: contentOf(back),
        ...expectPlace(back),
      } as const;
      inverse.unshift({ ...again, ...(by && { batchId: by }) });
    } else if (op.kind === 'move') {
      if (!isInPlace(old, op.expect, op.expectOrderToken)) {
        return fail('CONFLICT', 'Somebody moved this row');
      }
      const next = placed({ ...old, pos: op.pos }, op.orderToken);
      after.set(id, next);
      inverse.unshift({
        kind: 'move',
        row: id,
        pos: old.pos,
        expect: op.pos,
        ...givePlace(old),
        ...expectPlace(next),
      });
    } else if (old.isArchived) {
      return fail('NOT_FOUND', 'There is no such record');
    } else if (op.kind === 'duplicate') {
      const copy = copyId && rowId(copyId(id));
      if (!copy) {
        if (copyId) return fail('INVALID', 'The copy has no id');
        continue;
      }
      if (at(copy)) return fail('CONFLICT', 'There is a row with this id');
      created.push(copy);
      insert(placed({ ...old, id: copy }));
    } else if (op.kind === 'page') {
      if (op.expect && !hasPage(old, op.expect)) {
        return fail('CONFLICT', 'Somebody changed this page');
      }
      after.set(id, { ...old, ...page });
      const was = Object.keys(page).map((key) => [
        key,
        old[key as keyof PageFields] ?? null,
      ]);
      const back = { kind: 'page', row: id, expect: page } as const;
      inverse.unshift({ ...back, ...Object.fromEntries(was) });
    } else {
      if (op.kind === 'set' && op.expect && !hasCells(old, op.expect)) {
        return fail('CONFLICT', 'Somebody changed this cell');
      }
      const cells: Record<string, CellValue> = { ...old.cells };
      const [undo, now]: Array<Record<string, CellValue | null>> = [{}, {}];
      for (const [column, raw] of Object.entries(op.cells ?? {})) {
        const value = cellOf(raw);
        if (!columnId(column) || value === undefined) {
          return fail('INVALID', 'A cell cannot hold this value');
        }
        undo[column] = old.cells[column] ?? null;
        now[column] = value;
        if (value === null) delete cells[column];
        else cells[column] = value;
      }
      if (op.kind === 'insert') {
        insert(placed({ ...old, ...page, pos: op.pos, cells }, op.orderToken));
      } else {
        after.set(id, { ...old, cells });
        inverse.unshift({ kind: 'set', row: id, cells: undo, expect: now });
      }
    }
  }
  return { ok: true, after, inverse, created, batchId: batch };
}
export const shown = (row: RecordRow | null | undefined): RecordRow | null =>
  row && !row.isArchived ? row : null;

/** The visible rows of a source, its status and its metadata, and who listens to them. */
export function createFeed() {
  const listeners = new Set<(delta: RecordDelta) => void>();
  const tell = (delta: RecordDelta) => {
    for (const listener of [...listeners]) listener(delta);
  };
  return {
    rows: null as Rows | null,
    meta: null as RecordMeta | null,
    status: 'loading' as SourceStatus,
    revision: 0,
    listeners,
    subscribe(listener: (delta: RecordDelta) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reset(rows: Rows | null, reason: ResetReason, status: SourceStatus) {
      Object.assign(this, { rows, status });
      tell({ kind: 'reset', to: (this.revision += 1), reason });
    },
    turn(status: SourceStatus) {
      if (status === this.status) return;
      this.status = status;
      tell({ kind: 'status', to: (this.revision += 1) });
    },
    /** A schema that says the same stays the same object, so that views only start again for another one. */
    describe(next: RecordMeta) {
      const { schema } = this.meta ?? next;
      this.meta = same(schema, next.schema) ? { ...next, schema } : next;
      return this.meta;
    },
    /** Puts in the rows that differ from what is there, and new metadata. */
    change(next: ChangedRows, news?: RecordMeta) {
      const { rows, revision } = this;
      if (!rows) return;
      const changed = new Map<RowId, RecordRow | null>();
      for (const [id, raw] of next) {
        const row = shown(raw);
        if (same(row, rows.get(id) ?? null)) continue;
        changed.set(id, row);
        if (row) rows.set(id, row);
        else rows.delete(id);
      }
      const meta = news && this.describe(news);
      if (!changed.size && !meta) return;
      this.revision += 1;
      const delta = {
        kind: 'rows',
        from: revision,
        to: this.revision,
      } as const;
      tell({ ...delta, changed, ...(meta && { meta }) });
    },
  };
}

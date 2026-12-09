import {
  type Cell,
  type Cells,
  type CellView,
  type DatabaseLimits,
  DatabaseModelError,
  type DatabaseProperties,
  type DatabaseRow,
  type DatabaseRowValues,
  DEFAULT_DATABASE_LIMITS,
  isStorableText,
  MAX_NAME_LENGTH,
  MAX_TEXT_LENGTH,
  type ValueProperty,
  type ValueType,
} from './databaseTypes';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Check whether a string is a valid calendar `YYYY-MM-DD` ISO date. */
export const isDate = (value: string) => {
  if (!DATE.test(value)) return false;

  const time = Date.parse(`${value}T00:00:00Z`);

  return (
    !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value
  );
};

const optionIds = (cell: Cell | undefined): readonly string[] =>
  Array.isArray(cell) ? cell : [];

const toIsoTimestampString = (date: Date): string =>
  Number.isNaN(date.getTime()) ? '' : date.toISOString();

const stringArray = (cell: Cell | undefined): readonly string[] =>
  Array.isArray(cell) ? cell.filter((item) => item.trim().length > 0) : [];

/** Resolve a row's cell for a property into a display-ready `CellView`. */
export function readCell(
  property: ValueProperty,
  cell: Cell | undefined,
  row?: Pick<DatabaseRow, 'createdAt' | 'updatedAt'>
): CellView {
  switch (property.type) {
    case 'checkbox': {
      return { type: 'checkbox', value: cell === true };
    }
    case 'created-time': {
      return {
        type: 'created-time',
        value: row ? toIsoTimestampString(row.createdAt) || null : null,
      };
    }
    case 'date': {
      return {
        type: 'date',
        value: typeof cell === 'string' && isDate(cell) ? cell : null,
      };
    }
    case 'edited-time': {
      return {
        type: 'edited-time',
        value: row ? toIsoTimestampString(row.updatedAt) || null : null,
      };
    }
    case 'files':
    case 'person': {
      return {
        type: property.type,
        value: stringArray(cell),
      };
    }
    case 'multi-select': {
      const ids = optionIds(cell);

      return {
        type: 'multi-select',
        value: property.options.filter((option) => ids.includes(option.id)),
      };
    }
    case 'number': {
      return {
        type: 'number',
        value: typeof cell === 'number' && Number.isFinite(cell) ? cell : null,
      };
    }
    case 'select':
    case 'status': {
      const value = optionIds(cell)
        .map((id) => property.options.find((option) => option.id === id))
        .find((option) => option !== undefined);

      return { type: property.type, value: value ?? null };
    }
    case 'text':
    case 'url': {
      return {
        type: property.type,
        value: typeof cell === 'string' ? cell : null,
      };
    }
    default: {
      return { type: 'text', value: null };
    }
  }
}

/** Validate and canonicalize a cell write against its property schema, returning `null` for empty values. */
export function parseCell(
  property: ValueProperty,
  input: unknown,
  maxTextLength = MAX_TEXT_LENGTH
): Cell | null {
  if (input === null || input === '') return null;

  function failCell(): never {
    throw new DatabaseModelError(`Not a ${property.type} value.`);
  }

  switch (property.type) {
    case 'checkbox': {
      if (typeof input !== 'boolean') failCell();

      return input || null;
    }
    case 'created-time':
    case 'edited-time': {
      throw new DatabaseModelError(`${property.type} is read-only.`);
    }
    case 'date': {
      if (typeof input !== 'string' || !isDate(input)) failCell();

      return input;
    }
    case 'files': {
      if (
        !Array.isArray(input) ||
        input.length > 20 ||
        !input.every(
          (entry): entry is string =>
            typeof entry === 'string' &&
            entry.trim().length > 0 &&
            entry.length <= maxTextLength &&
            isStorableText(entry)
        )
      ) {
        failCell();
      }
      const deduped = [...new Set(input.map((entry) => entry.trim()))];

      return deduped.length === 0 ? null : deduped;
    }
    case 'multi-select':
    case 'select':
    case 'status': {
      const known = new Set(property.options.map((option) => option.id));

      if (
        !Array.isArray(input) ||
        !input.every(
          (id): id is string => typeof id === 'string' && known.has(id)
        ) ||
        ((property.type === 'select' || property.type === 'status') &&
          input.length > 1) ||
        new Set(input).size !== input.length
      ) {
        failCell();
      }

      return input.length === 0 ? null : input;
    }
    case 'number': {
      if (typeof input !== 'number' || !Number.isFinite(input)) failCell();

      return input === 0 ? 0 : input;
    }
    case 'person': {
      if (
        !Array.isArray(input) ||
        input.length > 50 ||
        !input.every(
          (entry): entry is string =>
            typeof entry === 'string' &&
            entry.trim().length > 0 &&
            entry.length <= MAX_NAME_LENGTH &&
            isStorableText(entry)
        )
      ) {
        failCell();
      }
      const deduped = [...new Set(input.map((entry) => entry.trim()))];

      return deduped.length === 0 ? null : deduped;
    }
    case 'text':
    case 'url': {
      if (
        typeof input !== 'string' ||
        input.length > maxTextLength ||
        !isStorableText(input)
      ) {
        failCell();
      }

      return input;
    }
    default: {
      throw new DatabaseModelError('Unknown property type.');
    }
  }
}

const storedFits = (type: ValueType, cell: unknown): cell is Cell => {
  switch (type) {
    case 'checkbox': {
      return cell === true;
    }
    case 'created-time':
    case 'edited-time': {
      return false;
    }
    case 'number': {
      return typeof cell === 'number' && Number.isFinite(cell);
    }
    case 'files':
    case 'multi-select':
    case 'person':
    case 'select':
    case 'status': {
      return Array.isArray(cell) && cell.every((id) => typeof id === 'string');
    }
    case 'date':
    case 'text':
    case 'url': {
      return typeof cell === 'string';
    }
    default: {
      return false;
    }
  }
};

/** Read a stored row's cell map against the current schema while preserving deleted select option IDs. */
export function parseStoredCells(
  [, ...columns]: DatabaseProperties,
  value: unknown
): Cells {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};

  const stored = new Map(Object.entries(value));

  return Object.fromEntries(
    columns.flatMap((property) => {
      const cell = stored.get(property.id);

      return storedFits(property.type, cell) ? [[property.id, cell]] : [];
    })
  );
}

/** Apply sparse `DatabaseRowValues` updates immutably onto an existing row list. */
export function applyRowValues(
  properties: DatabaseProperties,
  rows: readonly DatabaseRow[],
  changes: readonly DatabaseRowValues[],
  now = new Date()
): DatabaseRow[] {
  const byId = new Map(changes.map((change) => [change.rowId, change]));

  return rows.map((row) => {
    const change = byId.get(row.id);

    if (!change) return row;

    const cells: Record<string, unknown> = { ...row.cells };

    for (const [key, value] of Object.entries(change.cells ?? {})) {
      if (
        value === null ||
        value === '' ||
        (Array.isArray(value) && value.length === 0)
      ) {
        delete cells[key];
      } else {
        cells[key] = value;
      }
    }

    return {
      ...row,
      cells: parseStoredCells(properties, cells),
      ...(change.title !== undefined ? { title: change.title || null } : {}),
      updatedAt: now,
    };
  });
}

/** Append newly created `DatabaseRowValues` entries immutably onto a row list. */
export function appendRows(
  properties: DatabaseProperties,
  rows: readonly DatabaseRow[],
  added: readonly DatabaseRowValues[],
  now = new Date()
): DatabaseRow[] {
  const known = new Set(rows.map((row) => row.id));
  const seenAdded = new Set<string>();
  const dedupedAdded: DatabaseRowValues[] = [];

  for (const row of added) {
    if (known.has(row.rowId) || seenAdded.has(row.rowId)) continue;
    seenAdded.add(row.rowId);
    dedupedAdded.push(row);
  }

  const blank = dedupedAdded.map((row): DatabaseRow => ({
    canOpen: true,
    cells: {},
    createdAt: now,
    icon: null,
    id: row.rowId,
    title: null,
    updatedAt: now,
  }));

  return [...rows, ...applyRowValues(properties, blank, dedupedAdded, now)];
}

/** Check whether a batch of row updates and additions exceeds cell count or serialized byte limits. */
export function writeTooBig(
  databaseId: string,
  rows: readonly DatabaseRow[],
  writes: readonly DatabaseRowValues[],
  added: readonly DatabaseRowValues[] = [],
  limits: Pick<
    DatabaseLimits,
    'maxNewRows' | 'maxWriteBytes' | 'maxWriteCells'
  > = DEFAULT_DATABASE_LIMITS
): boolean {
  const byId = new Map(rows.map((row) => [row.id, row]));
  let count = 0;
  const before = writes.map(({ cells, rowId, title }) => {
    const row = byId.get(rowId);

    count += Number(title !== undefined) + Object.keys(cells ?? {}).length;

    return {
      rowId,
      ...(title !== undefined ? { title: row?.title ?? null } : {}),
      ...(cells
        ? {
            cells: Object.fromEntries(
              Object.keys(cells).map((key) => [key, row?.cells[key] ?? null])
            ),
          }
        : {}),
    };
  });

  for (const { cells, title } of added) {
    count += Number(title !== undefined) + Object.keys(cells ?? {}).length;
  }

  const undo = JSON.stringify({
    databaseId,
    expect: writes,
    newRows: [],
    rows: before,
    ...(added.length ? { restore: added } : {}),
  });

  return (
    added.length > limits.maxNewRows ||
    count > limits.maxWriteCells ||
    new TextEncoder().encode(undo).length > limits.maxWriteBytes
  );
}

const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** Normalize a user-entered URL into a safe `http:`/`https:`/`mailto:` href, or `null` if unsafe. */
export function linkHref(value: string | null): string | null {
  if (!value) return null;

  try {
    return LINK_PROTOCOLS.has(new URL(value).protocol) ? value : null;
  } catch {
    return null;
  }
}

/** Select or status property eligible to group rows in a board view. */

import {
  definePlugin,
  type Json,
  type NodeJSON,
  type Reader,
  recordDelete,
  recordGet,
  recordPatch,
  recordSet,
  recordSetSchema,
  type Transaction,
  valueOf,
} from 'platejs';
import {
  type CellValue,
  createDatabaseKey,
  type DatabaseId,
  type DatabaseModel,
  type DatabasePerson,
  type DatabaseProperties,
  type DatabaseRowTemplate,
  type DatabaseView,
  databaseId as parseDatabaseId,
  emptyViewConfig,
  exactNumber,
  isDatabaseLayout,
  isWire,
  parseDatabaseProperties,
  parseStoredCells,
  parseViewConfig,
  positionAtEnd,
  rankKey,
  type RecordRow,
  type RowId,
  rowId as parseRowId,
  type ViewConfig,
} from 'platejs/database';

export const SHEET_DATABASE_RECORD_SET = 'sheet-database';
export const DEFAULT_SHEET_DATABASE_ID = 'pilot-pipeline' as DatabaseId;

export const sheetDatabaseRecordSet = SHEET_DATABASE_RECORD_SET;

/** Headless plugin owning the synced Sheets database record set; shared by the client editor and the room server. */
export const BaseSheetDatabasePlugin = definePlugin({
  key: 'sheetDatabase',
  build() {
    return [
      ...recordSetSchema(
        { names: [SHEET_DATABASE_RECORD_SET] },
        'sheetDatabase'
      ),
    ];
  },
});

/** Formula expressions keyed by the number property they compute. */
export type SheetFormulas = Readonly<Record<string, string>>;

type Cells = RecordRow['cells'];

/** A table with its rows, in their order. */
export interface SheetDatabase extends DatabaseModel {
  readonly id: DatabaseId;
  readonly rows: readonly RecordRow[];
}

/** Database snapshot plus the Sheets-only formula map and per-row notes. */
export type SheetDatabaseState = {
  formulas: SheetFormulas;
  notes: Readonly<Record<string, string>>;
  snapshot: SheetDatabase;
};

export type SheetRecordsTx = Transaction;
type SheetRecordsView = Reader;

/**
 * What the records of a Sheets room may cost. A cell that somebody edited is a record, so a table of 500 rows can have
 * thousands. The client and its room both check this, so both need the same numbers.
 */
export const SHEET_RECORD_LIMITS = { maxKeys: 8192, maxTxWork: 262_144 };

const rowRecordId = (databaseId: string, rowId: string) =>
  `${databaseId}:${rowId}`;

/** What an edit is about: a cell, or what a row has beside its cells. */
type EditPart = 'cells' | 'fields';

/** Has no colon, so it is never the id of a row. */
const editRecordId = (
  databaseId: string,
  rowId: string,
  part: EditPart,
  key: string
) => [databaseId, rowId, part, key].map(encodeURIComponent).join('/');

const cell = (text: string, header?: boolean) => ({
  children: [{ children: [{ text }], type: 'paragraph' }],
  ...(header ? { header: true } : {}),
  type: 'tableCell',
});

const ledgerRow = (...texts: string[]) => ({
  children: texts.map((text) => cell(text)),
  type: 'tableRow',
});

/** Seed document: exact-decimal pricing ledger followed by the synced pipeline database block. */
export function createInitialSheetDocument(): readonly NodeJSON[] {
  return [
    {
      children: [{ text: 'Q4 Pricing & Capacity Model' }],
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'Seat pricing and annual run-rate model. Edit any quantity or rate to recalculate.',
        },
      ],
      type: 'paragraph',
    },
    {
      children: [
        {
          children: ['Tier', 'Qty', 'Rate', 'Line Total', 'Annual'].map(
            (text) => cell(text, true)
          ),
          type: 'tableRow',
        },
        ledgerRow('Core', '42', '15.00', '=qty * rate', '=line_total * 12'),
        ledgerRow('Growth', '25', '39.00', '=qty * rate', '=line_total * 12'),
        ledgerRow('Scale', '12', '89.00', '=qty * rate', '=line_total * 12'),
      ],
      columnWidths: [104, 88, 92, 114, 114],
      type: 'table',
    },
    {
      children: [{ text: '' }],
      databaseId: DEFAULT_SHEET_DATABASE_ID,
      type: 'database',
    },
  ];
}

const SEED_TIME = Date.UTC(2026, 10, 2, 9, 0, 0);

/** The time of a stored record. A peer can send any number, and one that is no date becomes the first one. */
function isoOf(time: unknown): string {
  const date = new Date(typeof time === 'number' ? time : 0);

  return Number.isNaN(date.getTime())
    ? new Date(0).toISOString()
    : date.toISOString();
}

/** Rooms from before positions have the number of each row in `order`. */
const positionOf = ({ order, pos }: Record<string, unknown>): string =>
  typeof pos === 'string' && /^[!-~]{1,64}$/.test(pos)
    ? pos
    : rankKey({ value: Number.isSafeInteger(order) ? Number(order) : 0 });

const view = (
  id: string,
  layout: DatabaseView['layout'],
  position: number,
  config: Partial<ViewConfig> = {},
  groupBy: string | null = null
): DatabaseView => ({
  config: { ...emptyViewConfig(), ...config },
  groupBy,
  id,
  layout,
  name: null,
  position,
});

/** Seed pipeline database with all 7 layouts, typed properties, formulas, and four accounts. */
export function createInitialSheetDatabaseState(): SheetDatabaseState {
  const properties: DatabaseProperties = [
    { id: 'title', name: 'Account', type: 'title' },
    {
      id: 'status',
      name: 'Status',
      options: [
        { color: 'gray', id: 'not-started', name: 'Not started' },
        { color: 'blue', id: 'in-progress', name: 'In progress' },
        { color: 'red', id: 'blocked', name: 'Blocked' },
        { color: 'green', id: 'done', name: 'Done' },
      ],
      type: 'status',
    },
    {
      id: 'wave',
      name: 'Wave',
      options: [
        { color: 'purple', id: 'wave-1', name: 'Wave 1' },
        { color: 'orange', id: 'wave-2', name: 'Wave 2' },
        { color: 'yellow', id: 'wave-3', name: 'Wave 3' },
      ],
      type: 'select',
    },
    { id: 'owner', name: 'Owner', options: [], type: 'person' },
    { id: 'targetDate', name: 'Target Date', options: [], type: 'date' },
    { id: 'seats', name: 'Seats', options: [], type: 'number' },
    { id: 'rate', name: 'Rate ($)', options: [], type: 'number' },
    { id: 'mrr', name: 'Monthly ($)', options: [], type: 'number' },
    { id: 'brief', name: 'Brief', options: [], type: 'files' },
    {
      ai: {
        action: 'summarize',
        autoUpdate: false,
        prompt:
          'Summarize the account rollout scope, seats, monthly value, and launch risk in one concise sentence.',
      },
      id: 'aiSummary',
      name: 'AI Summary',
      options: [],
      type: 'text',
    },
  ];
  const people: DatabasePerson[] = [
    { id: 'priya', name: 'Priya Nair' },
    { id: 'maya', name: 'Maya Chen' },
    { id: 'samir', name: 'Samir Patel' },
    { id: 'elena', name: 'Elena Park' },
  ];
  const formulas = { mrr: 'seats * rate' };
  const seeds: ReadonlyArray<{
    cells: Cells;
    id: RowId;
    notes: string;
    title: string;
  }> = [
    {
      cells: {
        aiSummary:
          'Wave 2 pilot customer: 35 Growth seats at $39 ($1,365/mo), low risk on live sync.',
        brief: ['northwind-rollout-plan.pdf', 'sso-config-spec.md'],
        owner: ['priya'],
        rate: 39,
        seats: 35,
        status: ['done'],
        targetDate: '2026-12-02',
        wave: ['wave-2'],
      },
      id: 'northwind' as RowId,
      notes:
        'First Wave 2 pilot customer on live sync. Weekly check-in Tuesdays.',
      title: 'Northwind Traders',
    },
    {
      cells: {
        brief: ['acme-legal-worm-audit.pdf'],
        owner: ['maya'],
        rate: 89,
        seats: 18,
        status: ['blocked'],
        targetDate: '2026-12-05',
        wave: ['wave-2'],
      },
      id: 'acme-legal' as RowId,
      notes: 'Requires WORM audit export and Managed Policy before go-live.',
      title: 'Acme Legal',
    },
    {
      cells: {
        brief: ['studio-kite-design-brief.pdf'],
        owner: ['samir'],
        rate: 15,
        seats: 12,
        status: ['in-progress'],
        targetDate: '2026-12-12',
        wave: ['wave-2'],
      },
      id: 'studio-kite' as RowId,
      notes: 'Design team evaluating collaborative live blocks.',
      title: 'Studio Kite',
    },
    {
      cells: {
        brief: ['horizon-ops-capacity-model.xlsx', 'hydration-gate-spec.md'],
        owner: ['elena'],
        rate: 89,
        seats: 50,
        status: ['not-started'],
        targetDate: '2027-01-16',
        wave: ['wave-3'],
      },
      id: 'horizon-ops' as RowId,
      notes: 'Waiting on the <4s p95 hydration gate before rollout.',
      title: 'Horizon Ops',
    },
  ];

  return {
    formulas,
    notes: Object.fromEntries(seeds.map((seed) => [seed.id, seed.notes])),
    snapshot: {
      icon: null,
      id: DEFAULT_SHEET_DATABASE_ID,
      people,
      properties,
      role: 'editor',
      rows: seeds.map((seed, index) => ({
        canOpen: true,
        cells: evaluateSheetRowFormulas(seed, properties, formulas),
        createdAt: isoOf(SEED_TIME + index * 60_000),
        icon: null,
        id: seed.id,
        pos: rankKey({ value: index }),
        title: seed.title,
        updatedAt: isoOf(SEED_TIME + index * 60_000),
      })),
      templates: [],
      title: 'Pilot Pipeline',
      views: [
        view('table', 'table', 0, {
          calculations: {
            mrr: 'sum',
            rate: 'average',
            seats: 'sum',
            title: 'count_all',
          },
        }),
        view('board', 'board', 1, {}, 'status'),
        view('gallery', 'gallery', 2),
        view('list', 'list', 3),
        view('calendar', 'calendar', 4, { datePropertyId: 'targetDate' }),
        view('timeline', 'timeline', 5, { datePropertyId: 'targetDate' }),
        view('chart', 'chart', 6, {
          chartAggregate: 'sum',
          chartGroupBy: 'wave',
          chartType: 'bar',
          chartValueBy: 'mrr',
        }),
      ],
    },
  };
}

const MAX_FORMULA_LENGTH = 500;
const MAX_FORMULA_TOKENS = 128;
const MAX_FORMULA_DEPTH = 32;
const MAX_DECIMAL_FRACTION_DIGITS = 24;
const MAX_RATIONAL_DIGITS = 80;
export const MAX_SHEET_DATABASE_ROWS = 500;

type Rational = { d: bigint; n: bigint };

const BIGINT_ZERO = BigInt(0);
const BIGINT_ONE = BigInt(1);
const BIGINT_NEG_ONE = BigInt(-1);
const BIGINT_TWO = BigInt(2);
const BIGINT_TEN = BigInt(10);

class FormulaError extends Error {
  override name = 'FormulaError';
}

const assertRationalBounds = ({ d, n }: Rational): Rational => {
  const absN = n < BIGINT_ZERO ? -n : n;
  const absD = d < BIGINT_ZERO ? -d : d;
  if (
    absN.toString().length > MAX_RATIONAL_DIGITS ||
    absD.toString().length > MAX_RATIONAL_DIGITS
  ) {
    throw new FormulaError('Rational overflow');
  }
  return { d, n };
};

const gcd = (a: bigint, b: bigint): bigint => {
  let x = a < BIGINT_ZERO ? -a : a;
  let y = b < BIGINT_ZERO ? -b : b;
  while (y !== BIGINT_ZERO) [x, y] = [y, x % y];
  return x === BIGINT_ZERO ? BIGINT_ONE : x;
};

const reduce = ({ d, n }: Rational): Rational => {
  if (d === BIGINT_ZERO) throw new FormulaError('Division by zero');
  const sign = d < BIGINT_ZERO ? BIGINT_NEG_ONE : BIGINT_ONE;
  const divisor = gcd(n, d);
  return assertRationalBounds({
    d: (sign * d) / divisor,
    n: (sign * n) / divisor,
  });
};

const DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/;

const parseDecimal = (text: string): Rational => {
  const match = DECIMAL.exec(text);
  if (!match) throw new FormulaError(`Invalid number ${text}`);
  const fraction = match[3] ?? '';
  if (
    fraction.length > MAX_DECIMAL_FRACTION_DIGITS ||
    match[2].length + fraction.length > MAX_RATIONAL_DIGITS
  ) {
    throw new FormulaError('Number too large');
  }
  const n = BigInt(`${match[2]}${fraction}`);
  return reduce({
    d: BIGINT_TEN ** BigInt(fraction.length),
    n: match[1] ? -n : n,
  });
};

const fromNumber = (value: number): Rational => {
  if (!Number.isFinite(value)) throw new FormulaError('Non-finite number');
  const text = String(value);
  return parseDecimal(/e/i.test(text) ? value.toFixed(12) : text);
};

type FormulaResult = ReturnType<typeof exactNumber>;

const toRoundedNumber = ({ d, n }: Rational, places = 2): FormulaResult => {
  const scale = BIGINT_TEN ** BigInt(places);
  const scaled = n * scale;
  const negative = scaled < BIGINT_ZERO;
  const magnitude = negative ? -scaled : scaled;
  let quotient = magnitude / d;
  if ((magnitude % d) * BIGINT_TWO >= d) quotient += BIGINT_ONE;
  const digits = quotient.toString().padStart(places + 1, '0');
  const text = `${digits.slice(0, -places)}.${digits.slice(-places)}`;
  return exactNumber(negative ? `-${text}` : text);
};

const normalizeKey = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

const TOKEN = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_]\w*)|([-+*/()]))/y;

/** Evaluate an arithmetic formula over a row's number cells with exact decimals; `null` when unresolvable. */
export function evaluateSheetFormula(
  expression: string,
  row: Pick<RecordRow, 'cells'>,
  properties: DatabaseProperties
): FormulaResult {
  const lookup = new Map<string, string>();
  for (const prop of properties) {
    if (prop.type !== 'number') continue;
    lookup.set(normalizeKey(prop.id), prop.id);
    lookup.set(normalizeKey(prop.name), prop.id);
  }

  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  const source = expression.trim();
  if (source.length === 0 || source.length > MAX_FORMULA_LENGTH) return null;
  while (TOKEN.lastIndex < source.length) {
    const match = TOKEN.exec(source);
    if (!match) return null;
    tokens.push(match[1] ?? match[2] ?? match[3] ?? '');
    if (tokens.length > MAX_FORMULA_TOKENS) return null;
  }
  if (tokens.length === 0) return null;

  let index = 0;
  let depth = 0;
  const peek = () => tokens[index];
  const next = () => {
    const token = tokens[index];
    index += 1;
    return token;
  };

  const factor = (): Rational => {
    depth += 1;
    if (depth > MAX_FORMULA_DEPTH) {
      throw new FormulaError('Formula nesting limit exceeded');
    }
    try {
      const token = next();
      if (token === undefined) throw new FormulaError('Unexpected end');
      if (token === '-') {
        const inner = factor();
        return { d: inner.d, n: -inner.n };
      }
      if (token === '+') return factor();
      if (token === '(') {
        const inner = expr();
        if (next() !== ')') throw new FormulaError('Missing )');
        return inner;
      }
      if (/^\d/.test(token)) return parseDecimal(token);
      const propertyId = lookup.get(normalizeKey(token));
      const value = propertyId ? row.cells[propertyId] : undefined;
      if (isWire(value)) return parseDecimal(value.value);
      if (typeof value !== 'number') {
        throw new FormulaError(`Missing value for ${token}`);
      }
      return fromNumber(value);
    } finally {
      depth -= 1;
    }
  };

  const term = (): Rational => {
    let left = factor();
    while (peek() === '*' || peek() === '/') {
      const op = next();
      const right = factor();
      left = reduce(
        op === '*'
          ? { d: left.d * right.d, n: left.n * right.n }
          : { d: left.d * right.n, n: left.n * right.d }
      );
    }
    return left;
  };

  function expr(): Rational {
    let left = term();
    while (peek() === '+' || peek() === '-') {
      const op = next();
      const right = term();
      const n =
        op === '+'
          ? left.n * right.d + right.n * left.d
          : left.n * right.d - right.n * left.d;
      left = reduce({ d: left.d * right.d, n });
    }
    return left;
  }

  try {
    const result = expr();

    return index === tokens.length ? toRoundedNumber(result) : null;
  } catch (error) {
    if (error instanceof FormulaError || error instanceof RangeError) {
      return null;
    }
    throw error;
  }
}

/** Recompute every formula column of a row in declaration order; unresolvable formulas clear their cell. */
export function evaluateSheetRowFormulas(
  row: Pick<RecordRow, 'cells'>,
  properties: DatabaseProperties,
  formulas: SheetFormulas
): Cells {
  const cells: Record<string, CellValue> = { ...row.cells };
  for (const [propertyId, expression] of Object.entries(formulas)) {
    if (!properties.some((prop) => prop.id === propertyId)) continue;
    const value = evaluateSheetFormula(expression, { cells }, properties);
    if (value === null) delete cells[propertyId];
    else cells[propertyId] = value;
  }
  return cells;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseViews = (raw: unknown): DatabaseView[] =>
  (Array.isArray(raw) ? raw : []).flatMap((entry, index) =>
    isObject(entry) &&
    typeof entry.id === 'string' &&
    isDatabaseLayout(entry.layout)
      ? [
          {
            config: parseViewConfig(entry.config),
            groupBy: typeof entry.groupBy === 'string' ? entry.groupBy : null,
            id: entry.id,
            layout: entry.layout,
            name: typeof entry.name === 'string' ? entry.name : null,
            position:
              typeof entry.position === 'number' ? entry.position : index,
          },
        ]
      : []
  );

const parsePeople = (raw: unknown): DatabasePerson[] =>
  (Array.isArray(raw) ? raw : []).flatMap((entry) =>
    isObject(entry) &&
    typeof entry.id === 'string' &&
    typeof entry.name === 'string'
      ? [{ id: entry.id, name: entry.name }]
      : []
  );

const parseFormulas = (raw: unknown): Record<string, string> =>
  isObject(raw)
    ? Object.fromEntries(
        Object.entries(raw).flatMap(([key, value]) =>
          typeof value === 'string' && value.trim() ? [[key, value]] : []
        )
      )
    : {};

const parseTemplates = (
  raw: unknown,
  properties: DatabaseProperties
): DatabaseRowTemplate[] =>
  (Array.isArray(raw) ? raw : []).flatMap((entry) =>
    isObject(entry) &&
    typeof entry.id === 'string' &&
    typeof entry.name === 'string'
      ? [
          {
            cells: parseStoredCells(properties, entry.cells),
            icon: typeof entry.icon === 'string' ? entry.icon : null,
            id: entry.id,
            ...(entry.isDefault === true ? { isDefault: true } : {}),
            name: entry.name,
          },
        ]
      : []
  );

/** A row as people left it. No formula has run on it, and `cells` has only what its columns can hold. */
type StoredRow = {
  cells: Cells;
  createdAt: unknown;
  notes: string;
  pos: string;
  title: string;
  updatedAt: number;
};

/**
 * A row record keeps the row as somebody added it. Each later edit of a cell, a title, a note or a position is a record
 * of its own, so two people who edit one row both keep what they wrote. An edit stays when its row goes, because an undo
 * can bring the row back.
 */
function readStoredRows(
  records: Reader,
  databaseId: string,
  properties: DatabaseProperties
) {
  const rows = new Map<RowId, StoredRow>();
  const edits = new Map<string, Map<string, Record<string, unknown>>>();
  const prefix = `${databaseId}:`;
  const timeOf = (time: unknown) => (typeof time === 'number' ? time : 0);

  for (const [id, record] of Object.entries(
    valueOf(records).records?.[SHEET_DATABASE_RECORD_SET] ?? {}
  )) {
    if (!isObject(record)) continue;
    if (
      record.kind === 'edit' &&
      record.databaseId === databaseId &&
      typeof record.rowId === 'string'
    ) {
      const known = edits.get(record.rowId) ?? new Map();
      edits.set(record.rowId, known.set(id, record));
      continue;
    }
    const rowId =
      record.kind === 'row' && id.startsWith(prefix)
        ? parseRowId(id.slice(prefix.length))
        : null;
    if (!rowId) continue;
    rows.set(rowId, {
      cells: isObject(record.cells) ? (record.cells as Cells) : {},
      createdAt: record.createdAt,
      notes: typeof record.notes === 'string' ? record.notes : '',
      pos: positionOf(record),
      title: typeof record.title === 'string' ? record.title : '',
      updatedAt: timeOf(record.updatedAt),
    });
  }
  for (const [rowId, row] of rows) {
    const cells: Record<string, unknown> = { ...row.cells };
    for (const { at, key, part, value } of edits.get(rowId)?.values() ?? []) {
      row.updatedAt = Math.max(row.updatedAt, timeOf(at));
      if (typeof key !== 'string') continue;
      if (part === 'cells') cells[key] = value;
      else if (typeof value !== 'string') continue;
      else if (key === 'title' || key === 'notes') row[key] = value;
      else if (key === 'pos') row.pos = positionOf({ pos: value });
    }
    row.cells = parseStoredCells(properties, cells);
  }

  return { edits, rows };
}

/** Read one synced Sheets database from a record reader (client editor, server view, or transaction). */
export function readSheetDatabase(
  records: Reader,
  databaseId: string = DEFAULT_SHEET_DATABASE_ID
): SheetDatabaseState | null {
  const id = parseDatabaseId(databaseId);
  const meta = recordGet(records, sheetDatabaseRecordSet, databaseId) as
    | Record<string, any>
    | undefined;
  if (!id || meta?.kind !== 'meta') return null;
  const parsedProperties = parseDatabaseProperties(meta.properties);
  const views = parseViews(meta.views).sort((a, b) => a.position - b.position);
  if (!parsedProperties.ok || views.length === 0) return null;
  const properties = parsedProperties.value;
  const formulas = parseFormulas(meta.formulas);

  const notes: Record<string, string> = {};
  const rows = [...readStoredRows(records, databaseId, properties).rows]
    .map(([rowId, row]): RecordRow => {
      if (row.notes) notes[rowId] = row.notes;

      return {
        canOpen: true,
        cells: parseStoredCells(
          properties,
          evaluateSheetRowFormulas(row, properties, formulas)
        ),
        createdAt: isoOf(row.createdAt),
        icon: null,
        id: rowId,
        pos: row.pos,
        title: row.title || null,
        updatedAt: isoOf(row.updatedAt),
      };
    })
    .sort((a, b) =>
      a.pos === b.pos ? (a.id < b.id ? -1 : 1) : a.pos < b.pos ? -1 : 1
    );

  return {
    formulas,
    notes,
    snapshot: {
      icon: null,
      id,
      people: parsePeople(meta.people),
      properties,
      role: 'editor',
      rows,
      templates: parseTemplates(meta.templates, properties),
      title: meta.title || null,
      views: [views[0], ...views.slice(1)],
    },
  };
}

/** Read one synced Sheets database from an editor or server editor view. */
export const readSheetDatabaseFromEditor = (
  host: SheetRecordsView,
  databaseId: string = DEFAULT_SHEET_DATABASE_ID
) => readSheetDatabase(host, databaseId);

const toJson = (value: unknown): Json => {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(toJson);
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, entry]) =>
        entry === undefined ? [] : [[key, toJson(entry)]]
      )
    );
  }
  return null;
};

export const sameJson = (left: unknown, right: unknown) =>
  JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

/**
 * Persist a Sheets database state into its records. Each cell or field that
 * differs from what is there gets a record of its own, so concurrent edits of
 * one row merge. Nobody stores a formula column, because every reader computes
 * it from the merged inputs.
 */
export function writeSheetDatabaseState(
  tx: SheetRecordsTx,
  state: SheetDatabaseState
): void {
  const { notes, snapshot } = state;
  const { id: databaseId, properties } = snapshot;
  // Without an expression, a column holds what people type again.
  const formulas = parseFormulas(state.formulas);
  const now = Date.now();
  const timeOf = (iso?: string) => (iso ? Date.parse(iso) : now);
  const meta = recordGet(tx, sheetDatabaseRecordSet, databaseId);
  const known = parseDatabaseProperties(meta?.properties);
  // Another type of a column hides cells and does not write them, so its old type shows them again.
  const stored = readStoredRows(
    tx,
    databaseId,
    known.ok ? known.value : properties
  );
  const nextMeta: Record<string, Json> = {
    createdAt: meta?.createdAt ?? now,
    databaseId,
    formulas: toJson(formulas),
    kind: 'meta',
    people: toJson(snapshot.people ?? []),
    properties: toJson(properties),
    templates: toJson(snapshot.templates ?? []),
    title: snapshot.title ?? '',
    views: toJson(snapshot.views),
  };

  if (!sameJson(meta, { ...meta, ...nextMeta })) {
    recordPatch(tx, SHEET_DATABASE_RECORD_SET, databaseId, nextMeta);
  }

  const inputsOf = (cells: Readonly<Record<string, unknown>>) =>
    Object.fromEntries(
      Object.entries(cells).filter(([key]) => !Object.hasOwn(formulas, key))
    );

  for (const row of snapshot.rows) {
    const before = stored.rows.get(row.id);
    const at = timeOf(row.updatedAt);
    const fields = {
      notes: notes[row.id] ?? '',
      pos: row.pos,
      title: row.title ?? '',
    };

    if (!before) {
      // The row starts over, so edits of an earlier one with this id say nothing about it.
      for (const id of stored.edits.get(row.id)?.keys() ?? []) {
        recordDelete(tx, SHEET_DATABASE_RECORD_SET, id);
      }
      recordSet(
        tx,
        SHEET_DATABASE_RECORD_SET,
        rowRecordId(databaseId, row.id),
        {
          cells: toJson(parseStoredCells(properties, inputsOf(row.cells))),
          createdAt: timeOf(row.createdAt),
          databaseId,
          kind: 'row',
          updatedAt: at,
          ...fields,
        }
      );
      continue;
    }

    const edit = (part: EditPart, key: string, value: unknown) =>
      recordSet(
        tx,
        SHEET_DATABASE_RECORD_SET,
        editRecordId(databaseId, row.id, part, key),
        {
          at,
          databaseId,
          key,
          kind: 'edit',
          part,
          rowId: row.id,
          value: toJson(value),
        }
      );
    const [was, is] = [inputsOf(before.cells), inputsOf(row.cells)];
    const next = parseStoredCells(properties, is);

    for (const key of Object.keys({ ...was, ...is })) {
      if (!sameJson(was[key], is[key])) edit('cells', key, next[key] ?? null);
    }
    for (const key of ['title', 'notes', 'pos'] as const) {
      if (before[key] !== fields[key]) edit('fields', key, fields[key]);
    }
  }

  const keep = new Set(snapshot.rows.map((row) => row.id));

  for (const id of stored.rows.keys()) {
    if (!keep.has(id)) {
      recordDelete(tx, SHEET_DATABASE_RECORD_SET, rowRecordId(databaseId, id));
    }
  }
}

/** Write a full Sheets database state into an empty room or editor. */
export const seedSheetDatabaseRecords = (
  tx: SheetRecordsTx,
  state: SheetDatabaseState
) => writeSheetDatabaseState(tx, state);

/** Row mutation accepted by the agent `database_update_rows` tool. */
export type SheetDatabaseRowUpdate = {
  cells?: Record<string, CellValue | null>;
  delete?: boolean;
  notes?: string;
  rowId?: string;
  title?: string;
};

/** Input accepted by the agent `database_update_rows` tool. */
export type SheetDatabaseAgentUpdateInput = {
  databaseId?: string;
  formulas?: Record<string, string | null>;
  rows?: readonly SheetDatabaseRowUpdate[];
};

/** Outcome of an agent `database_update_rows` call. */
export type SheetDatabaseAgentUpdateResult = {
  created: string[];
  deleted: string[];
  errors: string[];
  formulas: SheetFormulas;
  rows: Array<{ cells: Cells; id: string; title: string | null }>;
  updated: string[];
};

const resolveCellInput = (
  properties: DatabaseProperties,
  people: readonly DatabasePerson[],
  key: string,
  value: CellValue | null
): [string, CellValue | null] | string => {
  const lowered = normalizeKey(key);
  const prop = properties.find(
    (candidate) =>
      candidate.type !== 'title' &&
      (candidate.id === key ||
        normalizeKey(candidate.id) === lowered ||
        normalizeKey(candidate.name) === lowered)
  );
  if (!prop || prop.type === 'title') return `Unknown property "${key}".`;
  if (value === null) return [prop.id, null];
  const textOf = (item: CellValue): string =>
    typeof item === 'object' && 'value' in item
      ? item.value
      : Array.isArray(item)
        ? item.join(', ')
        : String(item);
  if (
    prop.type === 'select' ||
    prop.type === 'status' ||
    prop.type === 'multi-select'
  ) {
    const ids: string[] = [];
    for (const name of Array.isArray(value) ? value : [textOf(value)]) {
      const option = prop.options.find(
        (candidate) =>
          candidate.id === name ||
          candidate.name.toLowerCase() === name.toLowerCase()
      );
      if (!option) return `Unknown option "${name}" for "${prop.name}".`;
      ids.push(option.id);
    }
    return [prop.id, ids];
  }
  if (prop.type === 'person') {
    const names = Array.isArray(value) ? value : [textOf(value)];
    return [
      prop.id,
      names.map(
        (name) =>
          people.find(
            (person) =>
              person.id === name ||
              person.name.toLowerCase() === name.toLowerCase()
          )?.id ?? name
      ),
    ];
  }
  if (prop.type === 'number' && typeof value === 'string') {
    const digits = value.replace(/[$,\s]/g, '');
    // A double would change the digits of a long number without a word.
    const parsed = digits ? exactNumber(digits) : null;
    return parsed === null && digits
      ? `Invalid number for "${key}".`
      : [prop.id, parsed];
  }
  return [prop.id, value];
};

/**
 * Apply an agent row update: match rows by `rowId` or case-insensitive title,
 * create unmatched titled rows, delete flagged rows, update formulas, and
 * recompute every formula column before persisting.
 */
export function applySheetDatabaseAgentUpdate(
  tx: SheetRecordsTx,
  input: SheetDatabaseAgentUpdateInput
): SheetDatabaseAgentUpdateResult | null {
  const state = readSheetDatabase(
    tx,
    input.databaseId ?? DEFAULT_SHEET_DATABASE_ID
  );
  if (!state) return null;
  const { snapshot } = state;
  const people = snapshot.people ?? [];
  const errors: string[] = [];
  const created: string[] = [];
  const updated: string[] = [];
  const deleted: string[] = [];

  const formulas: Record<string, string> = { ...state.formulas };
  for (const [key, expression] of Object.entries(input.formulas ?? {})) {
    const resolved = resolveCellInput(snapshot.properties, people, key, null);
    if (typeof resolved === 'string') {
      errors.push(resolved);
      continue;
    }
    if (expression === null || !expression.trim()) delete formulas[resolved[0]];
    else formulas[resolved[0]] = expression.trim();
  }

  const notes: Record<string, string> = { ...state.notes };
  let rows = [...snapshot.rows];
  const now = new Date().toISOString();

  for (const change of input.rows ?? []) {
    const title = change.title?.trim();
    const index = rows.findIndex(
      (row) =>
        (change.rowId !== undefined && row.id === change.rowId) ||
        (change.rowId === undefined &&
          title !== undefined &&
          (row.title ?? '').toLowerCase() === title.toLowerCase())
    );
    if (change.delete) {
      if (index === -1) {
        errors.push(`No row matches "${change.rowId ?? title ?? ''}".`);
        continue;
      }
      deleted.push(rows[index].id);
      delete notes[rows[index].id];
      rows = rows.filter((_, position) => position !== index);
      continue;
    }

    const cells: Record<string, CellValue> =
      index === -1 ? {} : { ...rows[index].cells };
    for (const [key, value] of Object.entries(change.cells ?? {})) {
      const resolved = resolveCellInput(
        snapshot.properties,
        people,
        key,
        value
      );
      if (typeof resolved === 'string') {
        errors.push(resolved);
        continue;
      }
      const [propertyId, next] = resolved;
      if (next === null || next === '') delete cells[propertyId];
      else cells[propertyId] = next;
    }
    const parsed = parseStoredCells(snapshot.properties, cells);

    if (index === -1) {
      if (change.rowId !== undefined || !title) {
        errors.push(`No row matches "${change.rowId ?? ''}".`);
        continue;
      }
      if (rows.length >= MAX_SHEET_DATABASE_ROWS) {
        errors.push(
          `Row limit (${MAX_SHEET_DATABASE_ROWS}) reached for database.`
        );
        continue;
      }
      const id = createDatabaseKey() as RowId;
      rows.push({
        canOpen: true,
        cells: parsed,
        createdAt: now,
        icon: null,
        id,
        pos: positionAtEnd(rows),
        title,
        updatedAt: now,
      });
      if (change.notes !== undefined) notes[id] = change.notes;
      created.push(id);
      continue;
    }

    const row = rows[index];
    rows[index] = {
      ...row,
      cells: parsed,
      title: change.rowId !== undefined && title ? title : row.title,
      updatedAt: now,
    };
    if (change.notes !== undefined) notes[row.id] = change.notes;
    updated.push(row.id);
  }

  writeSheetDatabaseState(tx, {
    formulas,
    notes,
    snapshot: { ...snapshot, rows },
  });

  return {
    created,
    deleted,
    errors,
    formulas,
    rows: (readSheetDatabase(tx, snapshot.id)?.snapshot.rows ?? []).map(
      ({ cells, id, title }) => ({ cells, id, title })
    ),
    updated,
  };
}

/** Render a row's non-empty cells as `Name: value` facts, skipping the target property. */
export function describeSheetRow(
  snapshot: Pick<SheetDatabase, 'people' | 'properties'>,
  row: Pick<RecordRow, 'cells' | 'title'>,
  skipPropertyId?: string
): string[] {
  const people = snapshot.people ?? [];
  return snapshot.properties.flatMap((prop) => {
    if (prop.type === 'title' || prop.id === skipPropertyId) return [];
    const value = row.cells[prop.id];
    if (value === undefined || value === true) return [];
    const parts = Array.isArray(value)
      ? value
      : [isWire(value) ? value.value : String(value)];
    const named = parts.map(
      (part) =>
        prop.options.find((option) => option.id === part)?.name ??
        people.find((person) => person.id === part)?.name ??
        part
    );
    return named.length > 0 ? [`${prop.name}: ${named.join(', ')}`] : [];
  });
}

/**
 * Deterministic autofill used when no AI gateway is available: writes a
 * concise one-line summary for text properties and skips other types.
 */
export function synthesizeSheetAutofill(input: {
  database: Pick<SheetDatabase, 'people' | 'properties'> & {
    rows: ReadonlyArray<Pick<RecordRow, 'cells' | 'title'> & { id: string }>;
  };
  propertyId: string;
  rowIds: readonly string[];
}): { cells: Array<{ rowId: string; value: string }> } {
  const target = input.database.properties.find(
    (prop) => prop.id === input.propertyId
  );
  if (!target || target.type !== 'text') return { cells: [] };
  const uniqueRowIds = [...new Set(input.rowIds)];
  return {
    cells: uniqueRowIds.flatMap((rowId) => {
      const row = input.database.rows.find((item) => item.id === rowId);
      if (!row) return [];
      const facts = describeSheetRow(input.database, row, input.propertyId)
        .filter((fact) => !fact.startsWith('Brief:'))
        .join('; ');
      return [
        {
          rowId,
          value: `${row.title ?? 'Untitled'} — ${facts}.`.slice(0, 500),
        },
      ];
    }),
  };
}

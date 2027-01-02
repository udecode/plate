import {
  type AggregateOp,
  type CellValue,
  COLUMN_KINDS,
  columnNamed,
  type ColumnSpec,
  type DecimalValue,
  type LiveView,
  type PredicateIR,
  type RecordDelta,
  type RecordRow,
  type RecordSource,
  type RowId,
  type ScalarValue,
  type TableSchema,
  type ViewGroup,
  type ViewSnapshot,
  type ViewSpec,
} from './contract';
import { add, fromNumber, negate, quotient, ZERO } from './decimal';
import {
  compareExact,
  type ExactNumber,
  exactNumber,
  isWire,
  textOfNumber,
  wireOf,
} from './exact';
import type { compileFormulas, FormulaRef } from './formula-vm';
import { type Order, orderOf, type OrderWork, type Side } from './order';
import { compileJS, dayOf } from './predicate';
import {
  BUDGET,
  display,
  failure,
  isDecimal,
  scalarOf,
  truthy,
} from './values';

/** A view moves single rows while fewer than one in this many changed. After that, sorting all of them is faster. */
const PATCH_SHARE = 32;

/** Puts the keys of a slot and its place into one whole number, which sorts without a callback. Null when they do not fit. */
function sortPacked(slots: Uint32Array, keys: readonly Float64Array[]) {
  const packed = new Float64Array(slots.length);
  // With a power of two, a division takes the place out again without a rounding error.
  const places = 2 ** Math.ceil(Math.log2(slots.length));
  let space = places;
  for (const key of keys) {
    let [low, high] = [Infinity, -Infinity];
    for (const slot of slots) {
      const value = key[slot];
      if (value === Infinity) continue;
      if (!Number.isSafeInteger(value)) return null;
      if (value < low) low = value;
      if (value > high) high = value;
    }
    // An empty cell takes the number behind the last one.
    const size = low > high ? 1 : high - low + 2;
    space *= size;
    if (space > Number.MAX_SAFE_INTEGER) return null;
    for (let at = 0; at < slots.length; at += 1) {
      const value = key[slots[at]];
      const place = value === Infinity ? size - 1 : value - low;
      packed[at] = packed[at] * size + place;
    }
  }
  for (let at = 0; at < slots.length; at += 1) {
    packed[at] = packed[at] * places + at;
  }
  packed.sort();
  return slots.map((_, at) => {
    const value = packed[at];
    return slots[value - Math.floor(value / places) * places];
  });
}
/** Sorts by numeric keys. Slots that tie on all of them keep their order. */
const sortSlots = (slots: Uint32Array, keys: readonly Float64Array[]) =>
  sortPacked(slots, keys) ??
  slots.sort((a, b) => {
    for (const key of keys) {
      // Two infinities have no difference, so this compares and does not subtract.
      const [x, y] = [key[a], key[b]];
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  });

const collator = new Intl.Collator(undefined, { sensitivity: 'base' });
/** In these languages, letters, digits and spaces sort as their codes do. */
const isPlain =
  /*#__PURE__*/
  (() => {
    const { locale } = collator.resolvedOptions();
    return /^(?:de|en|es|fr|it|nl|pt)\b/.test(locale)
      ? (text: string) => /^[a-z0-9 ]*$/.test(text)
      : () => false;
  })();

type Kind = (typeof COLUMN_KINDS)[ColumnSpec['type']];

/** One property of every row. A slot is the place of a row in all columns. */
class Column {
  readonly spec: ColumnSpec;
  readonly kind: Kind;
  readonly options: ReadonlyMap<string, number>;
  /** What the cell reads as. Null when it is empty or does not fit the type. */
  readonly values: Array<CellValue | null> = [];
  /** What it sorts by: the number, the time, the place of the option, or the rank of the text. NaN when empty. */
  keys = new Float64Array(64);
  /** What `compare` reads: a number, or text that is in lower case when it is plain. */
  readonly #sides: Array<number | string | null> = [];
  readonly #plain: boolean[] = [];
  #ranked: Uint32Array | null = null;
  readonly #stale = new Set<number>();
  /** The slots whose number does not fit a double. `keys` has the nearest one. */
  readonly #wide = new Set<number>();

  constructor(spec: ColumnSpec) {
    const isFormula = spec.type === 'formula';
    this.spec = spec;
    this.kind = COLUMN_KINDS[(isFormula && spec.result) || spec.type];
    this.options = new Map(spec.options?.map(({ id }, at) => [id, at]));
  }
  #rankOf(option: unknown): number {
    return this.options.get(option as string) as number;
  }
  nameOf(option: string): string {
    return this.spec.options?.[this.#rankOf(option)]?.name ?? option;
  }
  /** What a search reads. */
  words(slot: number): string {
    const value = this.values[slot] ?? null;
    if (value === null || this.kind === 'truth') return '';
    if (this.kind === 'number') return textOfNumber(value as ExactNumber);
    const items = Array.isArray(value) ? value : [value];
    const names =
      this.kind === 'option' ? items.map((id) => this.nameOf(id)) : items;
    return names.join('\n').toLowerCase();
  }
  get isText(): boolean {
    return this.kind === 'text' || this.kind === 'list';
  }
  read(row: RecordRow): CellValue | null {
    const { type, id } = this.spec;
    if (type === 'created-time') return row.createdAt ?? null;
    if (type === 'edited-time') return row.updatedAt ?? null;
    // The page of a row has the title, when there is one.
    if (type === 'title' && (row.title ?? null) !== null) return row.title;
    const raw = Object.hasOwn(row.cells, id) ? row.cells[id] : null;
    if (this.kind === 'truth') return raw === true;
    if (this.kind === 'number') {
      if (isWire(raw)) return exactNumber(raw.value);
      return Number.isFinite(raw) ? raw : null;
    }
    if (this.kind === 'time') {
      return typeof raw === 'string' && dayOf(raw) === raw ? raw : null;
    }
    if (this.kind === 'text') return typeof raw === 'string' ? raw : null;
    const list =
      typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : [];
    if (this.kind === 'list') return list.length ? list : null;
    const known = list.filter((option) => this.options.has(option));
    if (!known.length) return null;
    if (type !== 'multi-select') return known.slice(0, 1);
    return [...new Set(known)].sort(
      (a, b) => this.#rankOf(a) - this.#rankOf(b)
    );
  }
  write(slot: number, value: CellValue | null): void {
    this.values[slot] = value;
    if (slot >= this.keys.length) {
      const wider = new Float64Array(this.keys.length * 2);
      wider.set(this.keys);
      this.keys = wider;
    }
    let side: number | string | null = null;
    if (isWire(value)) this.#wide.add(slot);
    else this.#wide.delete(slot);
    if (this.isText) {
      const text = (
        isWire(value)
          ? value.value
          : Array.isArray(value)
            ? value.join(', ')
            : value == null
              ? ''
              : String(value)
      ).trim();
      const small = text.toLowerCase();
      this.#plain[slot] = isPlain(small);
      side = this.#plain[slot] ? small : text;
      if (side === '') side = null;
      if (side !== this.#sides[slot]) this.#stale.add(slot);
    } else if (value !== null) {
      this.#plain[slot] = true;
      if (this.kind === 'option') side = this.#rankOf([value].flat()[0]);
      else if (this.kind === 'time') {
        side = typeof value === 'string' ? Date.parse(value) : Number.NaN;
      } else side = Number(isWire(value) ? value.value : value);
      this.keys[slot] = side;
    } else this.keys[slot] = Number.NaN;
    this.#sides[slot] = side;
  }
  /** The number with all of its digits. Null when it has more than a decimal keeps. */
  exactAt(slot: number): DecimalValue | null {
    const value = this.#wide.has(slot)
      ? scalarOf(this.values[slot])
      : fromNumber(this.keys[slot]);
    return isDecimal(value) ? value : null;
  }
  /** The number in the middle, or halfway between the two that are. `size` is how many numbers there are. */
  middle({ parts }: Order, size: number): DecimalValue | null {
    const { keys } = this;
    const [low, high] = [(size - 1) >> 1, size >> 1];
    let pair: ReadonlyArray<DecimalValue | null>;
    if (this.#wide.size) {
      const there = parts
        .flatMap((part) => [...part])
        .filter((slot) => !Number.isNaN(keys[slot]))
        .sort(this.#upwards);
      pair = [low, high].map((at) => this.exactAt(there[at]));
    } else {
      const numbers = new Float64Array(size);
      let count = 0;
      for (const part of parts) {
        const { length } = part;
        for (let at = 0; at < length; at += 1) {
          const key = keys[part[at]];
          if (Number.isNaN(key)) continue;
          numbers[count] = key;
          count += 1;
        }
      }
      select(numbers, high);
      const top = numbers[high];
      // Nothing before the place is larger, so the largest of that is the other one.
      let below = low < high ? -Infinity : top;
      const end = low < high ? high : 0;
      for (let at = 0; at < end; at += 1) {
        below = Math.max(below, numbers[at]);
      }
      pair = [fromNumber(below), fromNumber(top)];
    }
    const [a, b] = pair;
    const sum = a && b && add(a, b);
    return sum ? quotient(sum, { m: 2, s: 0 }) : null;
  }
  isWide(slot: number): boolean {
    return this.#wide.size > 0 && this.#wide.has(slot);
  }
  /** Compares without the ranks. An empty cell comes last in both directions. */
  compare(a: number, b: number, sign: number): number {
    const [x = null, y = null] = [this.#sides[a], this.#sides[b]];
    if (x === y) {
      // Two numbers can share their nearest double.
      if (x === null || !(this.isWide(a) || this.isWide(b))) return 0;
      const [p, q] = [this.values[a], this.values[b]] as ExactNumber[];
      return compareExact(p, q) * sign;
    }
    if (x === null || y === null) return x === null ? 1 : -1;
    if (this.#plain[a] && this.#plain[b]) return x < y ? -sign : sign;
    return collator.compare(x as string, y as string) * sign;
  }
  /** Keys that sort upwards with `<`. An empty cell gets infinity. */
  directed(sign: number, live: () => Uint32Array): Float64Array {
    if (this.isText && this.#stale.size) this.#rank(live());
    const keys = this.#wide.size
      ? this.#rankedBy(live().slice().sort(this.#upwards))
      : this.keys;
    return keys.map((key) => (Number.isNaN(key) ? Infinity : key * sign));
  }
  readonly #upwards: Side = (a, b) => this.compare(a, b, 1);
  /** Puts the texts in their order. */
  #rank(live: Uint32Array): void {
    const stale = this.#stale;
    if (this.#ranked && stale.size * PATCH_SHARE < live.length) {
      const there = new Set(live);
      const kept = this.#ranked.filter(
        (slot) => !stale.has(slot) && there.has(slot)
      );
      const work = { copied: 0, scanned: 0 };
      const back = [...stale].filter((slot) => there.has(slot));
      this.#ranked = orderOf(kept, work).patch([], back, this.#upwards).slice();
    } else this.#ranked = live.slice().sort(this.#upwards);
    stale.clear();
    this.#rankedBy(this.#ranked, this.keys);
  }
  /** Numbers slots in their order. Those that compare equal share a number. */
  #rankedBy(
    order: Uint32Array,
    keys = new Float64Array(this.keys.length)
  ): Float64Array {
    let [rank, last] = [0, -1];
    for (const slot of order) {
      if (last >= 0 && this.compare(last, slot, 1) !== 0) rank += 1;
      keys[slot] = this.#sides[slot] === null ? Number.NaN : rank;
      last = slot;
    }
    return keys;
  }
}

/** What the aggregates of one column need, kept right row by row. */
interface Tally {
  filled: number;
  numbers: number;
  /** Null once it went past the digits. It is counted again then. */
  sum: DecimalValue | null;
  /** The slots of the least and of the largest number. -1 when somebody has to look for them. */
  least: number;
  most: number;
}
type AggregateField = Readonly<{ column: Column; op: AggregateOp; at: number }>;

interface Bucket {
  readonly key: string | null;
  slots: Order;
  tallies: Tally[];
  shown: ViewGroup | null;
}
/** How much work the views did. `copied` and `scanned` count slots, also those of the order of the table. */
export interface ViewWork extends OrderWork {
  /** Passes over every row. */
  full: number;
  /** Passes that moved single rows. */
  patched: number;
  /** Rows that a filter looked at. */
  tested: number;
}
/** Shared columnar store that manages live views over one record source. */
export interface TableViews {
  view(spec: ViewSpec): LiveView;
  readonly work: ViewWork;
  dispose(): void;
}

/** Options for creating columnar views over a record source. */
export interface ViewOptions {
  /** Keeps to these columns. Without it, the views follow the schema in the metadata of the source. */
  readonly schema?: TableSchema;
  /** Computes `formula` columns. Pass `compileFormulas`. Without it their text is `#NAME?`, and the engine stays out of the bundle. */
  readonly formulas?: typeof compileFormulas;
}

/**
 * Keeps the rows of one source in columns, and any number of views over them. A view with a listener follows each change.
 * One without is no work for anybody, and reads the table again when somebody asks after a change.
 */
export function createViews(
  source: RecordSource,
  { schema: fixed, formulas: compiler }: ViewOptions = {}
): TableViews {
  const work: ViewWork = {
    full: 0,
    patched: 0,
    tested: 0,
    copied: 0,
    scanned: 0,
  };
  /** The views that somebody listens to. The table follows its source for as long as there are any. */
  const views = new Set<View>();
  let stop: (() => void) | null = null;
  let columns = new Map<string, Column>();
  let ids: RowId[] = [];
  let rows: Array<RecordRow | null> = [];
  let slotOf = new Map<RowId, number>();
  /** The live slots by position. Null when it has to be sorted again. */
  let base: Order | null = null;
  let revision = -1;
  let isLoaded = false;

  const byPlace: Side = (a, b) => {
    const [x, y] = [rows[a] as RecordRow, rows[b] as RecordRow];
    if (x.pos !== y.pos) return x.pos < y.pos ? -1 : 1;
    return x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
  };
  const live = (): Uint32Array =>
    (base ??= orderOf(
      Uint32Array.from(slotOf.values()).sort(byPlace),
      work
    )).slice();

  const schemaNow = () => fixed ?? source.meta?.schema ?? NO_SCHEMA;
  let schema = schemaNow();
  const compile = () => {
    const formulas = compiler?.(
      new Map(
        schema.columns.flatMap(({ id, type, formula = '' }) =>
          type === 'formula' ? [[id, formula]] : []
        )
      ),
      undefined,
      ({ kind, name }: FormulaRef) => {
        const column = columnNamed(schema, name);
        if (kind === 'formula') return column?.id ?? name;
        return column?.type === 'formula' ? column.id : null;
      }
    );
    const inputs = formulas?.inputs.map(({ kind, name }) =>
      kind === 'field' ? columnNamed(schema, name)?.id : undefined
    );
    return { formulas, inputs };
  };
  let { formulas, inputs } = compile();
  const inputOf = (column: Column | undefined, slot: number): ScalarValue => {
    const value = column?.values[slot];
    if (column?.kind !== 'option' || !Array.isArray(value)) {
      return scalarOf(value);
    }
    const names = value.map((id: string) => column.nameOf(id));
    return column.spec.type === 'multi-select' ? names : (names[0] ?? null);
  };
  const cellOf = (answer: ScalarValue, kind: Kind): CellValue | null => {
    if (kind === 'truth') return truthy(answer);
    if (kind === 'number') return isDecimal(answer) ? wireOf(answer) : null;
    const text = display(answer);
    return kind === 'text' ? text || null : dayOf(text);
  };
  const store = (slot: number, row: RecordRow): void => {
    rows[slot] = row;
    for (const column of columns.values()) {
      if (column.spec.type !== 'formula') column.write(slot, column.read(row));
      else if (!formulas) column.write(slot, cellOf(UNKNOWN, column.kind));
    }
    if (!formulas?.names.length || !inputs) return;
    const frame = inputs.map((id) => inputOf(columns.get(id ?? ''), slot));
    formulas.run(frame);
    for (const [at, id] of formulas.names.entries()) {
      const column = columns.get(id) as Column;
      const answer = frame[inputs.length + at] ?? null;
      column.write(slot, cellOf(answer, column.kind));
    }
  };
  class View implements LiveView {
    #spec: ViewSpec;
    #sorts: Array<Readonly<{ column: Column; sign: number }>> = [];
    #fields: AggregateField[] = [];
    /** The columns that aggregates read, each once. */
    #measured: Column[] = [];
    #shows: (slot: number) => boolean = () => true;
    #groupOf: ((slot: number) => number) | null = null;
    #groups: Bucket[] = [];
    #all = this.#bucket(null);
    #hasFixedGroups = false;
    #snapshot: ViewSnapshot | null = null;
    #isStale = true;
    /** How many rows changed since somebody last read the view. */
    #moved = 0;
    /** The places that rows leave, and the rows that come. */
    readonly #moves = new Map<Bucket, [out: number[], into: number[]]>();
    readonly #listeners = new Set<() => void>();
    /** The state of the table that it was made from last. */
    #from = -1;

    constructor(spec: ViewSpec) {
      this.#spec = spec;
      this.reset();
    }
    configure(spec: ViewSpec): void {
      this.#spec = spec;
      this.reset();
      this.tell();
    }
    subscribe(listener: () => void): () => void {
      if (!views.has(this)) {
        this.#catchUp();
        views.add(this);
        stop ??= source.subscribe(hear);
      }
      this.#listeners.add(listener);
      return () => {
        this.#listeners.delete(listener);
        if (!this.#listeners.size) this.dispose();
      };
    }
    /** Nobody tells a view without listeners what changed, so it looks for itself. */
    #catchUp(): void {
      if (!stop && source.revision !== revision) load();
      if (this.#from !== revision) this.reset();
    }
    tell(): void {
      for (const listener of [...this.#listeners]) listener();
    }
    dispose(): void {
      this.#listeners.clear();
      views.delete(this);
      if (views.size) return;
      stop?.();
      stop = null;
    }
    /** Builds what depends on the settings and on the columns. */
    reset(): void {
      const { filter, search = '', searchIn, pinned, groupBy } = this.#spec;
      this.#from = revision;
      this.#isStale = true;
      this.#snapshot = null;
      this.#sorts = (this.#spec.sorts ?? []).flatMap((sort) => {
        const column = columns.get(sort.column);
        const sign = sort.direction === 'desc' ? -1 : 1;
        return column ? [{ column, sign }] : [];
      });
      const fields = (this.#spec.aggregates ?? []).flatMap(({ column, op }) => {
        const found = columns.get(column);
        return found ? [{ column: found, op }] : [];
      });
      this.#measured = [...new Set(fields.map(({ column }) => column))];
      this.#fields = fields.map((field) => ({
        ...field,
        at: this.#measured.indexOf(field.column),
      }));
      const testOf = (ir: PredicateIR = { kind: 'bool', value: true }) =>
        compileJS<number>(ir, ([id = '', ...rest]) => {
          const column = rest.length ? undefined : columns.get(id);
          return column ? (slot) => column.values[slot] : null;
        });
      const [passes, admits] = [testOf(filter), testOf(this.#spec.guard)];
      const query = search.trim().toLowerCase();
      const searched = [...columns.values()].filter(
        ({ spec }) => searchIn?.includes(spec.id) ?? true
      );
      this.#shows = (slot) => {
        work.tested += 1;
        if (pinned?.has(ids[slot])) return admits(slot) === true;
        if (passes(slot) !== true) return false;
        return (
          !query || searched.some((each) => each.words(slot).includes(query))
        );
      };
      const column = groupBy && columns.get(groupBy);
      this.#groups = [];
      this.#groupOf = column ? this.#grouping(column) : null;
    }
    #bucket(key: string | null): Bucket {
      const tallies = this.#measured.map(() => ({ ...EMPTY }));
      const slots = orderOf(new Uint32Array(), work);
      return { key, slots, tallies, shown: null };
    }
    /** Says where the group of a row is. An option has a group even when no row has it. */
    #grouping(column: Column): (slot: number) => number {
      const groups = this.#groups;
      this.#hasFixedGroups = column.kind === 'option';
      if (this.#hasFixedGroups) {
        for (const key of [null, ...column.options.keys()]) {
          groups.push(this.#bucket(key));
        }
        return (slot) => {
          const rank = column.keys[slot];
          return Number.isNaN(rank) ? 0 : rank + 1;
        };
      }
      const places = new Map<string | null, number>();
      return (slot) => {
        const cell = column.values[slot] ?? null;
        const value = Array.isArray(cell) ? (cell[0] as string) : cell;
        const key =
          value === null || isWire(value) ? (value?.value ?? null) : `${value}`;
        let at = places.get(key);
        if (at === undefined) {
          at = groups.push(this.#bucket(key)) - 1;
          places.set(key, at);
        }
        return at;
      };
    }
    readonly #compare: Side = (a, b) => {
      for (const { column, sign } of this.#sorts) {
        const side = column.compare(a, b, sign);
        if (side) return side;
      }
      return byPlace(a, b);
    };

    /** Before the columns change, while they still say where the rows were. */
    leave(slots: readonly number[]): void {
      this.#moved += slots.length;
      if (this.#moved * PATCH_SHARE > slotOf.size) this.#isStale = true;
      this.#move(slots, -1);
    }
    /** After the columns changed. False when no row of the view did, so that nobody has to draw it again. */
    enter(slots: readonly number[]): boolean {
      this.#move(slots, 1);
      const isTouched = this.#isStale || this.#moves.size > 0;
      if (isTouched) this.#snapshot = null;
      if (!this.#isStale) work.patched += 1;
      for (const [bucket, [out, into]] of this.#moves) {
        bucket.slots = bucket.slots.patch(out, into, this.#compare);
        bucket.shown = null;
      }
      this.#moves.clear();
      return isTouched;
    }
    #move(slots: readonly number[], sign: -1 | 1): void {
      if (this.#isStale) return;
      for (const slot of slots) {
        if (!rows[slot] || !this.#shows(slot)) continue;
        const group = this.#groupOf && this.#groups[this.#groupOf(slot)];
        for (const bucket of group ? [this.#all, group] : [this.#all]) {
          const moves = this.#moves.get(bucket) ?? [[], []];
          this.#moves.set(bucket, moves);
          if (sign < 0) {
            moves[0].push(bucket.slots.placeOf(slot, this.#compare));
          } else moves[1].push(slot);
          for (const [at, column] of this.#measured.entries()) {
            const tally = bucket.tallies[at];
            if (column.values[slot] !== null) tally.filled += sign;
            if (column.kind !== 'number' || column.values[slot] === null) {
              continue;
            }
            const value = column.exactAt(slot);
            tally.numbers += sign;
            tally.sum &&=
              value && add(tally.sum, sign < 0 ? negate(value) : value);
            for (const end of ['least', 'most'] as const) {
              const best = tally[end];
              const up = end === 'least' ? 1 : -1;
              if (sign < 0) {
                if (best === slot) tally[end] = -1;
              } else if (best >= 0 && column.compare(slot, best, up) < 0) {
                tally[end] = slot;
              }
            }
          }
        }
      }
    }
    #build(): void {
      work.full += 1;
      const everything = live();
      const picked = everything.filter((slot) => this.#shows(slot));
      const keys = this.#sorts.map((sort) =>
        sort.column.directed(sort.sign, live)
      );
      const order = sortSlots(picked, keys);
      this.#all = { ...this.#bucket(null), slots: orderOf(order, work) };
      const groupOf = this.#groupOf;
      if (groupOf) {
        const places = order.map(groupOf);
        const sizes = this.#groups.map(() => 0);
        for (const place of places) sizes[place] += 1;
        const lists = sizes.map((length) => new Uint32Array(length));
        for (let at = order.length - 1; at >= 0; at -= 1) {
          const place = places[at];
          const next = sizes[place] - 1;
          (lists[place] as Uint32Array)[next] = order[at];
          sizes[place] = next;
        }
        for (const [at, bucket] of this.#groups.entries()) {
          bucket.slots = orderOf(lists[at], work);
          bucket.shown = null;
        }
      }
      work.scanned += everything.length;
      work.copied += order.length * (groupOf ? 2 : 1);
      const parts = groupOf ? this.#groups : [this.#all];
      for (const bucket of parts) {
        bucket.tallies = this.#measured.map((column) =>
          this.#count(column, bucket)
        );
      }
      this.#all.tallies = this.#measured.map((_, at) =>
        parts.map(({ tallies }) => tallies[at]).reduce(merge, { ...EMPTY })
      );
    }
    /** Whole numbers add up as doubles while the sum stays exact. */
    #count(column: Column, { slots }: Bucket): Tally {
      const { keys, kind, values } = column;
      const tally = { ...EMPTY };
      let whole = 0;
      work.scanned += slots.length;
      for (const part of slots.parts) {
        for (const slot of part) {
          if (values[slot] === null) continue;
          tally.filled += 1;
          if (kind !== 'number') continue;
          const key = keys[slot];
          tally.numbers += 1;
          if (
            Number.isInteger(key) &&
            Number.isSafeInteger(whole + key) &&
            !column.isWide(slot)
          ) {
            whole += key;
            continue;
          }
          const value = column.exactAt(slot);
          tally.sum &&= value && add(tally.sum, value);
        }
      }
      tally.sum &&= add(tally.sum, { m: whole, s: 0 });
      return tally;
    }
    /** The slots of the least and of the largest number. */
    #seekEnds(column: Column, { slots }: Bucket, tally: Tally): void {
      let [least, most] = [-1, -1];
      const { keys } = column;
      work.scanned += slots.length;
      for (const part of slots.parts) {
        for (const slot of part) {
          const key = keys[slot];
          if (Number.isNaN(key)) continue;
          // Only a tie of doubles can still differ in its digits.
          const [low, high] = [keys[least], keys[most]] as number[];
          if (
            least < 0 ||
            key < low ||
            (key === low && column.compare(slot, least, 1) < 0)
          ) {
            least = slot;
          }
          if (
            most < 0 ||
            key > high ||
            (key === high && column.compare(slot, most, 1) > 0)
          ) {
            most = slot;
          }
        }
      }
      Object.assign(tally, { least, most });
    }
    #aggregate(
      bucket: Bucket,
      { column, op, at }: AggregateField
    ): ScalarValue {
      if (!bucket.tallies[at]?.sum) {
        bucket.tallies[at] = this.#count(column, bucket);
      }
      const tally = bucket.tallies[at];
      const { filled, numbers, sum } = tally;
      if (op === 'count') return { m: filled, s: 0 };
      // Nothing to add up is no zero.
      if (!numbers) return null;
      if (op === 'sum') return sum ?? BUDGET;
      if (op === 'avg') {
        return (sum && quotient(sum, { m: numbers, s: 0 })) ?? BUDGET;
      }
      if (op === 'median') {
        work.scanned += bucket.slots.length;
        return column.middle(bucket.slots, numbers) ?? BUDGET;
      }
      const end = op === 'min' ? 'least' : 'most';
      if (tally[end] < 0) this.#seekEnds(column, bucket, tally);
      return column.exactAt(tally[end]) ?? BUDGET;
    }
    #show(bucket: Bucket): ViewGroup {
      const { key, slots } = bucket;
      const names = ids;
      return (bucket.shown ??= {
        key,
        count: slots.length,
        aggregates: this.#fields.map((field) => this.#aggregate(bucket, field)),
        ids: (from, to) =>
          Array.from(slots.slice(from, to), (slot) => names[slot]),
      });
    }
    get(): ViewSnapshot | null {
      if (!views.has(this)) this.#catchUp();
      if (!isLoaded) return null;
      if (this.#snapshot) return this.#snapshot;
      if (this.#isStale) this.#build();
      this.#isStale = false;
      this.#moved = 0;
      let groups = this.#groups;
      if (!this.#hasFixedGroups) {
        groups = groups
          .filter(({ slots }) => slots.length)
          .sort((a, b) =>
            a.key === null || b.key === null
              ? Number(b.key === null) - Number(a.key === null)
              : collator.compare(a.key, b.key)
          );
      }
      const shown = this.#show(this.#all);
      return (this.#snapshot = {
        revision,
        count: shown.count,
        aggregates: shown.aggregates,
        ids: (from, to) => shown.ids(from, to),
        groups: groups.map((bucket) => this.#show(bucket)),
      });
    }
  }

  const load = (): void => {
    const all = source.rows();
    [isLoaded, revision, base] = [!!all, source.revision, null];
    [ids, rows, slotOf] = [[], [], new Map()];
    const next = schemaNow();
    if (next !== schema) {
      schema = next;
      ({ formulas, inputs } = compile());
    }
    columns = new Map(
      schema.columns.map((spec) => [spec.id, new Column(spec)])
    );
    for (const row of all?.values() ?? []) {
      const slot = ids.push(row.id) - 1;
      slotOf.set(row.id, slot);
      store(slot, row);
    }
    for (const view of views) view.reset();
  };
  /** Tells which views changed. */
  const change = (delta: Extract<RecordDelta, { kind: 'rows' }>): View[] => {
    revision = delta.to;
    if (!delta.changed.size) return [];
    const changed = [...delta.changed].flatMap(([id, row]) => {
      const slot = slotOf.get(id) ?? (row ? ids.push(id) - 1 : -1);
      return slot < 0 ? [] : [{ id, row, slot }];
    });
    const slots = changed.map(({ slot }) => slot);
    for (const view of views) view.leave(slots);
    const moved = changed.filter(
      ({ row, slot }) => rows[slot]?.pos !== row?.pos
    );
    if (moved.length * PATCH_SHARE > slotOf.size) base = null;
    const [out, into]: [number[], number[]] = [[], []];
    for (const { row, slot } of base ? moved : []) {
      if (rows[slot]) out.push((base as Order).placeOf(slot, byPlace));
      if (row) into.push(slot);
    }
    for (const { id, row, slot } of changed) {
      if (row) {
        slotOf.set(id, slot);
        store(slot, row);
      } else {
        slotOf.delete(id);
        rows[slot] = null;
        for (const column of columns.values()) column.write(slot, null);
      }
    }
    if (moved.length && base) base = base.patch(out, into, byPlace);
    return [...views].filter((view) => view.enter(slots));
  };
  load();
  const hear = (delta: RecordDelta) => {
    if (delta.kind === 'status') {
      revision = delta.to;
      return;
    }
    const isNext =
      delta.kind === 'rows' &&
      isLoaded &&
      delta.from === revision &&
      schemaNow() === schema;
    // Slots of removed rows are not used again, so that old snapshots stay true.
    const isSparse = ids.length > 2048 && ids.length > slotOf.size * 2;
    let told = [...views];
    if (isNext && !isSparse) told = change(delta);
    else load();
    for (const view of told) view.tell();
  };
  return {
    work,
    view: (spec) => new View(spec),
    dispose() {
      for (const view of [...views]) view.dispose();
    },
  };
}
const NO_SCHEMA: Pick<TableSchema, 'columns'> = { columns: [] };
const UNKNOWN = failure('#NAME?');
const EMPTY: Tally = { filled: 0, numbers: 0, sum: ZERO, least: -1, most: -1 };
const merge = (a: Tally, b: Tally): Tally => ({
  ...EMPTY,
  filled: a.filled + b.filled,
  numbers: a.numbers + b.numbers,
  sum: a.sum && b.sum && add(a.sum, b.sum),
});
/** Puts the number that belongs at `place` there, with none larger before it and none smaller behind it. */
function select(list: Float64Array, place: number): void {
  let [from, to] = [0, list.length - 1];
  while (from < to) {
    const pivot = list[(from + to) >> 1];
    let [low, high] = [from, to];
    while (low <= high) {
      while (list[low] < pivot) low += 1;
      while (list[high] > pivot) high -= 1;
      if (low > high) break;
      const kept = list[low];
      list[low] = list[high];
      list[high] = kept;
      low += 1;
      high -= 1;
    }
    if (place <= high) to = high;
    else if (place >= low) from = low;
    else return;
  }
}

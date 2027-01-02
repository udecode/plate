/** Immutable JSON-compatible value stored in node properties, records, and metadata. */
export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [k: string]: Json | undefined };
/** Serialized document node representing either a text leaf or an element container. */
export type NodeJSON = Readonly<
  (
    | { text: string; type?: never; children?: never }
    | {
        type: string;
        id?: string;
        children: readonly NodeJSON[];
        childRoots?: Readonly<Record<string, string>>;
      }
  ) & { [prop: string]: Json | undefined }
>;
/** Serialized Plate document tree including primary children, named roots, records, and metadata. */
export interface DocumentJSON {
  readonly children: readonly NodeJSON[];
  readonly roots?: Readonly<Record<string, readonly NodeJSON[]>>;
  readonly records?: Readonly<
    Record<string, Readonly<Record<string, Readonly<Record<string, Json>>>>>
  >;
  readonly meta?: Readonly<Record<string, Json>>;
}
/** Stable opaque key identifying a live node instance inside a kernel document. */
export type NodeKey = string & { readonly live: unique symbol };
/** Position inside a document root with boundary affinity (`-1` or `1`). */
export type Point = Readonly<{ root?: string; pos: number; assoc: -1 | 1 }>;
/** Directed range between an `anchor` and a `focus` point in a document. */
export type Span = Readonly<{ anchor: Point; focus: Point }>;
/** Active editor selection covering text, multi-range, nodes, table grid cells, or records. */
export type Selection =
  | Readonly<{ kind: 'text'; range: Span }>
  | Readonly<{ kind: 'multi-range'; ranges: readonly Span[]; primary: number }>
  | Readonly<{ kind: 'node'; keys: readonly NodeKey[]; mode?: string }>
  | Readonly<{ kind: 'grid'; table: NodeKey; anchor: NodeKey; focus: NodeKey }>
  | Readonly<{ kind: 'record'; collection: string; ids: readonly string[] }>;
/** Transferable document fragment with open start/end nesting depths for paste and drag. */
export type Slice = Readonly<{
  value: DocumentJSON;
  openStart: number;
  openEnd: number;
}>;
/** A node in a document: its key, which an empty text has none of, its place, and how many positions it takes up. */
export interface PlacedNode {
  readonly key: NodeKey;
  readonly pos: number;
  readonly size: number;
  readonly node: NodeJSON;
  /** The nodes in it. */
  inside(): readonly PlacedNode[];
}
/** Immutable live document tree indexed for position, key, ID, anchor, and record queries. */
export interface Doc {
  size(root?: string): number;
  roots(): readonly string[];
  resolve(at: Point): ReadonlyArray<{
    readonly key: NodeKey;
    readonly start: number;
    readonly index: number;
  }>;
  point(
    path: readonly number[],
    offset: number,
    root?: string,
    assoc?: -1 | 1
  ): Point | null;
  path(at: Point): Readonly<{ path: readonly number[]; offset: number }> | null;
  byId(id: string, root?: string): NodeKey | null;
  node(key: NodeKey): Readonly<{ at: Point; value: NodeJSON }> | null;
  /** All nodes in a range, outer ones first. `next(true)` goes past the nodes inside the last one. */
  nodes(inRange: Span): Iterable<readonly [NodeKey, Point, NodeJSON]>;
  /** The top blocks that a range touches. */
  blocks(inRange: Span): readonly PlacedNode[];
  /** Where the top blocks of a root differ from another document: `from` to `to` there is `start` to `end` here. */
  splices(
    before: Doc,
    root?: string
  ): ReadonlyArray<
    readonly [from: number, to: number, start: number, end: number]
  >;
  slice(range: Span): Slice;
  record(collection: string, id: string): Json | undefined;
  /** All records of a collection by their id. A collection that does not exist has none. */
  records(
    collection: string
  ): Readonly<Record<string, Readonly<Record<string, Json>>>>;
  /** The `meta` of the whole document. */
  meta(): DocumentJSON['meta'];
  anchor(target: Span | Point): Anchor;
  locate(anchor: Anchor): Mapping;
  /** Whether names from somewhere are the ones in this document. `locate` refuses an anchor with other ones. */
  holds(origin: Origin): boolean;
  toJSON(): DocumentJSON;
}
export interface Schema {
  readonly id: string;
  readonly roots: Readonly<{
    primary: string;
    named: Readonly<Record<string, string>>;
  }>;
  readonly nodes: Readonly<
    Record<
      string,
      Readonly<{
        content?: string;
        group?: string;
        inline?: boolean;
        void?: boolean;
        isolating?: boolean;
        allowMarks?: readonly string[];
        defaults?: Readonly<Record<string, Json>>;
      }>
    >
  >;
  readonly marks: Readonly<Record<string, 'value' | 'set'>>;
  readonly rules: readonly Rule[];
  validate(value: DocumentJSON): readonly string[];
}
/** Post-edit normalization rule checking dirty nodes and emitting repair steps. */
export interface Rule {
  readonly id: string;
  readonly type: string;
  /**
   * What the rule reads. A `dirty` rule, the default, only looks at the elements it is given, and does not run without
   * any. A `document` rule looks at the whole document, and runs in every update.
   */
  readonly scope?: 'dirty' | 'document';
  readonly fills?: string;
  readonly builtin?:
    | 'required-child'
    | 'unique-id'
    | 'table-rect'
    | 'list-indent'
    | 'void-empty'
    | 'root-owner';
  readonly params?: Readonly<Record<string, Json>>;
  /** What keeps the elements of a built-in rule with `fills` in order, whoever edits them. `repairGrid` does so for tables. */
  readonly repair?: (type: string, fills: string) => object;
  check(old: Doc, next: Doc, dirty: readonly NodeKey[]): readonly Step[];
}
/** Atomic kernel document mutation step applied inside a transaction. */
export type Step =
  | Readonly<{
      kind: 'replace';
      range: Span;
      insert: Slice;
      fit: 'precise' | 'fit';
    }>
  | Readonly<{ kind: 'move'; range: Span; to: Point }>
  | Readonly<{ kind: 'split' | 'join'; at: Point; depth: number; props: Json }>
  | Readonly<{ kind: 'wrap' | 'unwrap'; range: Span; shell: NodeJSON }>
  | Readonly<{
      kind: 'mark';
      range: Span;
      rem: Readonly<Record<string, Json>>;
      add: Readonly<Record<string, Json>>;
    }>
  | Readonly<{
      kind: 'props';
      at: Point;
      set: Readonly<Record<string, Json>>;
      unset: readonly string[];
    }>
  | Readonly<{
      kind: 'root';
      name: string;
      children: readonly NodeJSON[] | null;
    }>
  | Readonly<{
      kind: 'record';
      collection: string;
      id: string;
      value: Readonly<Record<string, Json>> | null;
    }>
  | Readonly<{ kind: 'meta'; value: Readonly<Record<string, Json>> | null }>
  | Readonly<{ kind: 'selection'; value: Selection | null }>;
/** Committed set of atomic steps, inverses, effects, origin, and tags produced by an edit. */
export interface Change {
  readonly id: string;
  /** Who made it. Empty when it holds edits by more than one writer. */
  readonly actor: string;
  readonly steps: readonly Step[];
  readonly inverse: readonly Step[];
  readonly effects: ReadonlyArray<Readonly<{ key: string; value: Json }>>;
  readonly origin:
    | 'user'
    | 'undo'
    | 'redo'
    | 'remote'
    | 'repair'
    | 'review'
    | 'import';
  readonly tags: readonly string[];
}
/** Durable epoch-bound anchor tracking a document position or range across concurrent edits. */
export type Anchor = Readonly<{
  root?: string;
  epoch: string;
  version: number;
  encoded: string;
}>;
/** Where the names in an anchor are from. The same name is another character in another room. */
export type Origin = Readonly<{ epoch: string; room: string }>;
/** Result of mapping a point, span, or anchor across document changes, including deletions and conflicts. */
export interface Mapping {
  readonly pieces: readonly Span[];
  readonly deleted: ReadonlyArray<
    Readonly<{
      at: Point | null;
      slice: Slice;
      by: readonly string[];
    }>
  >;
  readonly conflicts: ReadonlyArray<
    'root-gone' | 'settled' | 'waiting-move' | 'wrong-session'
  >;
}
/** Commit receipt pairing before/after states, changes, dirty node keys, and position mapping. */
export interface Receipt {
  readonly before: EditorState;
  readonly after: EditorState;
  /** The commit as a whole. One that came from the room has no steps of its own. */
  readonly change: Change;
  /**
   * The edits in this commit, in the order of the room, each as its author made it. An edit from the room counts
   * positions in the document that the room had. Empty when a checkpoint replaced the document.
   */
  readonly changes: readonly Change[];
  /** The elements that this commit changed or added, and all elements around them. */
  readonly dirty: readonly NodeKey[];
  /** Whether elements came, went or moved. */
  readonly reshaped: boolean;
  map(target: Point | Span | Anchor): Mapping;
}
/** Immutable editor snapshot combining version, schema, document, selection, stored marks, and capabilities. */
export interface EditorState {
  readonly version: number;
  readonly schema: Schema;
  readonly doc: Doc;
  readonly selection: Selection | null;
  readonly storedMarks: Readonly<Record<string, Json>>;
  field<T>(slot: CapabilitySlot<T>): T;
}
/** Mutable transaction builder recording steps, commands, marks, and effects before commit. */
export interface Transaction {
  readonly start: EditorState;
  readonly state: EditorState;
  step(edit: Step): void;
  run<I, O>(command: Command<I, O>, input: I): O;
  marks(next: Readonly<Record<string, Json>>): void;
  emit(key: string, value: Json): void;
  refuse(code: string): never;
}
export type Command<I, O> = (tx: Transaction, input: I) => O;
/** Outcome of a kernel update or sync call: committed, unchanged, or refused with blockers. */
export type Result<T> =
  | Readonly<{ status: 'committed'; value: T; receipt: Receipt }>
  | Readonly<{ status: 'unchanged'; value: T }>
  | Readonly<{ status: 'refused'; code: string; blockers: readonly string[] }>;
/** Live document session managing transactions, subscriptions, reconfiguration, and lifecycle. */
export interface DocumentSession {
  readonly id: string;
  readonly epoch: string;
  readonly state: EditorState;
  update<T>(
    run: (tx: Transaction) => T,
    meta?: Readonly<{
      tags?: readonly string[];
      group?: string;
      save?: boolean;
      merge?: boolean;
    }>
  ): Result<T>;
  can(run: (tx: Transaction) => void): boolean;
  subscribe(onCommit: (r: Receipt) => void): () => void;
  reconfigure(program: Program): void;
  detach(): void;
  destroy(): void;
}
/** Compiled kernel program binding schema, capability slots, admission invariants, and commit hooks. */
export interface Program {
  readonly schema: Schema;
  fields(register: <T>(slot: CapabilitySlot<T>) => void): void;
  before(tx: Transaction): void;
  /**
   * Returns why an edit is refused, or null. It runs once for each edit, where the edit is made and in the room. A copy
   * does not ask again about edits that the room has let in.
   */
  admit: (
    start: EditorState,
    next: EditorState,
    change: Change
  ) => string | null;
  after(receipt: Receipt): void;
}
/** Derived state slot maintained incrementally alongside document commits. */
export interface CapabilitySlot<T> {
  readonly key: symbol;
  initial(): T;
  /** Runs for each edit in a commit, with the document after the whole commit. */
  reduce(previous: T, change: Change, doc: Doc): T;
}
/**
 * What an undo or a redo did. Without anything to switch the reason is `empty`, or `dropped` when there were edits and
 * they are gone: the room refused them, or their content was deleted for good. Any other reason is why the document
 * refused the switch.
 */
export type Turn =
  | Readonly<{ ok: true; receipt: Receipt }>
  | Readonly<{
      ok: false;
      reason: 'empty' | 'dropped' | 'session-closed' | (string & {});
      blockers: readonly string[];
    }>;
export interface History {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  boundary(): void;
  /** Takes back the last group and brings back the selection from before it. */
  undo(): Turn;
  redo(): Turn;
  /** Takes back one change, or brings it back. Edits typed in a row are one change, until the document goes into a room. */
  revert(changeId: string): Turn;
  clear(): void;
  save(): string;
  detach(): void;
}
export interface Update {
  readonly version: 1;
  readonly room: string;
  readonly schema: string;
  readonly epoch: string;
  readonly writer: string;
  readonly sequence: number;
  readonly seen: number;
  readonly payload: string;
}
export type Ack =
  | Readonly<{ status: 'applied' | 'duplicate'; order: number }>
  | Readonly<{
      status: 'refused';
      code: string;
      expected?: number;
      blockers: readonly string[];
    }>;
export interface Checkpoint {
  readonly version: 1;
  readonly room: string;
  readonly schema: string;
  readonly epoch: string;
  readonly order: number;
  readonly horizon: number;
  readonly payload: string;
}
export interface Authority {
  readonly order: number;
  readonly doc: Doc;
  submit(
    update: Update,
    authorize: (change: Change, next: Doc) => boolean
  ): Readonly<{ next: Authority; ack: Ack }>;
  since(
    order: number
  ): ReadonlyArray<readonly [number, Update | Checkpoint]> | null;
  /** Takes a checkpoint and moves the horizon to the one before it, unless an edit since then still needs what is older. */
  checkpoint(): Readonly<{ next: Authority; snapshot: Checkpoint }>;
  /** The state as it is now. Nothing changes, so reading it is safe at any time. */
  snapshot(): Checkpoint;
}
/** What one call did to the updates of this writer and of others. */
export interface Received {
  /** Updates of this writer that the room has now. */
  readonly accepted: readonly Update[];
  /** Updates of this writer that are no longer in the document: refused ones, and those that came after them. */
  readonly dropped: readonly Update[];
  /** Updates in the document that do not show, because others deleted their place or did the same before. */
  readonly hidden: readonly Update[];
}
export interface Replica {
  pending(): readonly Update[];
  receive(
    log: ReadonlyArray<readonly [number, Update | Checkpoint]>,
    acks: ReadonlyArray<readonly [number, Ack]>
  ): Result<Received>;
  rejoin(snapshot: Checkpoint): Result<Received>;
  save(): string;
  detach(): void;
}
export interface Grid {
  readonly rows: number;
  readonly columns: number;
  /** Whether each cell takes one place, so its row and its index in the row say where it is. */
  readonly isPlain: boolean;
  cell(
    row: number,
    column: number
  ): Readonly<{
    key: NodeKey;
    row: number;
    column: number;
    rowSpan: number;
    colSpan: number;
  }> | null;
  /** Where a cell is. */
  find(cell: NodeKey): ReturnType<Grid['cell']>;
  merge(first: NodeKey, last: NodeKey): GridPlan;
  split(cell: NodeKey): GridPlan;
  plan(
    axis: 'row' | 'column',
    action: 'insert' | 'delete' | 'move',
    at: number,
    count: number,
    to?: number
  ): GridPlan;
}
export interface GridPlan {
  readonly table: NodeKey;
  readonly topology: string;
  apply(tx: Transaction): void;
}
/** Projection mode selecting base, proposed, or inline review document views from a ledger. */
export type Lens =
  | Readonly<{ kind: 'base' }>
  | Readonly<{ kind: 'proposed' | 'review'; ids?: readonly string[] }>;
export interface Proposal {
  readonly id: string;
  /** Pass this opaque version back when editing or deciding the proposal. */
  readonly revision: number;
  readonly author: string;
  readonly status: 'pending' | 'accepted' | 'rejected' | 'withdrawn';
  readonly needs: readonly string[];
  readonly changes: readonly Change[];
}
/** Concurrent suggestion and tracked-change ledger attached to a document session. */
export interface Ledger {
  proposals(): Iterable<Proposal>;
  /**
   * Whether accepting it, with what it needs, would be refused with `changed` now. Null when it would not, and one of
   * its neighbors is gone or elsewhere, so that a change of structure in another place can make it so.
   */
  isOutdated(id: string): boolean | null;
  propose<T>(
    id: string,
    lens: Lens,
    run: (tx: Transaction) => T,
    expectedRevision?: number
  ): Result<T>;
  project(lens: Lens): Readonly<{
    doc: Doc;
    blocked: ReadonlyMap<string, string>;
    /** What `isOutdated` says about any of the `ids` of the lens. Without them nothing is checked. */
    isOutdated?: boolean | null;
    ranges: Iterable<readonly [string, Mapping]>;
    toBase(target: Span): Mapping;
    fromBase(target: Span): Mapping;
  }>;
  decide(
    expected: ReadonlyArray<readonly [string, number]>,
    action: 'accept' | 'reject' | 'withdraw'
  ): Result<void>;
  save(): string;
  detach(): void;
}
export type OpenSession = (
  program: Program,
  initial: DocumentJSON,
  actor: string,
  selection?: Selection | null
) => DocumentSession;
export type AttachHistory = (
  session: DocumentSession,
  options: Readonly<{ limit: number; saved?: string }>
) => History;
export type OpenAuthority = (
  program: Program,
  room: string,
  seed: DocumentJSON | Checkpoint
) => Authority;
export type ConnectReplica = (
  session: DocumentSession,
  room: string,
  writer: string,
  saved?: string
) => Replica;
export type ReadGrid = (
  doc: Doc,
  table: NodeKey,
  roles: Readonly<{
    row: string;
    cells: readonly string[];
    empty: () => NodeJSON;
  }>
) => Grid;
export type OpenLedger = (session: DocumentSession, saved?: string) => Ledger;
/** Declarative DOM specification describing an element tag, attributes, and child slots. */
export type DOMSpec = Readonly<{
  tag: string;
  attrs?: Readonly<Record<string, string>>;
  children?: ReadonlyArray<DOMSpec | string | 0>;
}>;
/** Something that a block shows besides its content. Places count from the start of that, so no edit around it moves them. */
export type DOMPart =
  /** With `all` it holds the widgets in its range, and the places for a caret, as well as the text. */
  | Readonly<{
      kind: 'mark';
      from: number;
      to: number;
      spec: DOMSpec;
      all?: true;
    }>
  /** Attributes of the block. Classes and styles join those that it has. */
  | Readonly<{ kind: 'node'; class?: string; attrs?: DOMSpec['attrs'] }>
  /**
   * With `block` it stands in front of the block when `at` is 0, and behind it otherwise. Only a top block of the document
   * can have one.
   */
  | Readonly<{ kind: 'widget'; at: number; key: string; block?: true }>
  /** Stands for a part of the text. With `block` it closes the whole block, and blocks with one key are one fold. */
  | Readonly<{
      kind: 'replace';
      from: number;
      to: number;
      key: string;
      atomic?: boolean;
      block?: true;
    }>;
/** The widths of containers that came from a document, keyed by schema. */
export const widths = new WeakMap<object, WeakMap<object, number>>();
type Mark = Extract<Step, { kind: 'mark' }>;
/** A step that leaves every position where it is. */
export type StillStep = Extract<
  Step,
  { kind: 'mark' | 'props' | 'record' | 'root' }
>;
/** What an open update can do in one pass over the document. */
export interface Batch {
  /** Copies and freezes a value for a step. */
  own<T>(value: T): T;
  /** Puts in marks on runs of one root that do not overlap, each frozen and with the step that undoes it. */
  mark(edits: ReadonlyArray<readonly [edit: Mark, inverse: Mark]>): void;
}
export const batches = new WeakMap<Transaction, Batch>();
/** The first number for which a test fails, up to `end`. The test holds for all numbers before it and for none after it. */
export function firstNot(end: number, test: (at: number) => boolean): number {
  let low = 0;
  let high = end;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (test(mid)) low = mid + 1;
    else high = mid;
  }
  return low;
}
export type Ranges = ReadonlyArray<readonly [from: number, to: number]>;
/** Puts ranges in order, and makes one of those that are at most `gap` apart. */
export function mergeRanges(ranges: Ranges, gap = 0): Ranges {
  const out: Array<[from: number, to: number]> = [];
  for (const [from, to] of [...ranges].sort(([a], [b]) => a - b)) {
    const last = out.at(-1);
    if (last && from <= last[1] + gap) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}
/** What is known for a key, or else what `make` finds, which stays known. */
export function recall<K, V>(
  known: Readonly<{
    get: (key: K) => V | undefined;
    set: (key: K, value: V) => unknown;
  }>,
  key: K,
  make: () => NoInfer<V>
): V {
  const was = known.get(key);
  if (was !== undefined) return was;
  const now = make();
  known.set(key, now);
  return now;
}
/** Whether a place is between the two halves of one character. */
export const isMidSurrogatePair = (text: string, offset: number): boolean =>
  offset > 0 && (text.codePointAt(offset - 1) ?? 0) > 0xff_ff;
const LAZY = Symbol('c');
export const markLazyChildren = (
  fn: () => readonly unknown[]
): (() => readonly unknown[]) => {
  (fn as { [LAZY]?: 1 })[LAZY] = 1;
  return fn;
};
export const isLazyChildrenGetter = (
  value: unknown
): value is () => readonly unknown[] =>
  typeof value === 'function' && LAZY in value;

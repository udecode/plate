import { firstNot, recall } from '../../model/types';
import { type Proposals, proposalAt } from './dependencies';
import {
  type Doc,
  type Piece,
  type RootId,
  MAIN,
  elementsIn,
  frameAt,
  isClose,
  isOpen,
  pieceSize,
  rangeError,
  rootOf,
  slicePieces,
  sliceTree,
} from './doc';
import { must } from './loom-helpers';
import {
  type Act,
  type Op,
  type Token,
  type TokenRun,
  idOf,
  joinsOf,
  partsOf,
  refuseOp,
} from './op';
import { Names, Roster, Rows } from './persistent';
import { type Schema, checkContent } from './schema';
import { Sorted, lastUpTo } from './sorted';
import {
  type ElementJSON,
  type NodeJSON,
  type Tree,
  childBy,
  contentOf,
  eachChild,
  elementId,
  isContainer,
  isText,
} from './tree';
import { type Span, UNDONE, Weave } from './weave';

export function checkDoc(schema: Schema, doc: Doc): void {
  const ids = new Set<string>();
  function visit(tree: Tree) {
    eachChild(tree, 0, tree.size, (child) => {
      if (isText(child)) {
        if (
          typeof child.text !== 'string' ||
          Object.keys(child).some(
            (key) =>
              key !== 'text' &&
              !schema.marks['*'] &&
              !Object.hasOwn(schema.marks, key)
          )
        ) {
          refuseOp('malformed', 'Invalid text');
        }
        return;
      }
      const node = child;
      if (
        typeof node.id !== 'string' ||
        ids.has(node.id) ||
        (!schema.types.has('*') && !schema.types.has(node.type)) ||
        (schema.type(node.type).spec.content !== undefined) !==
          isContainer(node)
      ) {
        refuseOp('malformed', 'Invalid element');
      }
      ids.add(node.id);
      if (isContainer(node)) visit(contentOf(node));
    });
  }
  for (const tree of Object.values(doc.roots)) visit(tree);
  try {
    checkContent(schema, doc);
  } catch (error) {
    refuseOp('malformed', String(error));
  }
}
export interface Home {
  readonly root: RootId;
  readonly token: Token;
  /** The element that had the id before. It has it again while the insertion is off. */
  readonly was?: Home | undefined;
}
/** What the document alone would not tell about a settled open or close token. */
export interface Fact {
  /** Its line, where that is not the id of its element. */
  readonly line?: string;
  /** An open that was put around content by an operation of its own. */
  readonly wraps?: true;
  /** A close that only stands in for another one. */
  readonly extra?: true;
  /** The other half of the boundary that each of its claims hides. */
  readonly mates?: Readonly<Record<string, string>>;
  /** What an element was before a repair changed its attributes. */
  readonly born?: Piece;
}
export interface Base {
  readonly order: number;
  /** Facts about settled shells, by writer and number. */
  readonly facts: ReadonlyMap<string, Sorted<Fact>>;
  readonly doc: Doc;
  readonly weaves: Readonly<Record<RootId, Weave>>;
  /** What an edit has put back as something else than it was, by writer and number. */
  readonly told?: ReadonlyMap<string, Sorted<Piece>>;
  /** Everything hidden in them, by root. The next checkpoint can drop it. */
  readonly hidden: Readonly<Record<RootId, readonly TokenRun[]>>;
  readonly proposals: Proposals;
  readonly closed: Names<true>;
  readonly homes: Homes;
}
const BASE = '@';
const baseWriter = (root: RootId): string =>
  root === MAIN ? BASE : `${BASE}${root}`;
/** Elements of a checkpoint by id, deleted ones included, because they can come back. */
export class Homes {
  readonly #first: (id: string) => Home | undefined;
  /** What later checkpoints changed about the first one. Null for an element that is gone. */
  readonly #changed: Names<Home | null>;
  private constructor(
    first: (id: string) => Home | undefined,
    changed: Names<Home | null>
  ) {
    [this.#first, this.#changed] = [first, changed];
  }
  static of(doc: Doc, weaves: Base['weaves']): Homes {
    return new Homes(indexOf(doc, weaves), Names.empty());
  }
  get(id: string): Home | undefined {
    const own = this.#changed.get(id);
    return own === undefined ? this.#first(id) : (own ?? undefined);
  }
  with(changes: Iterable<readonly [id: string, home: Home | null]>): Homes {
    let changed = this.#changed;
    for (const [id, home] of changes) changed = changed.with(id, home);
    return new Homes(this.#first, changed);
  }
}
/** What a base that comes from a store has hidden. */
export const hiddenIn = (weaves: Base['weaves']): Base['hidden'] =>
  Object.fromEntries(
    Object.entries(weaves).map(([root, weave]) => [
      root,
      [...weave.spans.from()].flatMap(
        ({ value: { writer, at, size, shown } }): TokenRun[] =>
          shown ? [] : [[writer, at, size]]
      ),
    ])
  );
function indexOf(doc: Doc, weaves: Base['weaves']) {
  let ids: Map<string, Home> | null = null;
  const all = (): Map<string, Home> => {
    if (ids) return ids;
    ids = new Map();
    for (const root of Object.keys(doc.roots)) {
      const visit = (content: Tree, base: number): void =>
        eachChild(content, 0, content.size, (node, start) => {
          if (isText(node)) return;
          const token = must(must(weaves[root]).tokenAt(base + start));
          must(ids).set(elementId(node), { root, token });
          if (isContainer(node)) visit(contentOf(node), base + start + 1);
        });
      visit(rootOf(doc, root), 0);
      for (const { value } of must(weaves[root]).spans.from()) {
        for (const [id, at] of elementsIn(value.hidden ?? [], value.at)) {
          recall(ids, id, () => ({ root, token: [value.writer, at] as const }));
        }
      }
    }
    return ids;
  };
  return (id: string): Home | undefined => all().get(id);
}
/** Names of the four brackets around the content of a move, by part. */
export type Part = readonly [
  homeStart: number,
  homeEnd: number,
  awayStart: number,
  awayEnd: number,
];
/** An operation in one lineage. */
export interface OpRecord {
  readonly op: Op;
  /** Its place among all operations applied here. */
  readonly order: number;
  readonly on: boolean;
  /** The last operation that turned it on or off, and the place of that one. */
  readonly turned: { readonly id: string; readonly order: number } | null;
  /** Per write: text by others inside the range that the author had not seen. */
  readonly extra: Readonly<Record<number, readonly TokenRun[]>>;
  /** Per move: its brackets, and whether the content is at its new place now. */
  readonly moves: Readonly<
    Record<number, { readonly parts: readonly Part[]; readonly away: boolean }>
  >;
  /** The first operation that its author had not seen and that made a difference to it. */
  readonly news?: number;
}
export interface Line {
  readonly weave: Weave;
  readonly tree: Tree;
  /** Why the root is gone: operations that removed it, and with `+` in front the one that made it and is off. */
  readonly gone: readonly string[];
  /** What keeps it anyway, as `arrival#removal`. The author of one of the two had not seen the other. */
  readonly kept: readonly string[];
  /** Everything that came to show in it, oldest first. Empty for the main root, which nobody can remove. */
  readonly arrivals: Rows<Arrival>;
}
/** An operation that brought content to a root, or with `+` in front one that had taken some away and is off. */
interface Arrival {
  readonly name: string;
  /** The operation that made it show, and the place of that one. */
  readonly by: string;
  readonly order: number;
}
export interface RecordLine {
  readonly first: unknown;
  readonly writes: ReadonlyArray<readonly [op: string, value: unknown]>;
}
export interface Suggested {
  readonly op: Op;
  readonly proposal: string;
  /** Update that brought it, and the operation in that update. */
  readonly order: number;
  readonly by: string;
}
export interface Core {
  readonly schema: Schema;
  readonly doc: Doc;
  readonly base: Base;
  readonly lines: Readonly<Record<RootId, Line>>;
  readonly ops: ReadonlyMap<string, Sorted<OpRecord>>;
  /** Updates of the authority that it contains, and local operations on top of them. */
  readonly order: number;
  /** Operations by order, and those among them with moves. */
  readonly log: Sorted<Op>;
  /** Last retained text mark write. A fully caught-up writer cannot inherit any concurrent marks. */
  readonly lastMark: number;
  readonly moves: Sorted<readonly string[]>;
  readonly proposals: Proposals;
  /** Operations inside proposals, by writer and number, accepted or not. */
  readonly suggested: ReadonlyMap<string, Sorted<Suggested>>;
  /** Elements that operations inserted, and elements that repairs made. */
  readonly inserted: Names<Home>;
  readonly made: Names<Home>;
  readonly records: Names<RecordLine>;
  /** The state at the last checkpoint. The next one settles what happened before it. */
  readonly floor: Core | null;
  /** Moves whose content cannot be where it belongs yet, because it would end up inside itself. */
  readonly stuck: readonly string[];
}
/** The start of a lineage. An illegal document is refused here, because later checks only read what changes. */
export function coreOf(schema: Schema, doc: Doc): Core {
  checkDoc(schema, doc);
  const lines: Record<RootId, Line> = {};
  const weaves: Record<RootId, Weave> = {};
  for (const [root, tree] of Object.entries(doc.roots)) {
    const weave = Weave.of(baseWriter(root), 0, tree.size);
    weaves[root] = weave;
    lines[root] = { weave, tree, gone: [], kept: [], arrivals: Rows.of() };
  }
  return {
    schema,
    doc,
    base: {
      order: 0,
      doc,
      weaves,
      hidden: {},
      proposals: Roster.of(),
      closed: Names.empty(),
      facts: new Map(),
      homes: Homes.of(doc, weaves),
    },
    lines,
    ops: new Map(),
    order: 0,
    log: ordered(),
    lastMark: 0,
    moves: ordered(),
    proposals: Roster.of(),
    suggested: new Map(),
    inserted: Names.empty(),
    made: Names.empty(),
    records: Names.empty(),
    floor: null,
    stuck: [],
  };
}
/** An empty map by order. */
export const ordered = <V>(): Sorted<V> => new Sorted<V>(() => 0);
type Ops = Core['ops'];
/** The operation that wrote a token, or that has this id. */
export const recordAt = <V extends { readonly op: Op }>(
  ops: ReadonlyMap<string, Sorted<V>>,
  [writer, at]: Token
): V | null => {
  const found = ops.get(writer)?.floor(at);
  return found && at < found.key + found.value.op.size ? found.value : null;
};
export const recordOf = (ops: Ops, id: string): OpRecord | null => {
  const [writer, clock] = partsOf(id);
  const found = ops.get(writer)?.get(clock);
  return found?.op.id === id ? found : null;
};
/** A write by the name that spans have for it. */
export function writeOf(ops: Ops, name: string) {
  const [id, index] = name.split('#') as [string, string];
  const record = recordOf(ops, id);
  const act = record?.op.acts[Number(index)];
  return act?.do === 'write'
    ? { record: must(record), act, index: Number(index) }
    : null;
}
/** The operation that a claim or a keep names. `+` in front says that it counts while that one is off. */
export const namedBy = (ops: Ops, name: string): OpRecord | null =>
  recordOf(ops, name.startsWith(UNDONE) ? name.slice(1) : name);
/** The claim that a keep stands against, or null while it does not count. A checkpoint leaves one with no operation. */
function against(ops: Ops, item: string): string | null {
  const [by, claim] = item.split('#') as [string, string];
  const counts = !by || must(namedBy(ops, by)).on !== by.startsWith(UNDONE);
  return counts ? claim : null;
}
type Claimed = Pick<Span, 'gone' | 'kept'>;
/** What the active keeps of a span stand against: the deletions they knew, and an empty name each. */
export const keepsOf = (ops: Ops, { kept }: Pick<Span, 'kept'>): string[] =>
  kept.flatMap((item) => against(ops, item) ?? []);
/** The claims on a span or a root that count: all except those that something keeps it from. */
export const claimsOf = (ops: Ops, { gone, kept }: Claimed) =>
  kept.length
    ? gone.filter((claim) => !kept.some((it) => against(ops, it) === claim))
    : gone;
type Past = Pick<Core, 'base' | 'ops'>;
/** Shorter lists are counted each time. An entry for each edit of a long log costs more than that. */
const LONG = 8;
const pieceEnds = new WeakMap<readonly Piece[], readonly number[]>();
/** Where each piece of an act ends. Acts do not change, so this is counted once. */
function endsOf(pieces: readonly Piece[]): readonly number[] {
  let ends = pieceEnds.get(pieces);
  if (!ends) {
    let end = 0;
    ends = pieces.map((piece) => (end += pieceSize(piece)));
    if (pieces.length > LONG) pieceEnds.set(pieces, ends);
  }
  return ends;
}
/** What a run of tokens was when it was written, or at the checkpoint. */
export function birthOf(
  { base, ops }: Past,
  root: RootId,
  [writer, at, size]: TokenRun
): readonly Piece[] {
  const out: Piece[] = [];
  const told = base.told?.get(writer);
  for (let pos = at; pos < at + size;) {
    const { key = 0, value: piece } = told?.floor(pos) ?? {};
    const until = piece ? key + pieceSize(piece) : 0;
    if (piece && pos < until) {
      const next = Math.min(at + size, until);
      out.push(...slicePieces([piece], pos - key, next - key));
      pos = next;
      continue;
    }
    // A suggested token can be older than the checkpoint, and others may have written on it by then.
    const old = base.weaves[root]?.find(writer, pos);
    const record = old ? null : recordAt(ops, [writer, pos]);
    let end = Math.min(at + size, told?.above(pos)?.key ?? Infinity);
    if (record) {
      const { act, offset } = actAt(record, pos);
      const pieces = contentOfAct(act);
      const ends = endsOf(pieces);
      end = Math.min(end, pos + must(ends.at(-1)) - offset);
      const first = lastUpTo(ends, offset) + 1;
      const last = lastUpTo(ends, offset + end - pos - 1) + 1;
      const from = offset - (ends[first - 1] ?? 0);
      out.push(
        ...slicePieces(pieces.slice(first, last + 1), from, from + end - pos)
      );
    } else {
      const { value, start } = must(old);
      const offset = pos - value.at;
      end = Math.min(end, value.at + value.size);
      const [from, to] = [start + offset, start + offset + end - pos];
      if (value.shown && value.refit) {
        out.push(must(must(factAt({ base, ops }, [writer, pos])).born));
      } else if (value.shown) sliceTree(rootOf(base.doc, root), from, to, out);
      else {
        out.push(
          ...slicePieces(must(value.hidden), offset, offset + end - pos)
        );
      }
    }
    pos = end;
  }
  return out;
}
type Insertion = Extract<Act, { do: 'insert' | 'root' }>;
/** The acts with content of an operation, in the order of their numbers. */
interface Insertions {
  readonly acts: Insertion[];
  /** How much of the operation has been read. The list of its acts can still grow. */
  read: number;
}
const insertions = new WeakMap<readonly Act[], Insertions>();
/** The act that inserted a token, and where the token is in it. */
export function actAt({ op }: Pick<OpRecord, 'op'>, at: number) {
  let known = insertions.get(op.acts);
  if (!known) {
    known = { acts: [], read: 0 };
    if (op.acts.length > LONG) insertions.set(op.acts, known);
  }
  const { acts } = known;
  for (; known.read < op.acts.length; known.read += 1) {
    const act = must(op.acts[known.read]);
    if (contentOfAct(act).length) acts.push(act as Insertion);
  }
  const rest = at - partsOf(op.id)[1];
  const act = acts[firstNot(acts.length, (i) => must(acts[i]).at <= rest) - 1];
  const offset = act ? rest - act.at : -1;
  if (act && offset >= 0 && offset < must(endsOf(contentOfAct(act)).at(-1))) {
    return { act, offset };
  }
  return rangeError(`No act of ${op.id} inserted token ${at}`);
}
export const contentOfAct = (act: Act): readonly Piece[] =>
  act.do === 'insert'
    ? act.pieces
    : (act.do === 'root' && (act.children as readonly NodeJSON[])) || [];
/** The line of a single open or close token. Halves of a split element share one. */
export function lineAt(core: Past, root: RootId, token: Token): string {
  const [writer, at] = token;
  const record = recordAt(core.ops, token);
  if (record) {
    const { act, offset } = actAt(record, at);
    return lineIn(contentOfAct(act), offset);
  }
  const known = factAt(core, token)?.line;
  if (known !== undefined) return known;
  const { value, start } = must(must(core.base.weaves[root]).find(writer, at));
  return value.shown
    ? lineInTree(rootOf(core.base.doc, root), start + at - value.at)
    : lineIn(must(value.hidden), at - value.at);
}
function lineIn(pieces: readonly Piece[], offset: number): string {
  let rest = offset;
  for (const piece of pieces) {
    const size = pieceSize(piece);
    if (rest >= size) {
      rest -= size;
      continue;
    }
    if (isOpen(piece)) return piece.line ?? (piece.open.id as string);
    if (isClose(piece)) return piece.line ?? '';
    const node = piece as ElementJSON;
    return rest === 0 || rest === size - 1
      ? elementId(node)
      : lineInTree(contentOf(node), rest - 1);
  }
  return rangeError('There is no such token');
}
function lineInTree(tree: Tree, pos: number): string {
  const { node, content, index } = frameAt(tree, pos);
  if (index === content.count) return elementId(must(node));
  return elementId(childBy(content, index).node);
}
const factAt = ({ base }: Past, [writer, at]: Token): Fact | undefined =>
  base.facts.get(writer)?.get(at);
type Sources = Past & Pick<Core, 'suggested' | 'schema'>;
/** The operation that wrote a token, also one that only waits in a proposal. */
export const sourceOf = (
  { ops, suggested }: Pick<Core, 'ops' | 'suggested'>,
  token: Token
): Pick<OpRecord, 'op' | 'order'> | null =>
  recordAt(ops, token) ?? proposalAt(suggested, ...token);
/** Whether the last checkpoint hid a token that is still hidden. The next one can drop it, so no edit names it. */
export const isOver = (
  { base }: Pick<Core, 'base'>,
  root: RootId,
  { writer, at, shown }: Span
): boolean =>
  !shown && base.weaves[root]?.find(writer, at)?.value.shown === false;
/** Claims on a token, each with the name of its operation. `+` in front says that the operation is off. */
export const namesOf = (
  core: Pick<Core, 'ops' | 'suggested'>,
  claims: readonly string[],
  token: Token
): readonly string[] =>
  claims.map((claim) =>
    claim === UNDONE ? `${UNDONE}${must(sourceOf(core, token)).op.id}` : claim
  );
/** The other half of a boundary that a claim hides. `+` in front of the claim says that its operation is off. */
export function mateOf(
  core: Sources,
  claim: string,
  token: Token
): string | undefined {
  const undone = claim.startsWith(UNDONE);
  const source = sourceOf(core, partsOf(undone ? claim.slice(1) : claim));
  return source
    ? joinsOf(source.op, !undone).get(idOf(...token))
    : factAt(core, token)?.mates?.[claim];
}
/** Which of some claims on a token hide a boundary, each with the other half of it. */
export const matesOf = (
  core: Sources,
  claims: readonly string[],
  token: Token
) =>
  claims.flatMap((name) => {
    const mate = mateOf(core, name, token);
    return mate ? [[name, mate] as const] : [];
  });
/** Whether a close only stands in for another one: its operation did not open anything with that line. */
export function isExtraAt(core: Sources, token: Token, line: string): boolean {
  const source = sourceOf(core, token);
  if (!source) return factAt(core, token)?.extra === true;
  if (!isClose(pieceAt(source, token[1]).piece)) return false;
  const hasOpen = (piece: Piece) =>
    isOpen(piece) && (piece.line ?? piece.open.id) === line;
  return !source.op.acts.some((act) => contentOfAct(act).some(hasOpen));
}
/** The piece that a token belongs to, and its place among those of the act. */
function pieceAt(source: { readonly op: Op }, at: number) {
  const { act, offset } = actAt(source, at);
  const pieces = contentOfAct(act);
  const index = lastUpTo(endsOf(pieces), offset) + 1;
  return { pieces, index, piece: must(pieces[index]) };
}
/** What the document alone would not tell about a shell with some claims on it. */
export function factOf(
  core: Sources,
  token: Token,
  line: string,
  claims: readonly string[]
): Omit<Fact, 'line' | 'born'> {
  const mates = claims.flatMap((claim) => {
    const mate = mateOf(core, claim, token);
    return mate ? [[claim, mate] as const] : [];
  });
  return {
    ...(wrapsAt(core, token) && { wraps: true }),
    ...(isExtraAt(core, token, line) && { extra: true }),
    ...(mates.length > 0 && { mates: Object.fromEntries(mates) }),
  };
}
/** Whether an open token was put around content that was there before. */
export function wrapsAt(core: Sources, token: Token): boolean {
  const source = sourceOf(core, token);
  if (!source) return factAt(core, token)?.wraps === true;
  const { pieces, index, piece } = pieceAt(source, token[1]);
  if (!isOpen(piece) || piece.line !== undefined) return false;
  if (core.schema.type(piece.open.type as string).textblock) return false;
  let depth = 0;
  for (let i = index; i < pieces.length; i += 1) {
    const next = must(pieces[i]);
    if (isOpen(next)) depth += 1;
    else if (isClose(next) && !(depth -= 1)) return false;
  }
  return true;
}
/** The lone open and close tokens in a run, each with its line. */
export function shellsIn(core: Past, root: RootId, run: TokenRun) {
  let at = run[1];
  return birthOf(core, root, run).flatMap((piece) => {
    const token: Token = [run[0], at];
    at += pieceSize(piece);
    const opens = isOpen(piece);
    if (!opens && !isClose(piece)) return [];
    return [{ token, opens, line: lineAt(core, root, token) }];
  });
}
/** An element that is or was in the document since the checkpoint. */
export function homeOf(
  { inserted, made, base, ops }: Pick<Core, 'inserted' | 'made'> & Past,
  id: string
): Home | undefined {
  let known = inserted.get(id) ?? made.get(id);
  while (known?.was && recordAt(ops, known.token)?.on === false) {
    known = known.was;
  }
  if (known) return known;
  return base.homes.get(id);
}

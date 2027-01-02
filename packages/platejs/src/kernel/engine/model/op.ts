import { recall } from '../../model/types';
import { KernelRefusalError } from './canonical';
import { type Piece, type RootId, boundariesIn, isShell, same } from './doc';
import { labelOf } from './persistent';
import { type NodeJSON, type Props, adopt, deepFreeze } from './tree';

export type Token = readonly [writer: string, at: number];
export type TokenRun = readonly [writer: string, at: number, size: number];
export interface Gap {
  readonly after: Token | null;
  readonly before: Token | null;
}
/** What some tokens were and where, for a document that a checkpoint has dropped them from. */
export interface Lost {
  readonly runs: readonly TokenRun[];
  readonly gap: Gap;
  readonly pieces: readonly Piece[];
}
export type Join = readonly [close: Token, open: Token];
/** The first text that shows on one side of a gap: its next character and its marks. Null where a block ends. */
export type Beside = readonly [token: Token, marks: Props] | null;
export type Sides = readonly [left: Beside, right: Beside];
export type Write =
  | { readonly to: unknown; readonly was?: unknown }
  | { readonly members: Readonly<Record<string, boolean>> }
  | { readonly less: readonly string[] }
  | { readonly more: readonly string[] };
export type Writes = Readonly<Record<string, Write>>;
export type Act =
  | {
      readonly do: 'insert';
      readonly root: RootId;
      readonly gap: Gap;
      readonly at: number;
      readonly pieces: readonly Piece[];
      /** What stood around suggested text when it was suggested. Every copy finds that out itself. */
      readonly sides?: Sides;
    }
  | {
      readonly do: 'delete';
      readonly root: RootId;
      readonly runs: readonly TokenRun[];
      readonly joins?: readonly Join[];
    }
  | {
      readonly do: 'keep';
      readonly root: RootId;
      readonly runs: readonly TokenRun[];
      readonly lost?: readonly Lost[];
    }
  | {
      readonly do: 'write';
      readonly root: RootId;
      readonly runs: readonly TokenRun[];
      readonly writes: Writes;
      readonly node?: true;
    }
  | {
      readonly do: 'move';
      readonly root: RootId;
      readonly units: ReadonlyArray<readonly Token[]>;
      readonly gap: Gap;
    }
  | {
      readonly do: 'record';
      readonly id: string;
      readonly value: unknown;
      /** What a suggestion found in the fields that it changes. */
      readonly was?: Readonly<Record<string, readonly [unknown] | null>>;
    }
  | {
      readonly do: 'root';
      readonly root: RootId;
      readonly at: number;
      readonly children: readonly NodeJSON[] | null;
      /** What showed in the root that a suggestion takes away. */
      readonly held?: readonly TokenRun[];
    }
  | {
      readonly do: 'switch';
      readonly ops: readonly string[];
      readonly on: boolean;
    }
  | {
      readonly do: 'propose';
      readonly proposal: string;
      readonly ops: readonly Op[];
    }
  | {
      readonly do: 'guard';
      readonly root: RootId;
      readonly element: string;
      readonly plan: unknown;
    }
  | {
      readonly do: 'decide';
      readonly proposals: readonly string[];
      readonly verdict: Verdict;
    };
export type Verdict = 'accepted' | 'rejected' | 'withdrawn' | 'pending';
export interface Op {
  readonly id: string;
  readonly size: number;
  readonly seen: number;
  readonly saw?: readonly string[];
  readonly loose?: readonly string[];
  readonly acts: readonly Act[];
}
export type RefusalCode =
  | 'dependents'
  | 'requires'
  | 'decided'
  | 'grown'
  | 'changed'
  | 'missing'
  | 'taken'
  | 'stale-plan'
  | 'expired'
  | 'crowded'
  | 'foreign-suggestion'
  | 'nonterminating-repair'
  | 'malformed';
export class RefusedError extends KernelRefusalError {
  declare readonly code: RefusalCode;
  declare readonly proposals: readonly string[];
  constructor(
    code: RefusalCode,
    message: string = code,
    proposals: readonly string[] = []
  ) {
    super(code, message, proposals.map(labelOf));
    this.proposals = proposals;
    this.code = code;
    this.name = 'RefusedError';
  }
}
export function refuseOp(
  code: RefusalCode,
  message: string = code,
  proposals?: readonly string[]
): never {
  throw new RefusedError(code, message, proposals);
}
export const idOf = (writer: string, at: number): string => `${writer}:${at}`;
/** Other first characters belong to the kernel, and `#` divides the name of an act. */
export const isWriter = (name: string): boolean =>
  // Most names need no table of Unicode, which takes a while to build.
  /^[a-zA-Z\d][^#]*$/.test(name) || /^[\p{L}\p{N}][^#]*$/u.test(name);
/** A writer has a distinct suffix for each tab of a user. */
export function userOf(writer: string): string {
  const at = writer.lastIndexOf('|');
  return at === -1 ? writer : writer.slice(0, at);
}

// Adjacent lookups often resolve the same operation during a fold.
let previous: string;
let token: Token;
export function partsOf(id: string): Token {
  if (id !== previous) {
    const colon = id.lastIndexOf(':');
    token = Object.freeze([id.slice(0, colon), Number(id.slice(colon + 1))]);
    previous = id;
  }
  return token;
}
const OWNED = Symbol('owned');
/** Whether nobody can change an operation any more. */
export const isOwned = (value: unknown): boolean =>
  !!value && typeof value === 'object' && Object.hasOwn(value, OWNED);
/** Notes that an operation consists of parts that nobody can change. */
export function seal(op: Op): Op {
  for (const names of [op.saw, op.loose]) deepFreeze(names);
  return Object.freeze(Object.defineProperty(op, OWNED, { value: true }));
}
/** Takes over an operation: nobody can change it afterwards. */
export const ownOp = (op: Op): Op =>
  isOwned(op) ? op : seal({ ...op, acts: Object.freeze(op.acts.map(ownAct)) });
/**
 * Levels of lists and objects that an operation can put into each other. All work on content is recursive, and this is
 * about a third of what fits the call stack that browsers and Node start with.
 */
export const DEEPEST = 1000;
export const isShallow = (value: unknown, levels = DEEPEST): boolean =>
  !value ||
  typeof value !== 'object' ||
  (levels > 0 &&
    Object.values(value).every((inner) => isShallow(inner, levels - 1)));
export function ownAct(act: Act): Act {
  if (act.do === 'insert') {
    const pieces = Object.freeze(act.pieces.map(ownPiece));
    return Object.freeze({ ...act, gap: deepFreeze(act.gap), pieces });
  }
  if (act.do === 'root' && act.children) {
    return Object.freeze({
      ...act,
      children: Object.freeze(act.children.map(adopt)),
    });
  }
  if (act.do === 'propose') {
    return Object.freeze({ ...act, ops: Object.freeze(act.ops.map(ownOp)) });
  }
  if (act.do === 'keep' && act.lost) {
    const lost = act.lost.map(({ runs, gap, pieces }) =>
      Object.freeze({
        runs: deepFreeze(runs),
        gap: deepFreeze(gap),
        pieces: Object.freeze(pieces.map(ownPiece)),
      })
    );
    return Object.freeze({
      ...act,
      runs: deepFreeze(act.runs),
      lost: Object.freeze(lost),
    });
  }
  return deepFreeze(act);
}
const ownPiece = (piece: Piece): Piece =>
  isShell(piece) ? deepFreeze(piece) : adopt(piece);
/** Adds a token run. Runs that continue each other join. */
export function addRun(out: TokenRun[], run: TokenRun): void {
  const last = out.at(-1);
  if (last && last[0] === run[0] && last[1] + last[2] === run[1]) {
    out[out.length - 1] = [last[0], last[1], last[2] + run[2]];
  } else if (run[2]) out.push(run);
}
type Joins = ReadonlyMap<string, string>;
const joinsBy = new WeakMap<Op, readonly [undone: Joins, done: Joins]>();
/**
 * Boundaries that an operation hides: by its deletions, or when it is undone itself. Each close leads to its open, and
 * each open to its close.
 */
export function joinsOf(op: Op, on: boolean): Joins {
  const both = recall(joinsBy, op, () => {
    const [undone, done] = [
      new Map<string, string>(),
      new Map<string, string>(),
    ];
    const [writer, clock] = partsOf(op.id);
    const join = (map: Map<string, string>, close: Token, open: Token) =>
      map.set(idOf(...close), idOf(...open)).set(idOf(...open), idOf(...close));
    for (const act of op.acts) {
      if (act.do === 'delete') {
        for (const [close, open] of act.joins ?? []) join(done, close, open);
      } else if (act.do === 'insert') {
        for (const [close, open] of boundariesIn(act.pieces)) {
          join(
            undone,
            [writer, clock + act.at + close],
            [writer, clock + act.at + open]
          );
        }
      }
    }
    return [undone, done] as const;
  });
  return both[on ? 1 : 0];
}
/** Folds writes into the first value of one attribute, in the order in which they were made. */
export function foldWrites(first: unknown, writes: readonly Write[]): unknown {
  let value = first ?? null;
  let columns: Set<string> | undefined;
  for (const write of writes) {
    if ('to' in write) value = write.to ?? null;
    else if ('members' in write) {
      const members = new Set<string>(Array.isArray(value) ? value : []);
      for (const [member, present] of Object.entries(write.members)) {
        if (present) members.add(member);
        else members.delete(member);
      }
      value = members.size ? Object.freeze([...members].sort()) : null;
    } else {
      const [names, step] =
        'less' in write ? [write.less, -1] : [write.more, 1];
      for (const name of names) {
        columns ??= new Set();
        if (columns.has(name)) continue;
        columns.add(name);
        const next = (Number(value) || 1) + step;
        value = next > 1 ? next : null;
      }
    }
  }
  return value;
}
/** Text typed at the end of a run that carried the replaced value was meant to follow it, as for a link. */
export const follows = (writes: Writes, text: Props): boolean =>
  Object.entries(writes).some(
    ([name, write]) =>
      'to' in write && write.was != null && same(text[name], write.was)
  );

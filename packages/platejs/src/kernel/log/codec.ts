import type { Piece } from '../engine/model/doc';
import {
  type Act,
  type Op,
  type Token,
  type TokenRun,
  idOf,
  partsOf,
} from '../engine/model/op';
import type { Props } from '../engine/model/tree';
import { BadBytesError, type In, type Out } from './bytes';

/** Names that repeat in every edit. The server appends writers, so an index never changes. */
export class Names {
  readonly list = ['main', '@'];
  private readonly index = new Map([
    ['main', 0],
    ['@', 1],
  ]);
  constructor(more: Iterable<string> = []) {
    for (const name of more) this.add(name);
  }
  get added(): readonly string[] {
    return this.list.slice(2);
  }
  has(name: string) {
    return this.index.has(name);
  }
  /** Returns whether it was new. */
  add(name: string): boolean {
    if (this.index.has(name)) return false;
    this.index.set(name, this.list.length);
    this.list.push(name);
    return true;
  }
  /** 0 is reserved for "nothing", and 1 spells out a name that has no number. */
  write(out: Out, name: string) {
    const index = this.index.get(name);
    if (index === undefined) out.u(1).s(name);
    else out.u(index + 2);
  }
  read(input: In): string {
    const name = this.maybe(input);
    if (name === null) throw new BadBytesError('No name');
    return name;
  }
  maybe(input: In): string | null {
    const index = input.u();
    if (index < 2) return index ? input.s() : null;
    const name = this.list[index - 2];
    if (name === undefined) throw new BadBytesError('Unknown name');
    return name;
  }
}

const INSERT = 0;
const DELETE = 1;
const PROPOSE = 2;
const SWITCH = 3;
const OTHER = 4;

function writeText(out: Out, piece: Piece) {
  const { text, ...marks } = piece as Props;
  const plain = typeof text === 'string';
  const bare = !Object.keys(marks).length;
  out.u(plain ? (bare ? 0 : 1) : 2);
  if (plain) out.s(text);
  if (!plain || !bare) out.json(plain ? marks : piece);
}
function readText(input: In): unknown {
  const shape = input.u();
  if (shape > 2) throw new BadBytesError('Unknown piece');
  if (shape === 2) return input.json();
  const text = input.s();
  return shape ? { ...(input.json() as object), text } : { text };
}
/**
 * Writes an operation without its writer. `near` is an order close to the one it saw. Every reader knows both already.
 */
export function writeOp(out: Out, op: Op, names: Names, near: number) {
  const [, clock] = partsOf(op.id);
  const token = (at: Token | null) => {
    if (!at) {
      out.u(0);
      return;
    }
    names.write(out, at[0]);
    out.z(clock - at[1]);
  };
  const lists = (op.saw ? 1 : 0) + (op.loose ? 2 : 0);
  out
    .u(clock)
    .u(op.size)
    .z(near - op.seen)
    .u(op.acts.length * 4 + lists);
  if (op.saw) out.json(op.saw);
  if (op.loose) out.json(op.loose);
  for (const act of op.acts) {
    if (act.do === 'insert') {
      out.u(INSERT);
      names.write(out, act.root);
      token(act.gap.after);
      token(act.gap.before);
      out.u(act.at).u(act.pieces.length);
      for (const piece of act.pieces) writeText(out, piece);
    } else if (act.do === 'delete') {
      const { do: _, root, runs, ...rest } = act;
      const more = Object.keys(rest).length > 0;
      out.u(DELETE);
      names.write(out, root);
      out.u(runs.length * 2 + (more ? 1 : 0));
      for (const [writer, at, size] of runs) {
        token([writer, at]);
        out.u(size);
      }
      if (more) out.json(rest);
    } else if (act.do === 'propose') {
      // A proposal carries operations of its own, and each one names what it saw.
      out.u(PROPOSE).s(act.proposal).u(act.ops.length);
      for (const inner of act.ops) writeOp(out, inner, names, near);
    } else if (act.do === 'switch') {
      out.u(SWITCH).u(act.ops.length * 2 + (act.on ? 1 : 0));
      for (const id of act.ops) token(partsOf(id));
    } else out.u(OTHER).json(act);
  }
}
/** Reads an operation. Its shape is not checked, so what comes from outside goes through `takeIn` next. */
export function readOp(
  input: In,
  writer: string,
  names: Names,
  near: number
): Op {
  const clock = input.u();
  const token = (): Token | null => {
    const name = names.maybe(input);
    return name === null ? null : [name, clock - input.z()];
  };
  const named = (): Token => {
    const found = token();
    if (!found) throw new BadBytesError('No token');
    return found;
  };
  const size = input.u();
  const seen = near - input.z();
  const head = input.u();
  const saw = head & 1 ? (input.json() as string[]) : undefined;
  const loose = head & 2 ? (input.json() as string[]) : undefined;
  const count = Math.floor(head / 4);
  const acts: Act[] = [];
  for (let i = 0; i < count; i += 1) {
    const kind = input.u();
    if (kind === INSERT) {
      const root = names.read(input);
      const gap = { after: token(), before: token() };
      acts.push({
        do: 'insert',
        root,
        gap,
        at: input.u(),
        pieces: input.list(() => readText(input) as Piece),
      });
    } else if (kind === DELETE) {
      const root = names.read(input);
      const mark = input.u();
      const runs: TokenRun[] = [];
      for (let k = Math.floor(mark / 2); k > 0; k -= 1) {
        runs.push([...named(), input.u()]);
      }
      acts.push({
        ...(mark % 2 ? (input.json() as object) : {}),
        do: 'delete',
        root,
        runs,
      });
    } else if (kind === PROPOSE) {
      const proposal = input.s();
      const ops = input.list(() => readOp(input, writer, names, near));
      acts.push({ do: 'propose', proposal, ops });
    } else if (kind === SWITCH) {
      const mark = input.u();
      const ops: string[] = [];
      for (let k = Math.floor(mark / 2); k > 0; k -= 1) {
        ops.push(idOf(...named()));
      }
      acts.push({ do: 'switch', ops, on: mark % 2 === 1 });
    } else if (kind === OTHER) acts.push(input.json() as Act);
    else throw new BadBytesError('Unknown act');
  }
  return {
    id: idOf(writer, clock),
    size,
    seen,
    ...(saw && { saw }),
    ...(loose && { loose }),
    acts,
  };
}

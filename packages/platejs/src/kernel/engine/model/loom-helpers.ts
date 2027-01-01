import type { Core, OpRecord, Suggested } from './core';
import {
  type Frame,
  type Piece,
  type Pos,
  type RootId,
  isClose,
  isOpen,
  isTextPiece,
  same,
} from './doc';
import { type Edit, dip } from './edit';
import type { Item } from './mend';
import type { Act, Token, Write } from './op';
import type { NameFiller, Schema } from './schema';
import type { Sorted } from './sorted';
import { childAt, childBy } from './tree';
import type { Span, Weave } from './weave';

export type ActOf<K extends Act['do']> = Extract<Act, { do: K }>;
export type Range = readonly [from: Pos, to: Pos];
export interface Run {
  readonly schema: Schema;
  readonly base: Core['base'];
  readonly floor: Core['floor'];
  readonly ops: Core['ops'];
  readonly moves: Sorted<readonly string[]>;
  readonly id: string;
  readonly seen: number;
  readonly suggested: Core['suggested'];
  suggestionAt(token: Token): Suggested | null;
  saw(suggested: Suggested): boolean;
  waits(suggested: Suggested): boolean;
  isNews(name: string, order: number): boolean;
  hasChanged(record: OpRecord): boolean;
  save(record: OpRecord): void;
  readonly inserted: Core['inserted'];
}
export interface Repair {
  owns(root: RootId, edits: readonly Edit[]): boolean;
  apply(root: RootId, edits: readonly Edit[]): void;
  readonly name: NameFiller;
}
/** What both moves and repairs need of the root that an edit is in. */
export interface LoomHost {
  readonly run: Run;
  readonly root: RootId;
  readonly schema: Schema;
  readonly weave: Weave;
  readonly dirty: Set<number>;
  readonly moved: Set<number>;
  readonly rewritten: Set<number>;
  readonly cut: Set<number>;
  isPast(stroke: Stroke): boolean;
}
export const MAX_PASSES = 32;
export const WIDE = 64;
export type Lead = 'text' | 'whole' | 'open' | 'close' | 'break';
/** Whether hidden content is only text. */
export const hidesText = ({ hidden }: Pick<Span, 'hidden'>): boolean =>
  !hidden || hidden.every(isTextPiece);
export const isInline = (schema: Schema, piece: Piece): boolean =>
  isTextPiece(piece) ||
  (!isOpen(piece) &&
    !isClose(piece) &&
    schema.types.get(piece.type as string)?.spec.inline === true);
export function leadOf(schema: Schema, pieces: readonly Piece[]): Lead {
  if (pieces[0] && isInline(schema, pieces[0])) return 'text';
  const [net, low] = dip(pieces);
  if (net) return net > 0 ? 'open' : 'close';
  return low < 0 ? 'break' : 'whole';
}
export const lineOf = (piece: Piece): string | undefined =>
  isOpen(piece)
    ? (piece.line ?? (piece.open.id as string))
    : isClose(piece)
      ? piece.line
      : undefined;
export interface Window {
  readonly frame: Frame;
  readonly path: readonly Frame[];
  readonly from: Pos;
  to: Pos;
}
export function widened({ frame, from, to }: Window): Range {
  const { content, start } = frame;
  if (!content.count) return [start, start];
  const first = childAt(content, from - start).index;
  const last = childAt(content, Math.max(from, to - 1) - start).index;
  const more = last - first + 1;
  const end = last + more + 1;
  return [
    start + childBy(content, Math.max(0, first - more)).start,
    start + (end < content.count ? childBy(content, end).start : content.size),
  ];
}
export class Calm {
  #run: { from: Pos; to: Pos; writer: string; next: number } | null = null;
  readonly #list: (from: Pos, to: Pos) => void;
  constructor(list: (from: Pos, to: Pos) => void) {
    this.#list = list;
  }
  add({ writer, at, size }: Span, [from, to]: Range, isText: boolean): void {
    const run = this.#run;
    const follows = run?.writer === writer && run.next === at;
    if (!run || run.to !== from || !(follows || isText)) {
      this.end();
      this.#run = { from, to, writer, next: at + size };
      return;
    }
    run.to = to;
    if (follows) run.next += size;
  }
  end(): void {
    if (this.#run) this.#list(this.#run.from, this.#run.to);
    this.#run = null;
  }
}
export type Shown = Pick<Item, 'on' | 'by' | 'blind' | 'was' | 'news'>;
export interface Stroke extends Span {
  readonly act?: Act;
}
export interface MoveName {
  readonly id: string;
  readonly index: number;
}
export interface Put {
  readonly pos: Pos;
  readonly parts: Array<{
    readonly pieces: readonly Piece[] | null;
    readonly from: Pos | null;
    to: Pos;
  }>;
}
export interface Walls {
  readonly below: Map<number, boolean>;
  readonly above: Map<number, boolean>;
}
export const partnerOf = (bracket: number): number => bracket ^ 1;
/** The bracket where a moved part stood, from the one at the same end of the place where it arrived. */
export const homeAt = (arrival: number): number =>
  arrival % 2 ? arrival + 1 : arrival + 3;
export const overlap = (
  some: readonly Range[],
  others: readonly Range[]
): boolean =>
  some.some(([low, high]) =>
    others.some(([from, to]) => low < to && from < high)
  );
export function must<T>(value: T | null | undefined): T {
  return value as T;
}

export function mergeMembers(
  initial: unknown,
  writes: ReadonlyArray<{ write: Write }>
) {
  const members = new Map<string, unknown>();
  const entries = (items: unknown) =>
    new Map<string, unknown>(
      (Array.isArray(items) ? items : []).map((entry) => [
        entry?.change ?? entry?.id ?? JSON.stringify(entry),
        entry,
      ])
    );
  for (const [id, entry] of entries(initial)) members.set(id, entry);
  for (const { write } of writes) {
    if (!('to' in write)) continue;
    const previous = entries(write.was);
    const next = entries(write.to);
    for (const id of previous.keys()) {
      if (!next.has(id)) members.delete(id);
    }
    for (const [id, entry] of next) {
      if (
        !previous.has(id) ||
        JSON.stringify(previous.get(id)) !== JSON.stringify(entry)
      ) {
        members.set(id, entry);
      }
    }
  }
  return members.size ? [...members.values()] : null;
}
/** Whether some content reads the same, whatever is known about its lone shells. */
export function reads(a: readonly Piece[], b: readonly Piece[]): boolean {
  const [was, is] = [a, b].map((pieces) =>
    pieces.map((piece) =>
      isOpen(piece) ? piece.open : isClose(piece) || piece
    )
  );
  return same(was, is);
}

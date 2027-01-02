// What lies over the text of a line, cut into pieces that have the same over all of their letters.
import type { DOMPart } from './types';

type Beside = Extract<DOMPart, { kind: 'node' | 'widget' }>;
type Part = Exclude<DOMPart, Beside>;
/** A color over text, which needs no element. */
type Light = Readonly<{ kind: 'highlight'; from: number; to: number }>;
export type Over<P = Part> = Readonly<{
  part: P;
  rank: number;
  from: number;
  to: number;
}>;
/**
 * What a row shows over its text. It is sorted once, and the texts of a row are drawn in order, so a piece of text looks
 * only at what is over it.
 */
export class Overs<P extends Part | Light = Part> {
  /** The marks that hold what is no text as well. */
  readonly all: Array<Over<P>> = [];
  readonly widgets = new Map<number, string[]>();
  /** Taken from the end as the text goes on. */
  readonly #cuts: number[] = [];
  readonly #rest: Array<Over<P>> = [];
  #open: ReadonlyArray<Over<P>> = [];
  constructor(parts: ReadonlyArray<P | Beside> = [], base = 0) {
    for (const [rank, part] of parts.entries()) {
      if (part.kind === 'widget') {
        if (part.block) continue;
        const at = part.at + base;
        this.#cuts.push(at);
        this.widgets.set(at, [...(this.widgets.get(at) ?? []), part.key]);
      } else if (part.kind !== 'node') {
        const over = {
          part,
          rank,
          from: part.from + base,
          to: part.to + base,
        };
        // An empty line has no letters for it.
        if (part.kind === 'mark' && part.all) this.all.push(over);
        if (!(part.from < part.to)) continue;
        this.#cuts.push(over.from, over.to);
        this.#rest.push(over);
      }
    }
    this.#cuts.sort((a, b) => b - a);
    this.#rest.sort((a, b) => b.from - a.from);
  }
  /** The pieces of a text, with what is over each. The first source is outermost, wherever its marks start. */
  *pieces(start: number, end: number) {
    const [cuts, rest] = [this.#cuts, this.#rest];
    for (let from = start, to = end; from < end; from = to) {
      while ((cuts.at(-1) ?? end) <= from) cuts.pop();
      to = Math.min(cuts.at(-1) ?? end, end);
      const at = from;
      const open = [...this.#open];
      for (let d = rest.at(-1); d && d.from <= at; d = rest.at(-1)) {
        open.push(d);
        rest.pop();
      }
      this.#open = open
        .filter((d) => d.to > at)
        .sort((a, b) => a.rank - b.rank);
      yield [from, to, this.#open] as const;
    }
  }
}

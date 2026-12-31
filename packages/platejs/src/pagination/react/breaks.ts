// Finds what each page boundary moves: a block, the blocks in the cells of a table row, or text from one place on.
import type { Anchor, EditorState, NodeKey } from '../../core';
import { sameJson } from '../../core/json';
import type { Part } from '../compose';
import { type Book, exact, gridOf, sameItems, TINY } from './book';
import { marginOf, type Place } from './measure';
import type { Known } from './rows';

/** What a boundary moves: a block, or the text of it from one place on. */
export interface Cut {
  readonly key: NodeKey;
  readonly space: number;
  /** Where the text starts. Null until the line is on the page: the block has the space below it then. */
  readonly at?: Anchor | null;
  /** The cell of a table row that pages cut. */
  readonly cell?: NodeKey;
  /** The margin that a whole block has there anyway. */
  readonly margin: number;
  /** The text starts inside of a word. */
  readonly joined?: boolean;
}
/** A page boundary in a row on the page. */
export interface Break {
  /** Its name on the page. A page number would change with each new page before it, and all rows after that with it. */
  readonly id: number;
  readonly page: number;
  readonly row: NodeKey;
  /** Space from the end of the text before to the first line of the page. Pages with notes only can lie in it. */
  readonly space: number;
  readonly cuts: readonly Cut[];
  readonly unit: number;
  readonly part?: Part | undefined;
  /** Lines of each cell on the pages before the last one, when that has a part of the same row. */
  readonly more?: readonly number[] | undefined;
  /** The row of a table that the page starts with, and the cells of it or of one that pages cut. */
  readonly tr?: NodeKey | undefined;
  readonly cells: readonly NodeKey[];
  /** It was made before the row was on the page. */
  readonly isOpen: boolean;
  /** What was known of the row then. */
  readonly known: Known | undefined;
}

export class Breaks {
  /** Boundaries in the rows on the page, by page. */
  all: ReadonlyMap<number, Break> = new Map();
  /** What the boundaries were found in. As long as it holds there is nothing to do again. */
  #from: readonly unknown[] = [];
  #ids = 0;
  /** Boundaries of rows that were on the page before. */
  readonly #found = new Map<NodeKey, readonly Break[]>();
  readonly #book: Book;
  constructor(book: Book) {
    this.#book = book;
  }
  clear() {
    this.#found.clear();
    this.all = new Map();
  }
  in(key: NodeKey): readonly Break[] {
    const book = this.#book;
    const i = book.rows.at(key);
    const at = i === undefined ? 0 : book.laidAt(i);
    if (book.laid[at] !== key) return [];
    return book.startsIn(at).flatMap((page) => {
      const found = this.all.get(page);
      return found?.row === key ? found : [];
    });
  }
  /**
   * Finds the boundaries in the rows on the page. A new one inside of a word marks its row, since the pages can have
   * been made before the row was there or read this way.
   */
  place(state: EditorState) {
    const book = this.#book;
    const { rows, laid, pages, layout } = book;
    const from = [layout, rows.version, ...book.here.flat()];
    if (sameItems(from, this.#from)) return;
    const next = new Map<number, Break>();
    for (let page = 1; page < pages.length; page += 1) {
      const { block } = pages[page].start;
      if (!layout.isText(page) || !book.isHere(block)) continue;
      const key = laid[block];
      const now = this.find(state, page, key);
      next.set(page, now);
      if (this.all.get(page) === now) continue;
      if (now.cuts.some(({ joined }) => joined)) rows.mark(block);
      this.#found.set(key, [
        ...(this.#found.get(key) ?? []).filter(
          (b) => b.page !== page && pages[b.page]?.start.block === block
        ),
        now,
      ]);
    }
    const found = [...next.values()];
    if (!sameItems(found, [...this.all.values()])) this.all = next;
    this.#from = found.some(({ isOpen }) => isOpen) ? [] : from;
  }
  /** The boundary that a page starts with. */
  find(state: EditorState, page: number, row: NodeKey, isDrawn = true): Break {
    const book = this.#book;
    const { block, unit, part } = book.pages[page].start;
    const known = book.rows.known.get(row);
    const space = exact(book.layout.spaces[page]);
    const own = this.all.get(page);
    const el = isDrawn ? book.elementOf(row) : null;
    // Lines of a cut table row that lie above the page before.
    const { start } = book.pages[book.textBefore(page)];
    const more =
      part && start.block === block && start.unit === unit
        ? start.part?.from
        : undefined;
    const fits = (b?: Break) =>
      b?.row === row &&
      b.unit === unit &&
      sameJson([b.part, b.more], [part, more]);
    const was = fits(own) ? own : this.#found.get(row)?.find(fits);
    if (was && (!was.isOpen || !el) && was.known === known) {
      const by = space - was.space;
      if (was.page === page && Math.abs(by) < TINY) return was;
      return {
        ...was,
        page,
        space,
        cuts:
          Math.abs(by) < TINY
            ? was.cuts
            : was.cuts.map((cut) => ({ ...cut, space: cut.space + by })),
      };
    }
    const id = was?.id ?? (this.#ids += 1);
    const made = { id, page, row, unit, part, more, space, known };
    return this.#cuts(state, made, el);
  }
  /** What a page boundary moves. */
  #cuts(
    state: EditorState,
    start: Omit<Break, 'cuts' | 'cells' | 'isOpen' | 'tr'>,
    el: HTMLElement | null
  ): Break {
    const { row, unit, part, more, space, known } = start;
    const made = (
      cuts: readonly Cut[],
      cells: readonly NodeKey[] = [],
      tr?: NodeKey
    ): Break => ({
      ...start,
      cuts,
      cells,
      isOpen: !el,
      tr,
    });
    /** The whole block that starts there, with its marker and its frame. */
    const whole = (key: NodeKey, by: number): Cut => ({
      key,
      space: exact(by),
      margin: el ? this.#above(key) : 0,
    });
    const line = (
      place: Place,
      from: Element | null,
      by: number
    ): Cut | null => {
      if (place.block) return whole(place.block, by);
      const { key } = place;
      const cut = { key, space: exact(by), at: null, margin: 0 };
      if (!from) return cut;
      const run = this.#book.startOf(state, from, place);
      return run && { ...cut, ...run };
    };
    const { units = [], places = [], rows = [] } = known ?? {};
    const [place] = places[unit] ?? [];
    const tr =
      (unit || part) && (part || !place?.block) ? rows[unit] : undefined;
    if (known && tr?.cells && part) {
      const { cells = [] } = units[unit];
      const cuts: Cut[] = [];
      for (const [c, n] of part.from.entries()) {
        const at = cells[c][n];
        const td = at && this.#book.elementOf(tr.keys[c]);
        if (!at || (el && !td)) continue;
        const found = line(
          tr.cells[c][n],
          td ?? null,
          part.above + space - (at.top - cells[c][more ? more[c] : 0].top)
        );
        if (found) cuts.push({ ...found, cell: tr.keys[c] });
      }
      return made(cuts, tr.keys);
    }
    if (tr) {
      return made(
        places[unit].map(({ key }) => whole(key, space)),
        tr.keys,
        tr.key
      );
    }
    const found = unit && place ? line(place, el, space) : null;
    return made([found ?? { key: row, space, margin: 0 }]);
  }
  /** Space above a block, without what a boundary adds to it now. */
  #above(key: NodeKey) {
    const el = this.#book.elementOf(key);
    const prev = el?.previousElementSibling;
    if (!el) return 0;
    const added = Number(el.dataset.pageSpace ?? 0);
    if (prev) {
      const { ruler } = this.#book;
      return ruler.box(el).top - ruler.box(prev).bottom - added;
    }
    const own = marginOf(el, 'Top');
    return Math.max(0, Math.floor(own * gridOf() + 0.1) / gridOf() - added);
  }
}

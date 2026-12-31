// Answers where pages, blocks and places in the text lie, for what is drawn around the text and for apps.
import {
  type EditorState,
  type NodeKey,
  type Point,
  widthOf,
} from '../../core';
import { required } from '../../dom/layout';
import type { PageRect } from '../page-settings';
import { type Book, posOf } from './book';
import type { Breaks } from './breaks';
import type { Looks } from './looks';

/** How far a place is from an interval. */
export const off = (at: number, from: number, to: number) =>
  Math.max(from - at, at - to, 0);

export class Places {
  readonly #book: Book;
  readonly #breaks: Breaks;
  readonly #looks: Looks;
  constructor(book: Book, breaks: Breaks, looks: Looks) {
    this.#book = book;
    this.#breaks = breaks;
    this.#looks = looks;
  }
  /** Where text can be on a page, above its notes, from the top left of the desk. */
  bodyOf(frame: number): PageRect {
    const { layout, pages } = this.#book;
    const { margin } = layout.sheetOf();
    const { left, width } = layout.column(pages[frame]?.section);
    return {
      left: margin.left + left + layout.offset(frame).x,
      top: margin.top + layout.topOf(frame),
      width,
      height: layout.talls[frame] - layout.noted(frame),
    };
  }
  /** How much larger than the document the desk is drawn, by a transform or by `zoom`. */
  get zoom() {
    this.#book.ruler.begin();
    return this.#book.ruler.scale;
  }
  /** A box on the desk as it lies on the screen. */
  onScreen({ left, top, width, height }: PageRect) {
    const { zoom } = this;
    const { layout, mounted, ruler } = this.#book;
    const { margin } = layout.sheetOf();
    const x = ruler.left + (left - margin.left) * zoom;
    const y =
      mounted.host.getBoundingClientRect().top + (top - margin.top) * zoom;
    return {
      left: x,
      top: y,
      right: x + width * zoom,
      bottom: y + height * zoom,
    };
  }
  /** Where text can be on the page of a place, on the screen. */
  screenOf(at: Point) {
    return this.onScreen(this.bodyOf(this.frameAt(at)));
  }
  /**
   * The rows that are drawn near a point on the screen, the area of the page that holds them, and the side of the point
   * where the flow has it.
   */
  textAt(x: number, y: number) {
    const { layout, rows, pages, mounted, ruler } = this.#book;
    const { zoom } = this;
    const { left } = ruler;
    const { top } = mounted.host.getBoundingClientRect();
    if (!pages.length) return null;
    const height = (y - top) / zoom + layout.sheetOf().margin.top;
    const [low, high] = layout.sheetsIn(height, height);
    // The space between two sheets belongs to the nearer one.
    const near = layout.sheets.slice(Math.max(0, low - 2), high + 3);
    const { last: until } = required(near.at(-1));
    const areas = [];
    for (let frame = near[0].first; frame <= until; frame += 1) {
      const area = this.onScreen({
        ...this.bodyOf(frame),
        height: layout.talls[frame],
      });
      const far = Math.hypot(
        off(x, area.left, area.right),
        off(y, area.top, area.bottom)
      );
      areas.push({ frame, far, ...area });
    }
    const area = areas.reduce((a, b) => (b.far < a.far ? b : a));
    const { start, notes } = pages[area.frame];
    const last = pages[area.frame + 1]?.start.block ?? rows.order.length - 1;
    const keys = [
      ...rows.order.slice(start.block, last + 1),
      ...notes.flatMap(({ id }) => rows.notes.get(id) ?? []),
    ];
    return {
      ...area,
      x: (x - left) / zoom - layout.offset(area.frame).x,
      rows: keys.flatMap((key) => this.#book.elementOf(key) ?? []),
    };
  }
  /** The first and the last page of a block. A note is on the pages that show it. */
  pagesOfBlock(key: NodeKey): readonly [number, number] {
    const { layout } = this.#book;
    const [first, last] = this.#framesOf(key);
    return [layout.sheetNo(first), layout.sheetNo(last)];
  }
  /** The page of a place in the text. */
  pageAt(at: Point): number {
    return this.#book.layout.sheetNo(this.frameAt(at));
  }
  /** The first and the last column that a row is on. */
  #framesOf(key: NodeKey): readonly [number, number] {
    const { rows, layout, pages } = this.#book;
    const at = this.#book.laidAt(rows.at(key) ?? 0);
    const note = rows.ids.get(key);
    const on = rows.held.has(key)
      ? [...pages.keys()].filter((f) =>
          pages[f].notes.some(({ id }) => id === note)
        )
      : [layout.homes[at], layout.lasts[at]];
    return [on[0] ?? 0, on.at(-1) ?? 0];
  }
  /** The column of a place in the text, counted over all pages. */
  frameAt(at: Point): number {
    const { state, rows } = this.#book;
    const row = rows.around(at);
    if (!state || !row) return 0;
    const [page] = this.#framesOf(row);
    if (rows.held.has(row)) {
      return this.#looks.notes.pageAt(state, row, at.pos, page);
    }
    return this.#breaks
      .in(row)
      .reduce(
        (found, each) =>
          at.pos >= this.#startOf(state, at, each) ? each.page : found,
        page
      );
  }
  /** Where a page starts in the text around a place. */
  #startOf(
    state: EditorState,
    at: Point,
    { row, part, unit, cells, cuts, tr }: ReturnType<Breaks['in']>[number]
  ) {
    const { doc } = state;
    const startOf = (key: NodeKey) => doc.node(key)?.at.pos ?? 1 / 0;
    const holds = (key: NodeKey | undefined) => {
      const node = key && doc.node(key);
      return (
        !!node &&
        at.pos >= node.at.pos &&
        at.pos < node.at.pos + widthOf(state, node.value)
      );
    };
    // Cells of a cut table row lie beside each other, so only the cut in the same cell counts.
    const own =
      part && cells.length
        ? this.#book.rows.known.get(row)?.rows[unit]?.key
        : undefined;
    if (own && !holds(own)) return startOf(own);
    const cut = own ? cuts.find(({ cell }) => holds(cell)) : cuts[0];
    if (!cut) return 1 / 0;
    return cut.at ? (posOf(state, cut.at) ?? 1 / 0) : startOf(tr ?? cut.key);
  }
}

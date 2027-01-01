// The pages of a view as they were made last, and the rows that they were made of. What finds, draws and shows them
// reads all of that here.
import {
  type Anchor,
  type EditorState,
  type NodeJSON,
  type NodeKey,
  point,
} from '../../core';
import type { MountedHost } from '../../core/mounted';
import { compose, dirtyPage, type Page } from '../compose';
import { Layout, type LayoutOptions, NOTE_GAP, RULE } from './layout';
import { type Place, Ruler } from './measure';
import { type RowOptions, Rows } from './rows';

export interface PagedOptions extends RowOptions, LayoutOptions {}

/** Less than any browser can draw. */
export const TINY = 0.008;
let grid = 0;
/** The smallest length that a browser draws, as parts of a pixel. */
export const gridOf = () =>
  (grid ||= CSS.supports('-moz-appearance', 'none') ? 60 : 64);
/** A length that the browser draws as it is, so that nothing adds up over hundreds of pages. */
export const exact = (n: number) => Math.round(n * gridOf()) / gridOf();
/** An array of any kind. */
type Items = ArrayLike<unknown> & {
  every(isOne: (value: unknown, i: number) => boolean): boolean;
};
/** Where an anchor is now. Undefined when an edit took it away. */
export const posOf = ({ doc }: EditorState, at: Anchor) =>
  doc.locate(at).pieces[0]?.anchor.pos;
export const sameItems = (a: Items = [], b: Items = []) =>
  a === b || (a.length === b.length && a.every((v, i) => v === b[i]));
/** Whether two blocks have the same margins above, as far as the document says. */
export const isLike = (a: NodeJSON, b: NodeJSON): boolean =>
  a === b ||
  (a.text !== undefined && b.text !== undefined) ||
  (Object.keys({ ...a, ...b }).every(
    (name) => name === 'children' || a[name] === b[name]
  ) &&
    (!a.children?.[0] ||
      !b.children?.[0] ||
      isLike(a.children[0], b.children[0])));

export class Book {
  pages: readonly Page[] = [];
  layout: Layout;
  /** The rows that the pages were made of. Until the next pages, an edit can have moved some. */
  laid: readonly NodeKey[] = [];
  /** The document that is drawn. */
  state: EditorState | null = null;
  /** The rows on the page, as runs from one up to another. */
  here: ReadonlyArray<readonly [from: number, to: number]> = [];
  /** The view keeps only some of its rows on the page. */
  isVirtual = false;
  readonly #starts = new WeakMap<Place, ReturnType<Ruler['first']>>();
  readonly rows: Rows;
  readonly ruler: Ruler;
  readonly mounted: MountedHost<HTMLElement>;
  options: PagedOptions;
  constructor(mounted: MountedHost<HTMLElement>, options: PagedOptions) {
    this.mounted = mounted;
    this.options = options;
    this.rows = new Rows(mounted.root, options, (section) =>
      this.layout.roomOf(section)
    );
    this.layout = this.#lay([]);
    this.ruler = new Ruler(mounted, options.cites);
  }
  #lay(pages: readonly Page[]) {
    const { rows } = this;
    const { order } = rows;
    return new Layout(
      pages,
      {
        count: order.length,
        sections: Math.max(0, ...rows.sections.slice(-1)) + 1,
        block: rows.block,
        isHeld: (i) => rows.held.has(order[i]),
      },
      this.options
    );
  }
  /** Puts the same pages where the options want them now. */
  arrange(options: PagedOptions) {
    this.options = options;
    this.layout = this.#lay(this.pages);
  }
  /** Lines wrap somewhere else now, so there are no pages until rows are read again. */
  clear() {
    this.rows.forget();
    this.pages = [];
    this.layout = this.#lay([]);
  }
  /** Makes pages again where rows changed. */
  make({ first, last, moved }: NonNullable<ReturnType<Rows['take']>>) {
    const { rows, layout, pages } = this;
    this.pages = compose(
      {
        count: rows.order.length,
        at: rows.block,
        room: (_, section) => layout.roomOf(section),
        joins: this.#joins,
        rule: RULE,
        gap: NOTE_GAP,
      },
      pages,
      pages.length ? dirtyPage(pages, first) : 0,
      last,
      moved
    );
    this.laid = rows.order;
    this.layout = this.#lay(this.pages);
  }
  /** Where the text of a line starts, and whether that is inside of a word. */
  startOf(state: EditorState, el: Element, place: Place) {
    let start = this.#starts.get(place);
    if (start === undefined) {
      start = this.ruler.first(state, el, place);
      this.#starts.set(place, start);
    }
    return start;
  }
  /** Whether a line starts inside of a word. Nothing tells that of a row that is not on the page. */
  readonly #joins = (i: number, unit: number, cell = -1, line = 0) => {
    const { state } = this;
    const key = this.rows.order[i];
    const { places, rows } = this.rows.known.get(key) ?? {};
    const tr = rows?.[unit];
    const place = tr ? tr.cells?.[cell]?.[line] : places?.[unit]?.[0];
    const el = place && this.elementOf(tr?.keys[cell] ?? key);
    return !!(state && el && this.startOf(state, el, place)?.joined);
  };
  *indexes() {
    for (const [from, to] of this.here) {
      for (let i = from; i < to; i += 1) yield i;
    }
  }
  isHere(i = -1): i is number {
    return this.here.some(([from, to]) => i >= from && i < to);
  }
  elementOf(key: NodeKey) {
    return this.mounted.view.elementOf(key);
  }
  /** What a node reads, to tell the ones apart that an edit leaves alone. */
  valueOf(state: EditorState, key: NodeKey) {
    return this.rows.values.get(key) ?? state.doc.node(key)?.value;
  }
  /** Where a row was when the pages were made. A new one counts as the one before it. */
  laidAt(i: number): number {
    const { laid, rows } = this;
    const { order } = rows;
    if (laid === order || i <= 0 || laid[i] === order[i]) return i;
    const was = i + laid.length - order.length;
    if (laid[was] === order[i]) return was;
    const at = laid.indexOf(order[i]);
    if (at !== -1) return at;
    return this.laidAt(Math.max(0, rows.priorTo(i)));
  }
  /** Pages that start with a row or inside of it. */
  startsIn(i: number) {
    const { layout } = this;
    const home = layout.isStart(i) ? [layout.homes[i]] : [];
    return [...home, ...layout.framesOf(i)];
  }
  /** The last page before one that has text. */
  textBefore(page: number) {
    let before = page - 1;
    while (before > 0 && !this.layout.isText(before)) before -= 1;
    return before;
  }
  /** Blocks around a place inside of a node, from the row to the node. */
  pathOf(state: EditorState, key: NodeKey) {
    const at = state.doc.node(key)?.at;
    return at
      ? state.doc.resolve(point(at.pos + 1, at.root)).map((node) => node.key)
      : [];
  }
}

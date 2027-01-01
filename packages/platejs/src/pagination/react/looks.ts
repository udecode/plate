// What the rows on the page are drawn with: decorations that move text and blocks to their pages. A row keeps the same
// ones until something that they were made from changes.
import {
  type DOMPart,
  type EditorState,
  facet,
  type NodeJSON,
  type NodeKey,
  componentFacet,
  span,
  widthOf,
} from '../../core';
import { sameJson } from '../../core/json';
import { required } from '../../dom/layout';
import type { Page } from '../compose';
import { type Book, exact, isLike, posOf, sameItems } from './book';
import type { Break, Breaks, Cut } from './breaks';
import { isText, marginOf, nextRow, NOWHERE, type Offset } from './measure';
import { addTo, Notes, type RowPart, type Runs } from './notes';

/** A block that lies on more than one column: the first and the last of them, and columns that a head above it is on. */
interface Frame {
  readonly first: number;
  readonly last: number;
  readonly heads: ReadonlySet<number>;
}
interface Look {
  /** The same list as long as it says the same. */
  readonly list: readonly RowPart[];
  readonly runs: Runs;
  readonly noteRuns: Runs;
  readonly frames: ReadonlyMap<NodeKey, Frame>;
  readonly isNote: boolean;
}
type Add = (
  key: NodeKey,
  css: string,
  attrs?: Readonly<Record<string, string>>
) => void;
const NOTHING: Look = {
  list: [],
  runs: [],
  noteRuns: [],
  frames: new Map(),
  isNote: false,
};
/** Further away than anything that hangs out of a row. */
const FAR = '9999px';

export class Looks {
  readonly notes: Notes;
  /** Finds the boundary of a row that comes into sight. */
  ahead: ((...at: Parameters<Breaks['find']>) => Break | null) | null = null;
  readonly #made = new Map<
    NodeKey,
    Look & { readonly inputs: readonly unknown[] }
  >();
  /** What the kernel drew each row with. */
  #drawn = new Map<NodeKey, Look['list']>();
  /** What the kernel was told last. As long as it holds there is nothing to do again. */
  #told: readonly unknown[] = [];
  /** How often something was read that rows are drawn with, and that is no part of a row itself. */
  #corrections = 0;
  #last: {
    readonly from: readonly unknown[];
    readonly all: ReadonlyArray<readonly [NodeKey, Look]>;
  } = { from: [], all: [] };
  /** Space below blocks that they have without a boundary. */
  readonly #pads = new Map<
    NodeKey,
    { readonly value: NodeJSON; readonly own: number }
  >();
  /** How far things in a line that are no text are drawn from it by their own style, as raised numbers are. */
  readonly #raised = new Map<NodeKey, Offset>();
  /** Those that were drawn on a later page before that was known, with their rows. */
  readonly #unread = new Map<NodeKey, NodeKey>();
  /** Margins below rows that something is drawn beside of. They join the margin of the next row. */
  readonly margins = new Map<
    NodeKey,
    {
      readonly value: NodeJSON;
      readonly below: number;
      readonly isSure?: boolean;
    }
  >();
  /** Rows whose margin was written, and not looked at yet. */
  readonly #shifted = new Set<NodeKey>();
  /** Names for blocks on several columns. */
  readonly #names = new Map<NodeKey, number>();
  readonly #book: Book;
  readonly #breaks: Breaks;
  constructor(book: Book, breaks: Breaks) {
    this.#book = book;
    this.#breaks = breaks;
    this.notes = new Notes(book);
  }
  clear() {
    this.#made.clear();
    this.#pads.clear();
    this.#raised.clear();
    this.#unread.clear();
    this.margins.clear();
  }
  /** All that decides what rows are drawn with, apart from the document. Notes are looked at each time. */
  #sources() {
    const { layout, rows } = this.#book;
    return [
      layout,
      this.#breaks.all,
      rows.version,
      this.#corrections,
      rows.held.size ? {} : null,
    ];
  }
  /** Whether nothing that rows are drawn with changed since the last draw, and nothing drawn then has to be read. */
  get isTold() {
    return (
      !this.#shifted.size &&
      !this.#unread.size &&
      sameItems(this.#told, this.#sources())
    );
  }
  /** Whether the kernel drew something else than what the rows need now. */
  isStale(state: EditorState) {
    if (sameItems(this.#told, this.#sources())) return false;
    let count = 0;
    for (const [key, { list }] of this.#of(state)) {
      if (!list.length) continue;
      if (list !== this.#drawn.get(key)) return true;
      count += 1;
    }
    return count !== this.#drawn.size;
  }
  /** What the kernel draws the rows with. */
  decorations(state: EditorState): Array<readonly [NodeKey, DOMPart]> {
    const { ruler, layout } = this.#book;
    ruler.runs.clear();
    ruler.noteRuns.clear();
    this.#drawn = new Map();
    const all: Array<readonly [NodeKey, DOMPart]> = [];
    for (const [key, { list, runs, noteRuns }] of this.#of(state)) {
      if (!list.length) continue;
      this.#drawn.set(key, list);
      for (const each of runs) ruler.runs.set(...each);
      for (const each of noteRuns) ruler.noteRuns.set(...each);
      for (const part of list) {
        if (part.kind === 'node') {
          all.push([part.node, { kind: 'node', attrs: part.attrs }]);
          continue;
        }
        if (!state.doc.node(part.block)) continue;
        all.push([
          part.block,
          {
            kind: 'mark',
            from: part.from - 1,
            to: part.to - 1,
            spec: { tag: 'span', attrs: part.attrs, children: [0] },
            all: true,
          },
        ]);
      }
    }
    this.#told = this.#sources();
    ruler.offsets = layout.spots;
    return all;
  }
  /** Rows on the page that something is drawn on: all of them when some lie beside others, and those that a page cuts. */
  #cutRows(): readonly number[] {
    const book = this.#book;
    const { layout, laid, pages, rows } = book;
    if (!layout.isEven) return [...book.indexes()];
    const cut: number[] = [];
    let last = -1;
    for (let f = 1; f < pages.length; f += 1) {
      const { block } = pages[f].start;
      if (block === last || !layout.isText(f)) continue;
      last = block;
      const i = laid === rows.order ? block : rows.at(laid[block]);
      if (book.isHere(i) && !rows.held.has(rows.order[i])) cut.push(i);
    }
    for (const key of rows.held) {
      const i = rows.at(key);
      if (book.isHere(i)) cut.push(i);
    }
    return cut;
  }
  /** What the rows on the page are drawn with. To ask again before anything changed costs nothing. */
  #of(state: EditorState) {
    const book = this.#book;
    const from = [state.doc, ...this.#sources(), ...book.here.flat()];
    if (!sameItems(from, this.#last.from)) {
      this.#last = {
        from,
        all: this.#cutRows().map((i) => [
          book.rows.order[i],
          this.#lookOf(state, i),
        ]),
      };
    }
    return this.#last.all;
  }
  /** What a row is drawn with. The same list as long as it says the same. */
  #lookOf(state: EditorState, i: number): Look {
    const { laid, rows } = this.#book;
    const key = rows.order[i];
    const was = this.#made.get(key);
    const value = this.#book.valueOf(state, key);
    // Pages come after an edit. Until then a row that it left alone stays as it is.
    if (
      was &&
      was.inputs[0] === value &&
      laid !== rows.order &&
      was.isNote === rows.held.has(key)
    ) {
      return was;
    }
    const inputs = value ? this.#inputs(state, i, value) : [];
    if (inputs.length < 2) {
      this.#made.delete(key);
      return NOTHING;
    }
    if (was && sameItems(was.inputs, inputs)) return was;
    const made = this.#look(state, i, required(value));
    const list = was && sameJson(was.list, made.list) ? was.list : made.list;
    const now = { ...made, inputs, list };
    this.#made.set(key, now);
    return now;
  }
  /** All that decides what a row is drawn with. Its value comes first, and alone when the row needs nothing. */
  #inputs(state: EditorState, i: number, value: NodeJSON): unknown[] {
    const [book, breaks] = [this.#book, this.#breaks];
    const { layout, rows, laid } = book;
    const key = rows.order[i];
    if (rows.held.has(key)) return [value, ...this.notes.inputs(key)];
    const inputs: unknown[] = [value];
    const at = book.laidAt(i);
    const isBeside = layout.spots.length > 0;
    if (!layout.isEven) inputs.push(rows.sections[i] ?? 0);
    if (isBeside) {
      const home = layout.homes[at] ?? 0;
      const { x, y } = layout.offset(home);
      inputs.push(home, x);
      const frames = laid[at] === key ? layout.framesOf(at) : [];
      for (const frame of frames) {
        inputs.push(
          frame,
          layout.offset(frame).x - x,
          layout.offset(frame).y - y
        );
      }
      // Blocks inside of a row move with the lines that they start with.
      if (frames.length) inputs.push(rows.known.get(key));
    }
    if (laid[at] !== key) return inputs;
    if (!isBeside) inputs.push(...this.#clipOf(at));
    if (isBeside || layout.isStart(at)) {
      const { shift, margin } = this.#shiftOf(state, at, key) ?? {};
      inputs.push(shift, margin);
    }
    for (const page of book.startsIn(at)) {
      const now = breaks.all.get(page);
      const own = now?.row === key ? now : this.ahead?.(state, page, key);
      if (own) inputs.push(...(isBeside ? [own] : [own.id, own.cuts]));
    }
    return inputs;
  }
  /**
   * Keeps what a row is drawn with off the margins and the space between its pages. The parts that show are one shape,
   * since their left edges lie on one line far outside.
   */
  #clipOf(at: number): readonly string[] {
    const { layout } = this.#book;
    const frames = layout.framesOf(at);
    if (!frames.length) return [];
    const from = (y: number) => `${exact(y - layout.tops[at])}px`;
    const points = [layout.homes[at], ...frames].flatMap((frame, i) => {
      const top = i
        ? from(layout.flow[frame] + layout.heads[frame])
        : `-${FAR}`;
      const bottom =
        i < frames.length
          ? from(layout.endOf(frame) + 1)
          : `calc(100% + ${FAR})`;
      return [
        `-${FAR} ${top}`,
        `${FAR} ${top}`,
        `${FAR} ${bottom}`,
        `-${FAR} ${bottom}`,
      ];
    });
    return [`clip-path:polygon(${points.join(',')})`];
  }
  /**
   * The space that puts a row where it lies, when the flow does not, and the margin that makes it. The larger one of two
   * margins counts, and a negative one is added. Null too for a row that reads another way now, so that its own margin
   * can be read.
   */
  #shiftOf(state: EditorState, at: number, key: NodeKey) {
    const { layout, laid, rows } = this.#book;
    const known = rows.known.get(key);
    const value = this.#book.valueOf(state, key);
    if (laid[at] !== key || !known || !value || !isLike(known.value, value)) {
      return null;
    }
    const prior = layout.priorTo(at);
    const shift = exact(
      layout.topOfRow(at) - (prior < 0 ? 0 : layout.endOfRow(prior))
    );
    if (!layout.isStart(at) && Math.abs(shift - known.before) < 0.02) {
      return null;
    }
    const above = laid[prior];
    const below =
      above && shift < known.before + 1 ? this.#below(state, above) : 0;
    return {
      shift,
      margin: shift < below ? shift - below : shift,
      isSure: !above || !!this.margins.get(above)?.isSure,
    };
  }
  #look(state: EditorState, i: number, value: NodeJSON): Look {
    const book = this.#book;
    const { layout, rows, laid } = book;
    const key = rows.order[i];
    if (rows.held.has(key)) {
      return { ...NOTHING, ...this.notes.look(state, key, value) };
    }
    const list: RowPart[] = [];
    const nodes = new Map<
      NodeKey,
      { css: Set<string>; attrs: Record<string, string> }
    >();
    const add: Add = (node, css, attrs) => {
      const now = nodes.get(node) ?? { css: new Set(), attrs: {} };
      if (css) now.css.add(css);
      Object.assign(now.attrs, attrs);
      nodes.set(node, now);
    };
    const isBeside = layout.spots.length > 0;
    const at = book.laidAt(i);
    const home = isBeside ? (layout.homes[at] ?? 0) : 0;
    const { left, right, width } = layout.column(rows.sections[i]);
    const { x } = layout.offset(home);
    // A table can be as wide as what holds it and ignore its margins.
    if (left + x || right - x) {
      add(
        key,
        `margin-left:${left + x}px;margin-right:${right - x}px;max-width:${width}px`
      );
    }
    // What is drawn away from its place lies over all that is not. Rows are in order when each of them is.
    if (isBeside) add(key, 'position:relative', { 'data-page-at': `${home}` });
    if (isBeside && laid[at] === key) this.#moveInside(state, key, at, add);
    if (!isBeside && laid[at] === key) {
      for (const css of this.#clipOf(at)) add(key, css);
    }
    const breaks = this.#breaks.in(key);
    const shift =
      isBeside || layout.isStart(at) ? this.#shiftOf(state, at, key) : null;
    if (shift) {
      add(key, `margin-top:${shift.margin}px`, {
        'data-page-shift': `${shift.shift}`,
      });
      if (!shift.isSure) this.#shifted.add(key);
    }
    const texts = new Map<NodeKey, Array<Cut & Pick<Break, 'id' | 'page'>>>();
    for (const { id, page, row, cuts, tr, part, cells } of breaks) {
      // A table row holds the space above it, and one with a height of its own adds that to it. In a column the space
      // lies over the rows before, and must not take their presses.
      if (tr) {
        add(tr, `--page-space:${cuts[0]?.space ?? 0}px`, {
          'data-page-top': layout.heads[page] ? 'head' : 'bare',
          ...(isBeside ? { 'data-page-lift': '' } : {}),
        });
      }
      if (part) for (const cell of cells) add(cell, 'vertical-align:top');
      for (const cut of cuts) {
        if (cut.at !== undefined) {
          addTo(texts, cut.key, { ...cut, id, page });
          continue;
        }
        // A row that reads another way now has its own margin until that was read.
        if (cut.key === row && !shift) continue;
        add(
          cut.key,
          cut.key === row ? '' : `margin-top:${cut.space + cut.margin}px`,
          {
            'data-page-break': `${id}`,
            'data-page-space': `${cut.space}`,
            ...(tr ? { 'data-page-row': '' } : { 'data-page-on': 'block' }),
          }
        );
      }
    }
    const pageOf = (inner: NodeKey) =>
      Number(nodes.get(inner)?.attrs['data-page-at'] ?? home);
    const runs = [...texts].flatMap(([block, cuts]) => {
      const starts = this.#split(state, key, block, cuts, pageOf, add, list);
      return starts.length ? [[block, starts] as const] : [];
    });
    const frames = isBeside ? this.#framesOf(state, breaks) : NOTHING.frames;
    for (const block of frames.keys()) {
      add(block, `anchor-name:${this.#nameOf(block)}`, {
        'data-page-frame': '',
      });
    }
    for (const [node, { css, attrs }] of nodes) {
      if (state.doc.node(node)) {
        list.push({
          kind: 'node',
          node,
          attrs: css.size ? { ...attrs, style: [...css].join(';') } : attrs,
        });
      }
    }
    return { ...NOTHING, list, runs, frames };
  }
  /** Moves blocks inside of a row that start on a later page than what holds them. */
  #moveInside(state: EditorState, key: NodeKey, at: number, add: Add) {
    const { layout, pages, rows: all } = this.#book;
    const frames = layout.framesOf(at);
    const { units = [], places = [], rows = [] } = all.known.get(key) ?? {};
    if (!frames.length) return;
    const home = layout.homes[at];
    const on = new Map([[key, home]]);
    const to = (inner: NodeKey | undefined, page: number, tr?: NodeKey) => {
      if (!inner || on.has(inner)) return;
      let holder = home;
      for (const each of this.#book.pathOf(state, inner)) {
        // Firefox finds the rows of a long table by their order, and loses one that is moved itself. So its cells move.
        if (each === tr) continue;
        if (!on.has(each)) {
          if (page !== holder) {
            add(each, this.#move(page, holder), { 'data-page-at': `${page}` });
          }
          on.set(each, page);
        }
        holder = required(on.get(each));
        if (each === inner) break;
      }
    };
    /** The last page that starts at a place in the row or before it. */
    const lastOf = (isBefore: (start: Page['start']) => boolean) =>
      frames.findLast((f) => isBefore(pages[f].start)) ?? home;
    for (const [unit, [first]] of places.entries()) {
      const tr = rows[unit];
      const page = lastOf((s) => s.unit < unit || (s.unit === unit && !s.part));
      for (const inner of tr?.keys ?? [first?.key]) to(inner, page, tr?.key);
      for (const [c, lines] of (tr?.cells ?? []).entries()) {
        for (const [n, place] of lines.entries()) {
          if (required(units[unit].cells)[c][n].line) continue;
          const isBefore = (s: Page['start']) =>
            s.unit < unit ||
            (s.unit === unit && (!s.part || s.part.from[c] <= n));
          to(place.key, lastOf(isBefore), required(tr).key);
        }
      }
    }
  }
  /** Moves something down, and to the side of its page from that of what holds it. */
  #move(page: number, holder: number, down = 0, own: Offset = NOWHERE) {
    const { layout } = this.#book;
    const [a, b] = [layout.offset(page), layout.offset(holder)];
    const [x, y] = [a.x - b.x + own.x, a.y - b.y + down + own.y];
    return x || y
      ? `position:relative;top:${y}px${x ? `;left:${x}px` : ''}`
      : '';
  }
  /** Moves the text of a block down from each place that a page starts with. Returns those places. */
  #split(
    state: EditorState,
    row: NodeKey,
    key: NodeKey,
    cuts: ReadonlyArray<Cut & Pick<Break, 'id' | 'page'>>,
    pageOf: (inner: NodeKey) => number,
    add: Add,
    list: RowPart[]
  ) {
    const { doc } = state;
    const node = doc.node(key);
    if (!node) return [];
    const {
      at: { pos, root },
      value,
    } = node;
    const end = pos + widthOf(state, value) - 1;
    const isBeside = this.#book.layout.spots.length > 0;
    // An edit can take the place out of its block, as Enter above it does, or all text between two places. The space
    // stays below the text that is left until there are new pages, so rows below do not move up and down again.
    const all = cuts.map((cut) => ({
      ...cut,
      start: (cut.at && posOf(state, cut.at)) ?? -1,
    }));
    /** Each place lies before the next one that is still in the block. */
    let limit = end;
    const starts: typeof all = [];
    const open: typeof all = [];
    for (const cut of [...all].reverse()) {
      const isIn = cut.start > pos && cut.start < end;
      (isIn && cut.start < limit ? starts : open).push(cut);
      if (isIn) limit = cut.start;
    }
    starts.reverse();
    let shift = open.reduce((sum, { space }) => sum + space, 0);
    const [first] = open.slice(-1);
    if (first) {
      add(key, '', {
        'data-page-break': `${first.id}`,
        'data-page-space': `${shift}`,
        'data-page-on': 'end',
      });
    }
    // The page that the block itself is drawn on, which is that of the innermost one around it that moved.
    const own = isBeside
      ? Math.max(...this.#book.pathOf(state, key).map(pageOf))
      : 0;
    for (const [
      i,
      { id: name, page, space, start, joined },
    ] of starts.entries()) {
      shift += space;
      const to = starts[i + 1]?.start ?? end;
      const attrs = {
        'data-page-break': `${name}`,
        'data-page-space': `${space}`,
      };
      const side: Record<string, string> = isBeside
        ? { 'data-page-at': `${page}` }
        : {};
      list.push({
        kind: 'run',
        block: key,
        from: start - pos,
        to: to - pos,
        attrs: {
          'data-page-run': `${name}`,
          ...(joined ? { 'data-page-joined': '' } : {}),
          ...attrs,
          ...side,
          style: this.#move(page, own, shift),
        },
      });
      let isFirst = true;
      // Things that are no text move on their own.
      for (const [id, { pos: from }, inner] of doc.nodes(
        span(start, to, root)
      )) {
        // The walk starts with the blocks around the range.
        const isRun = typeof inner.text === 'string';
        if (
          from <= pos ||
          from + widthOf(state, inner) <= start ||
          (!isRun && isText(state, inner))
        ) {
          continue;
        }
        if (!isRun) {
          const raised = this.#raisedOf(row, id);
          add(id, raised ? this.#move(page, own, shift, raised) : '', {
            ...(isFirst ? attrs : {}),
            ...side,
          });
        }
        isFirst = false;
      }
    }
    if (shift) this.#padBelow(key, value, shift, add);
    return starts.map(({ start }) => start - pos);
  }
  /** Gives a block the space below its text that a boundary took, so that what it is drawn with holds all of it. */
  #padBelow(key: NodeKey, value: NodeJSON, shift: number, add: Add) {
    const { editor } = this.#book.mounted;
    // A component draws its frame inside of the element that decorations reach, so the space goes to the text itself.
    if (value.type && facet(editor, componentFacet).has(value.type)) {
      add(key, `--page-pad:${shift}px`, { 'data-page-inner': '' });
    } else {
      add(key, `padding-bottom:${this.#padOf(key, value) + shift}px`, {
        'data-page-pad': `${shift}`,
      });
    }
  }
  /** Space below a block, without what a boundary adds to it now. */
  #padOf(key: NodeKey, value: NodeJSON) {
    const known = this.#pads.get(key);
    if (known && isLike(known.value, value)) return known.own;
    const el = this.#book.elementOf(key);
    if (!el) return known?.own ?? 0;
    const own = Math.max(
      0,
      Number.parseFloat(getComputedStyle(el).paddingBottom) -
        Number(el.dataset.pagePad ?? 0)
    );
    this.#pads.set(key, { value, own });
    return own;
  }
  /** How the style of something in a line moves it. It can be read only before pages move it. */
  #raisedOf(row: NodeKey, key: NodeKey) {
    const known = this.#raised.get(key);
    if (known) return known;
    const el = this.#book.elementOf(key);
    if (!el || el.dataset.pageAt) {
      this.#unread.set(key, row);
      return undefined;
    }
    const raised = this.#book.ruler.raise(el);
    this.#raised.set(key, raised);
    return raised;
  }
  /** Reads what was not on the page yet, and finds margins that nobody told of. */
  settle(state: EditorState) {
    const book = this.#book;
    for (const [key, row] of this.#unread) {
      const el = book.valueOf(state, key) && book.elementOf(key);
      if (!el) continue;
      this.#raised.set(key, book.ruler.raise(el));
      this.#made.delete(row);
      this.#corrections += 1;
    }
    this.#unread.clear();
    for (const key of this.#shifted) {
      const el = book.elementOf(key);
      const prior = el?.dataset.pageShift && this.priorOn(el);
      const above = prior && book.mounted.closest(prior)?.[0];
      const value = above && book.valueOf(state, above);
      if (!value) continue;
      const off = book.ruler.between(prior, el) - Number(el.dataset.pageShift);
      const below = this.#below(state, above);
      const isSure = Math.abs(off) <= 0.05;
      this.margins.set(above, {
        value,
        below: isSure ? below : below + off,
        isSure,
      });
      if (!isSure) this.#corrections += 1;
    }
    this.#shifted.clear();
  }
  /** The row drawn before one in the text. Undefined when it is not on the page, and null when there is none. */
  priorOn(el: Element) {
    const { mounted, rows } = this.#book;
    let prior = nextRow(el, 'previousElementSibling');
    for (; prior; prior = nextRow(prior, 'previousElementSibling')) {
      if (prior.ariaHidden) return undefined;
      if (!rows.held.has(mounted.closest(prior)?.[0] as NodeKey)) break;
    }
    return prior;
  }
  /** The margin below a row, with those of the blocks that end with it. */
  #below(state: EditorState, key: NodeKey) {
    const value = this.#book.valueOf(state, key);
    if (!value) return 0;
    const known = this.margins.get(key);
    if (known && isLike(known.value, value)) return known.below;
    const el = this.#book.elementOf(key);
    if (!el) return 0;
    const below = marginOf(el, 'Bottom');
    this.margins.set(key, { value, below });
    return below;
  }
  #nameOf(key: NodeKey) {
    if (!this.#names.has(key)) this.#names.set(key, this.#names.size);
    return `--page-frame-${this.#names.get(key)}`;
  }
  /** Blocks that a page cuts, when what they are drawn with would stay on the first of their columns. */
  #framesOf(state: EditorState, breaks: readonly Break[]) {
    const book = this.#book;
    const frames = new Map<NodeKey, Frame>();
    for (const { page, row, cuts, tr, part, cells } of breaks) {
      if (cuts.every(({ key, at }) => key === row && at === undefined)) {
        continue;
      }
      const before = book.textBefore(page);
      /** `isBelow` when the block starts below the head of its table. */
      const add = (key: NodeKey, isBelow: boolean, isNew = false) => {
        const was = frames.get(key) ?? {
          first: isNew ? page : before,
          heads: new Set<number>(),
        };
        const heads = isBelow ? new Set([...was.heads, page]) : was.heads;
        frames.set(key, { ...was, last: page, heads });
      };
      const around = cuts.flatMap(({ key, at }) => {
        const path = book.pathOf(state, key);
        return path.slice(
          0,
          tr ? path.indexOf(tr) : path.indexOf(key) + (at ? 1 : 0)
        );
      });
      const known = book.rows.known.get(row);
      const own = tr ?? (part && known?.rows[book.pages[page].start.unit]?.key);
      // The head stands inside of all blocks that are around the table.
      const table = own ? around.indexOf(own) - 1 : -1;
      const outer = new Set(
        own ? around.slice(0, tr ? -1 : Math.max(0, table)) : []
      );
      for (const key of new Set(part ? [row, ...cells, ...around] : around)) {
        if (key !== own) add(key, !outer.has(key));
      }
      // Cells that a column starts with hold the space above it, so they reach out of the column.
      if (tr) for (const key of cells) add(key, true, true);
    }
    return frames;
  }
  /** The parts of blocks that lie on columns beside each other. An edge that no page cuts is that of the block. */
  parts() {
    const { layout, pages, rows } = this.#book;
    if (!layout.spots.length) return [];
    const { margin } = layout.sheetOf();
    return Array.from(this.#book.indexes()).flatMap((i) => {
      const { frames } = this.#made.get(rows.order[i]) ?? NOTHING;
      return [...frames].flatMap(([key, { first, last, heads }]) => {
        const start = this.#breaks.all.get(first);
        const isTop =
          !!start?.tr && (start.tr === key || start.cells.includes(key));
        const home = layout.spots[first];
        return Array.from(
          { length: last - first + 1 },
          (_, n) => first + n
        ).flatMap((frame) => {
          if (!layout.isText(frame)) return [];
          const spot = layout.spots[frame];
          const isFirst = frame === first;
          const isLast = frame === last;
          const top = spot.top + margin.top;
          const head = layout.heads[frame];
          const from =
            isFirst && !isTop
              ? 'anchor(top)'
              : `${top + (heads.has(frame) ? head : 0)}px`;
          const to = isLast
            ? `anchor(bottom) - ${spot.y - home.y}px`
            : `100% - ${top + head + pages[frame].used}px`;
          const css = `position-anchor:${this.#nameOf(key)};left:calc(anchor(left) + ${spot.x - home.x}px);width:anchor-size(width);top:${from};bottom:calc(${to})`;
          return { key, css, isFirst, isLast };
        });
      });
    });
  }
}

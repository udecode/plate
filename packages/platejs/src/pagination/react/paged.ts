// Shows a document on pages. Rows stay in one flow; a page boundary is space inside of it, drawn by the kernel as a
// decoration: the text after it moves down as it is and its block gets the same space below it. No line box changes, so
// a boundary never changes where a line wraps, and rows are read where they stand.
import type { DOMPart, EditorState, NodeKey, Span } from '../../core';
import { point } from '../../core';
import type { MountedHost } from '../../core/mounted';
import { blockAt, required } from '../../dom/layout';
import { Book, type PagedOptions, sameItems } from './book';
import { type Break, Breaks } from './breaks';
import { Looks } from './looks';
import { rowsOf } from './measure';
import { Places } from './places';
import type { Known } from './rows';
import { onSizes } from './screen';
import type { Sight } from './sight';

export type { PagedOptions } from './book';

export class Paged {
  /**
   * The kernel leaves a row alone while a composition is open in it, so its text can run into the margin below. Nothing
   * is read either: the text of the page is not that of the document then.
   */
  isComposing = false;
  /** The browser flows the text over paper itself, so nothing is on a page or read. */
  isPlain = false;
  readonly book: Book;
  readonly breaks: Breaks;
  readonly looks: Looks;
  readonly places: Places;
  /** What a view that keeps only some rows on the page asks for. `pagedRows` brings it, so others do not load it. */
  sight: Sight | null = null;
  /** What waits until an input method is done writing. */
  #late: (() => void) | null = null;
  /** Rows that changed in the document, or on their own, as when an image arrives or a component draws. */
  readonly #edited = new Set<NodeKey>();
  readonly #grown = new Set<NodeKey>();
  /** The row that each element was read for, with how many elements it had. */
  readonly #watched = new WeakMap<
    Element,
    { readonly key: NodeKey; readonly parts: number }
  >();
  readonly #observer: ResizeObserver;
  #depth = 0;
  #synced = 0;
  #isDrawing = false;
  /** The width that the text was read at, or 0 while no pages show. */
  width = 0;
  #shown: readonly unknown[] = [];
  /** How often a row was read whose table heads or frames are drawn again on other pages. */
  #changes = 0;
  readonly #mounted: MountedHost<HTMLElement>;
  /** Aborts when the pages go away. */
  readonly signal: AbortSignal;
  /** Tells what draws around the text. */
  readonly #changed: () => void;
  constructor(
    mounted: MountedHost<HTMLElement>,
    options: PagedOptions,
    signal: AbortSignal,
    changed: () => void
  ) {
    this.#mounted = mounted;
    this.signal = signal;
    this.#changed = changed;
    this.book = new Book(mounted, options);
    this.breaks = new Breaks(this.book);
    this.looks = new Looks(this.book, this.breaks);
    this.places = new Places(this.book, this.breaks, this.looks);
    const { host } = mounted;
    const page = host.ownerDocument;
    // It reports before the page is painted, so a wrong boundary is never seen.
    const win = required(page.defaultView);
    const { sizes, stop } = onSizes(
      host,
      () => [host, ...rowsOf(host)],
      (entries) => {
        const { ruler } = this.book;
        const synced = this.#synced;
        ruler.begin();
        // A view that is out of sight, or that Firefox lays out for paper, has no lines to read.
        if (ruler.width <= 0 || this.isPlain) return false;
        const isHost = entries.some(({ target }) => target === host);
        if (isHost && Math.abs(ruler.width - this.width) > 0.5) {
          this.configure({});
        } else {
          this.reread(
            entries.flatMap(({ target }) => (target === host ? [] : target))
          );
        }
        return this.#synced !== synced;
      }
    );
    this.#observer = sizes;
    const write = (isOn: boolean) => () => {
      if (this.isComposing === isOn) return;
      this.isComposing = isOn;
      host.toggleAttribute('data-page-writing', isOn);
      if (!isOn && this.#late && !signal.aborted) {
        win.requestAnimationFrame(this.#late);
        this.#late = null;
      }
    };
    host.addEventListener('compositionstart', write(true), { signal });
    // An input method that loses the focus, or gives up, does not always say that it is done.
    for (const type of ['compositionend', 'compositioncancel', 'blur']) {
      host.addEventListener(type, write(false), { signal });
    }
    // Other letters can wrap in other places while each row stays as high, so no size tells of them.
    const refont = () => {
      if (this.isComposing) this.#late = refont;
      else this.configure({});
    };
    page.fonts?.addEventListener('loadingdone', refont, { signal });
    const forget = mounted.view.subscribe(() => this.sync());
    signal.addEventListener('abort', () => {
      forget();
      stop();
      write(false)();
    });
  }
  /** Takes other sheets. The view stays, with its caret and its undo steps. */
  configure(options: Partial<PagedOptions>) {
    const { book } = this;
    book.options = { ...book.options, ...options };
    book.rows.configure(book.options);
    // Lines wrap somewhere else now, so nothing that was read holds.
    this.looks.clear();
    this.sight?.rest();
    book.rows.under.clear();
    this.breaks.clear();
    book.clear();
    // Rows are drawn without boundaries first, so that nothing a boundary adds is read as their own.
    this.#draw();
    this.width = 0;
    this.sync();
    this.#changed();
  }
  /** Takes sheets that can lie somewhere else. Lines wrap where they did, so all that was read holds. */
  arrange(options: PagedOptions) {
    this.book.arrange(options);
    this.sync();
  }
  /** Draws, and looks at nothing after it. */
  #draw() {
    this.#isDrawing = true;
    this.#mounted.view.decorate();
    this.#isDrawing = false;
  }
  /** Elements in a row, without those that pages add around text. */
  #partsOf(el: Element) {
    return el.querySelectorAll(':not(span[data-page-run],span[data-note-at])')
      .length;
  }
  /**
   * Reads rows again that have another height than before, or other parts. A component draws after the row that it is in
   * was read, and its padding can wrap the lines in another way while the row stays as high.
   */
  reread(rows: Iterable<Element> = rowsOf(this.#mounted.host)) {
    const { ruler, rows: all } = this.book;
    if (this.isComposing) {
      this.#late ??= () => this.reread();
      return;
    }
    ruler.begin();
    for (const el of rows) {
      const key = this.#mounted.closest(el)?.[0];
      const known = key && all.known.get(key);
      if (
        known &&
        el.isConnected &&
        (this.#partsOf(el) !== this.#watched.get(el)?.parts ||
          Math.abs(ruler.height(el) - known.height) > 0.6)
      ) {
        this.#grown.add(key);
      }
    }
    if (this.#grown.size || !all.known.size) this.sync();
  }
  /** Reads what changed on the page, makes pages of it, and draws when that moves a boundary. */
  sync() {
    if (
      this.#depth > 3 ||
      this.isPlain ||
      this.#isDrawing ||
      this.#isDone() ||
      !this.#mounted.host.offsetWidth
    ) {
      return;
    }
    const { book, breaks, looks, sight } = this;
    this.#synced += 1;
    this.#depth += 1;
    try {
      book.ruler.begin();
      if (!book.state) this.#draw();
      if (Math.abs(book.ruler.width - this.width) > 0.5) {
        if (this.width) {
          this.configure({});
          return;
        }
        this.width = book.ruler.width;
      }
      const state = required(book.state);
      looks.settle(state);
      const cut = this.#learn(state);
      let again = book.rows.take();
      do {
        if (again) book.make(again);
        breaks.place(state);
        again = book.rows.take();
      } while (again);
      looks.notes.place(state);
      if ((book.isVirtual && sight?.isAway) || looks.isStale(state)) {
        // An edit can have left a boundary between two spaces, where Safari wraps in another way. Such a row was read
        // too early.
        for (const [key, was] of cut) {
          if (!sameItems(was, breaks.in(key))) this.#grown.add(key);
        }
        const synced = this.#synced;
        sight?.grow();
        this.#mounted.view.decorate();
        // The kernel tells nobody while an input method writes.
        if (this.#synced !== synced) return;
      }
      const shown = [book.layout, breaks.all, this.#changes];
      if (!sameItems(shown, this.#shown)) {
        this.#shown = shown;
        this.#changed();
      }
      sight?.explore();
    } finally {
      this.#depth -= 1;
    }
  }
  /**
   * Whether the last draw left nothing to read or to change, with all rows on the page. Reading anything would cost a
   * layout more for each key. A row that is not as high as was thought is reported before it is painted.
   */
  #isDone() {
    const [edited, grown] = [this.#edited, this.#grown];
    if (
      this.book.isVirtual ||
      !this.width ||
      edited.size ||
      grown.size ||
      !this.looks.isTold
    ) {
      return false;
    }
    for (const key of this.book.rows.under) {
      const el = this.book.elementOf(key);
      if (el && !el.dataset.pageBreak && !el.dataset.pageShift) return false;
    }
    return true;
  }
  /** Reads the rows that changed. Returns those that were read with a boundary inside. */
  #learn(state: EditorState) {
    const { book } = this;
    const [edited, grown] = [this.#edited, this.#grown];
    const { rows, ruler, layout } = book;
    const { under } = rows;
    const cut = new Map<NodeKey, readonly Break[]>();
    const touched = [...new Set([...grown, ...edited])];
    // When all rows are on the page, only an edit or a change of height can make one different. Any row of a view that
    // draws what is visible can be new there.
    const isAll =
      book.isVirtual ||
      rows.known.size < rows.order.length - touched.length ||
      rows.order.length < 200;
    const keys = isAll
      ? Array.from(book.indexes(), (i) => rows.order[i])
      : touched;
    for (const key of keys) {
      const el = book.elementOf(key);
      const known = rows.known.get(key);
      const value = book.valueOf(state, key);
      const i = rows.at(key);
      if (!el || !value || i === undefined) continue;
      const isKnown = known?.value === value && !grown.has(key);
      if (isKnown && this.#watched.get(el)?.key === key) continue;
      const parts = this.#partsOf(el);
      // Once more for a row with other parts, since those may not be drawn yet.
      if (parts !== this.#watched.get(el)?.parts) this.#observer.observe(el);
      this.#watched.set(el, { key, parts });
      // What was read of it before it was on the page can be wrong, as when a component draws it.
      if (isKnown && Math.abs(ruler.height(el) - known.height) < 0.02) {
        const before = this.#gapAbove(el);
        if (before !== null && Math.abs(before - known.before) > 0.01) {
          under.add(key);
        }
        continue;
      }
      const inside = this.breaks.in(key);
      if (inside.length) cut.set(key, inside);
      const now = this.#read(state, i, key, el);
      if (now) rows.learn(key, now);
      // The heads of its table, or its frame on two columns, are drawn again on other pages.
      if (
        inside.some(({ page }) => layout.heads[page]) ||
        (inside.length && layout.spots.length)
      ) {
        this.#changes += 1;
      }
    }
    // What was read of a row that is not on the page does not hold after an edit.
    for (const key of edited) {
      const known = rows.known.get(key);
      if (known && known.value !== book.valueOf(state, key)) rows.learn(key);
    }
    // That waits while a page starts with one.
    for (const key of under) {
      const known = rows.known.get(key);
      if (known) {
        const el = book.elementOf(key);
        const before = el ? this.#gapAbove(el) : null;
        if (before === null) continue;
        if (Math.abs(before - known.before) > 0.01) {
          rows.learn(key, { ...known, before });
        }
      }
      under.delete(key);
    }
    edited.clear();
    grown.clear();
    return cut;
  }
  /** Reads a row. The space above it is read after all rows are. */
  #read(
    state: EditorState,
    i: number,
    key: NodeKey,
    el: HTMLElement
  ): Known | null {
    const { doc } = state;
    const { root } = this.#mounted;
    const { rows, layout, ruler } = this.book;
    const row = ruler.row(
      state,
      el,
      key,
      doc.point([i + 1], 0, root)?.pos ?? doc.size(root),
      layout.roomOf(rows.sections[i])
    );
    if (!row) return null;
    rows.under.add(key);
    // Its margin below joins the one above the next row.
    const next = rows.order[i + 1];
    if (next && rows.known.has(next)) rows.under.add(next);
    return { ...row, before: rows.known.get(key)?.before ?? 0 };
  }
  /** The space between a row and the one before it in the text, or the top of the text. Null when a page is between. */
  #gapAbove(el: HTMLElement) {
    const { rows, ruler } = this.book;
    const prior = this.looks.priorOn(el);
    if (prior === undefined || el.dataset.pageBreak || el.dataset.pageShift) {
      return null;
    }
    if (prior) return ruler.between(prior, el);
    return rows.at(this.#mounted.closest(el)?.[0])
      ? 0
      : ruler.box(el).top - ruler.box(this.#mounted.host).top;
  }
  /** What the kernel draws on the rows of a document that it shows a part of. */
  decorations(
    state: EditorState,
    visible: readonly Span[]
  ): Array<readonly [NodeKey, DOMPart]> {
    const { book } = this;
    if (book.state?.doc !== state.doc) {
      for (const key of book.rows.follow(state)) this.#edited.add(key);
    }
    book.state = state;
    const { root } = this.#mounted;
    book.here = visible.flatMap(({ anchor, focus }) => {
      const first = blockAt(state.doc, anchor);
      const last = blockAt(state.doc, point(focus.pos - 1, root));
      return first === undefined || last === undefined
        ? []
        : [[first, last + 1] as const];
    });
    return this.looks.decorations(state);
  }
}

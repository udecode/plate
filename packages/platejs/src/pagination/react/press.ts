// Finds the line that a press points at. Browsers look for a line where it was before its page moved it, so a press
// between two moved lines, or beside one, would put the caret into another. On a letter they are always right.
import { type Point, point, rangeOf, type Span } from '../../core';
import type { MountedHost } from '../../core/mounted';
import { textblockAt } from '../../core/read';
import { ends, placeAt, required } from '../../dom/layout';
import { letterAt, lettersOf } from './measure';
import type { Paged } from './paged';
import { off, type Places } from './places';
import type { Rect as Box } from './screen';

interface Line extends Box {
  readonly node: Node;
  /** The point is below the last line of a block, which is its end. */
  readonly isEnd?: boolean;
}
type Area = NonNullable<ReturnType<Places['textAt']>>;
/** Whether text is drawn below the place of its line boxes. */
const isMoved = (node: Node) =>
  !!node.parentElement?.closest('[data-page-run],[data-note-at]');
const words =
  /*#__PURE__*/
  new Intl.Segmenter(undefined, {
    granularity: 'word',
  });
const range = (anchor: Point, focus = anchor): Span => ({ anchor, focus });
const holds = (b: Box, x: number, y: number) =>
  !off(x, b.left, b.right) && !off(y, b.top, b.bottom);

export class Press {
  /** The press that goes on: the pointer, the number of clicks, and what they selected when the browser was wrong. */
  #now: {
    x: number;
    y: number;
    readonly clicks: number;
    readonly start: Point | null;
    from: Span | null;
    isHeld: boolean;
  } | null = null;
  /** The last input was a finger, which went down here. */
  #touch: number | null = null;
  readonly #doc: Document;
  readonly #isLower = CSS.supports('-webkit-nbsp-mode', 'normal');
  readonly #mounted: MountedHost<HTMLElement>;
  readonly #paged: Paged;
  constructor(
    mounted: MountedHost<HTMLElement>,
    paged: Paged,
    signal: AbortSignal
  ) {
    this.#mounted = mounted;
    this.#paged = paged;
    const { host, view, editor } = mounted;
    this.#doc = host.ownerDocument;
    const win = required(this.#doc.defaultView);
    const on = <K extends keyof WindowEventMap>(
      type: K,
      run: (event: WindowEventMap[K]) => void
    ) => win.addEventListener(type, run, { signal, capture: true });
    // The browser selects after these events. The view reads that before the page is painted.
    const read = (isDone = false) =>
      win.requestAnimationFrame(() => {
        view.flush();
        if (isDone) this.#now = null;
      });
    host.addEventListener(
      'mousedown',
      (e) => {
        this.#now = null;
        if (
          e.button ||
          e.defaultPrevented ||
          (e.target as Element).closest('[contenteditable]') !== host
        ) {
          return;
        }
        const { clientX: x, clientY: y, detail: clicks } = e;
        const own = placeAt(this.#mounted.host, x, y);
        const { anchor, focus } = rangeOf(editor.selection) ?? {};
        const [a, b] =
          anchor && focus ? [anchor.pos, focus.pos].sort((p, q) => p - q) : [];
        const down = own && view.fromDOM(...own, 1);
        const at = down?.pos;
        // Selected text can be dragged away. The browser puts the caret there only when the button goes up again.
        const isHeld = clicks < 2 && !e.shiftKey && !!at && at > a && at < b;
        this.#now = {
          x,
          y,
          clicks,
          start: (e.shiftKey && anchor) || down,
          from: null,
          isHeld,
        };
        if (!e.shiftKey && !isHeld) this.#now.from = this.#unit();
        read();
      },
      { signal }
    );
    on('mousemove', (e) => {
      const now = this.#now;
      if (!now || !(e.buttons & 1)) return;
      Object.assign(now, { x: e.clientX, y: e.clientY });
      // Chromium starts a drag again at the pointer once the view wrote a selection, as it does between two pages.
      if (now.clicks < 2 && !now.isHeld) {
        now.from ??= now.start && range(now.start);
      }
      read();
    });
    on('mouseup', () => {
      if (!this.#now) return;
      if (this.#now.isHeld) {
        Object.assign(this.#now, { isHeld: false, from: this.#unit() });
      }
      read(true);
    });
    on('pointerdown', (e) => {
      this.#touch = e.pointerType === 'mouse' ? null : e.clientY;
    });
    const forget = () => {
      this.#now = null;
      this.#touch = null;
    };
    on('dragstart', forget);
    on('keydown', forget);
  }
  get #isBeside() {
    return this.#paged.book.layout.isBeside;
  }
  /** The letters on both sides of a place. */
  #letters([node, offset]: readonly [Node, number]) {
    const { length = 0 } = node.nodeType === 3 ? (node as Text) : {};
    return [offset - 1, offset].flatMap((i) =>
      i < 0 || i >= length ? [] : [...letterAt(node, i)]
    );
  }
  #lines(el: Element): Line[] {
    const walk = this.#doc.createTreeWalker(el, 5);
    const own = this.#doc.createRange();
    const lines: Line[] = [];
    while (walk.nextNode()) {
      const node = walk.currentNode;
      // A block without text has a break in place of a line.
      if (node.nodeType === 1 && node.nodeName !== 'BR') continue;
      own.selectNode(node);
      for (const { top, bottom, left, right } of own.getClientRects()) {
        if (bottom > top) lines.push({ top, bottom, left, right, node });
      }
    }
    return lines;
  }
  /** The line nearest to a point, when the browser can miss it. */
  #line(x: number, y: number, area: Area): Line | null {
    // The space at the end of a line hangs out of its column.
    const isHere = (b: Box) =>
      off((b.left + b.right) / 2, area.left, area.right) < 9 &&
      !off((b.top + b.bottom) / 2, area.top, area.bottom);
    const all = area.rows.flatMap((each) => this.#lines(each)).filter(isHere);
    const nearest = (lines: readonly Line[], at: number) => {
      let best: Line | null = null;
      let least = 1 / 0;
      for (const each of lines) {
        // Halfway between two lines is the lower one.
        const far =
          (off(at, each.top, each.bottom) - (each.top > at ? 0.01 : 0)) * 1e4 +
          off(x, each.left, each.right);
        if (far < least) [best, least] = [each, far];
      }
      return best;
    };
    let line = nearest(all, y);
    // A page of images has no lines, and the browser finds those itself.
    if (!line) return null;
    // Cells lie beside each other. The point belongs to the one that it is in, also below the text of that one.
    const cell = [
      ...(line.node.parentElement?.closest('tr')?.cells ?? []),
    ].find((td) => {
      const { left, width } = this.#paged.book.ruler.box(td);
      return !off(area.x, left, left + width);
    });
    const inside = cell ? all.filter(({ node }) => cell.contains(node)) : [];
    if (inside.length) line = nearest(inside, y);
    if (!line || y < line.bottom || !this.#isLower) return line;
    // Safari gives all the space between two lines to the lower one, and the space below the last one to the end of
    // the block. The others give each line half of it.
    const below = (line.bottom * 3 - line.top) / 2;
    const next = nearest(inside.length ? inside : all, below);
    return next && !off(below, next.top, next.bottom)
      ? next
      : { ...line, isEnd: true };
  }
  /** A place on a letter to ask the browser about, or null when it finds the line of this one itself. */
  at(
    x: number,
    y: number
  ): readonly [number, number, isBehind: boolean, line: Line] | null {
    const own = placeAt(this.#mounted.host, x, y);
    const near = own ? this.#letters(own) : [];
    if (near.some((b) => holds(b, x, y))) return null;
    const area = this.#paged.places.textAt(x, y);
    const line = area && this.#line(x, y, area);
    if (!line) return null;
    // Between lines that lie where their boxes are, the browser decides by a rule of its own. It knows no pages though,
    // so below the last block of one it can take the next page.
    const isAway =
      near.length > 0 &&
      near.every((b) => b.top >= area.bottom || b.bottom <= area.top);
    if (
      own &&
      !isAway &&
      !this.#isBeside &&
      !isMoved(line.node) &&
      !isMoved(own[0])
    ) {
      return null;
    }
    const middle = (line.top + line.bottom) / 2;
    if (
      !line.isEnd &&
      near.some(
        (b) =>
          !off(middle, b.top, b.bottom) &&
          off(x, b.left, b.right) <= off(x, line.left, line.right) + 1
      )
    ) {
      return null;
    }
    const isRtl =
      getComputedStyle(required(line.node.parentElement)).direction === 'rtl';
    const inset = Math.min(0.5, (line.right - line.left) / 2);
    const [low, high] = [line.left + inset, line.right - inset];
    const isBehind = line.isEnd || (isRtl ? x < line.left : x > line.right);
    return [
      line.isEnd ? (isRtl ? low : high) : Math.min(Math.max(x, low), high),
      middle,
      isBehind,
      line,
    ];
  }
  /** The place in a line that is not on the screen, which the browser does not look for. */
  #hidden(x: number, { node, top, bottom }: Line): Point | null {
    const letter = this.#doc.createRange();
    let best = 0;
    let least = 1 / 0;
    for (let i = 0; i < (node.nodeValue ?? '').length; i += 1) {
      const box = [...letterAt(node, i, letter)].at(-1);
      if (!box || off((box.top + box.bottom) / 2, top, bottom)) continue;
      const far = Math.abs(x - (box.left + box.right) / 2);
      if (far < least) [best, least] = [i, far];
    }
    return this.#mounted.view.fromDOM(node, best, 1);
  }
  /** The caret, the word or the block that the press points at. Null when the browser finds it itself. */
  #unit(): Span | null {
    const { x, y, clicks } = required(this.#now);
    const { view, root, editor } = this.#mounted;
    const place = this.at(x, y);
    if (!place) return null;
    const [toX, toY, isBehind, line] = place;
    const at = view.hit(toX, toY) ?? this.#hidden(toX, line);
    if (!at) return null;
    if (clicks < 2) return range(isBehind ? point(at.pos, root, -1) : at);
    const { state } = editor;
    const block = textblockAt(state, at);
    if (!block) return range(at);
    const { key, start, node } = block;
    const text = lettersOf(state, node);
    if (clicks > 2) {
      // Three clicks select the block, so any line of the right one will do.
      const own = placeAt(this.#mounted.host, x, y);
      const native = own && view.fromDOM(...own, 1);
      return native && textblockAt(state, native)?.key === key
        ? null
        : range(point(start, root), point(start + text.length, root, -1));
    }
    const all = [...words.segment(text)].filter((s) => s.isWordLike);
    const word = isBehind
      ? all.findLast((s) => start + s.index < at.pos)
      : all.find((s) => start + s.index + s.segment.length > at.pos);
    return word
      ? range(
          point(start + word.index, root),
          point(start + word.index + word.segment.length, root, -1)
        )
      : range(at);
  }
  /**
   * The place that the pointer is on in a table. Firefox selects cells there instead of letters, from the edges of
   * the first one, and takes the wrong row when the next is on another page.
   */
  #inCell(): Span | null {
    const { x, y, clicks } = required(this.#now);
    const own = clicks < 2 ? placeAt(this.#mounted.host, x, y) : null;
    const at = own?.[0].parentElement?.closest('td,th')
      ? this.#mounted.view.fromDOM(...own, 1)
      : null;
    return at && range(at);
  }
  /** The lines of a block from top to bottom, each with all its text. */
  #rowsOf(block: Element) {
    const rows: Array<{ top: number; bottom: number }> = [];
    for (const { top, bottom } of this.#lines(block).sort(
      (a, b) => a.top - b.top
    )) {
      const last = rows.at(-1);
      if (last && (top + bottom) / 2 < last.bottom) {
        last.bottom = Math.max(last.bottom, bottom);
      } else rows.push({ top, bottom });
    }
    return rows;
  }
  /**
   * What stays selected while a finger drags the caret or a handle. The system asks the browser for a line, and tells
   * the page neither where nor when. In the space between two moved lines it gets the line whose box is there, or the
   * last one. So an end that goes from a line to the one found for the space beside it has not left its line.
   */
  #steady(): Span | null {
    const { view, host, editor } = this.#mounted;
    const held = rangeOf(editor.selection);
    const native = ends(host);
    if (!held || !native || this.#isBeside) return null;
    const [anchor, focus] = native.map((place) => view.fromDOM(...place, 1));
    if (!anchor || !focus) return null;
    const isAnchor =
      focus.pos === held.focus.pos && anchor.pos !== held.anchor.pos;
    const [node, offset] = native[isAnchor ? 0 : 1];
    const run = node.parentElement?.closest<HTMLElement>('[data-page-run]');
    const block = run?.parentElement;
    const from = view.toDOM(isAnchor ? held.anchor : held.focus);
    if (!block || !from || !block.contains(from[0])) return null;
    const [to, was] = [
      this.#letters([node, offset]).at(-1),
      this.#letters(from).at(-1),
    ];
    const touch = this.#touch ?? Number.NaN;
    if (!to || !was || (touch > to.top && touch < to.bottom)) {
      return null;
    }
    const rows = this.#rowsOf(block);
    const at = (box: Box) =>
      rows.findIndex(
        ({ top, bottom }) => !off((box.top + box.bottom) / 2, top, bottom)
      );
    const [i, j] = [at(was), at(to)];
    if (i < 0 || j < 0 || Math.abs(i - j) < 2) return null;
    const shift = Number.parseFloat(run.style.top);
    const { top, bottom } = rows[j];
    const space = Math.max(0, top - rows[j - 1].bottom) / 2 + 1;
    // The space above the line, and the one below it.
    const isMissed = [i, i + 1].some(
      (k) =>
        rows[k - 1] &&
        rows[k] &&
        rows[k].top > top - shift - space &&
        (j === rows.length - 1 || rows[k - 1].bottom < bottom - shift + space)
    );
    return isMissed ? held : null;
  }
  /** The text of a page or a column, above its notes, and how far it is from the first one of the block. */
  area(at: Point) {
    const { places, book } = this.#paged;
    const { left, top, bottom } = places.screenOf(at);
    const start = book.state && textblockAt(book.state, at)?.start;
    const first = places.screenOf(point(start ?? at.pos, at.root));
    return { top, bottom, aside: left - first.left };
  }
  /** What the press that goes on selects, or null when the browser selects it itself. */
  selection(): Span | null {
    const now = this.#now;
    if (!now) return this.#touch === null ? null : this.#steady();
    if (now.isHeld) return null;
    const { host, view } = this.#mounted;
    const [anchor, focus] = ends(host) ?? [];
    const unit = this.#unit();
    const cell = unit ? null : this.#inCell();
    const to = unit ?? cell;
    const place = (spot?: readonly [Node, number]) => {
      const at = spot && view.fromDOM(...spot, 1);
      return at ? range(at) : null;
    };
    const native = place(anchor);
    const from = now.from ?? (cell && now.start ? range(now.start) : native);
    const end = to ?? place(focus);
    if (
      !from ||
      !end ||
      (!to &&
        from.anchor.pos === from.focus.pos &&
        from.anchor.pos === native?.anchor.pos)
    ) {
      return null;
    }
    now.from = from;
    return end.focus.pos >= from.anchor.pos
      ? range(from.anchor, end.focus)
      : range(from.focus, end.anchor);
  }
}

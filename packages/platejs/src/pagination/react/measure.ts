// Reads rows where they stand, as if they lay on one page. It writes nothing.
import {
  type EditorState,
  type NodeJSON,
  type NodeKey,
  point,
  span,
  widthOf,
} from '../../core';
import type { MountedHost } from '../../core/mounted';
import { required } from '../../dom/layout';
import { over, type Unit } from '../compose';

/** A line of text: its block, how far its box lies below the top of its row or cell, and the height of that box. */
export interface Place {
  readonly key: NodeKey;
  readonly y: number;
  readonly line: number;
  /** The outermost block that starts with this line. A page that starts here moves all of it. */
  readonly block?: NodeKey | undefined;
  readonly cell?: NodeKey | undefined;
}
/** A row of a table, and the lines of its cells when pages cut them. */
interface TableRow {
  readonly key: NodeKey;
  readonly keys: readonly NodeKey[];
  readonly cells?: ReadonlyArray<readonly Place[]> | undefined;
}
/** What a row looks like on one page. */
export interface Row {
  readonly value: NodeJSON;
  readonly height: number;
  readonly units: readonly Unit[];
  /** The first line of each unit. A row of a table has the first block of each cell. */
  readonly places: ReadonlyArray<readonly Place[]>;
  /** Units that are rows of a table. */
  readonly rows: ReadonlyArray<TableRow | undefined>;
  readonly cites?: ReadonlyArray<Readonly<{ id: string; unit: number }>>;
}
interface Box {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly height: number;
  readonly width: number;
}
/** What it reads: a view, or a drawing of some rows. */
export interface Drawn extends Pick<
  MountedHost<HTMLElement>,
  'editor' | 'root' | 'closest'
> {
  readonly host: HTMLElement;
  readonly view: Pick<MountedHost['view'], 'toDOM' | 'elementOf'>;
}
/** The height of a line before any was read. */
export const LINE = 24;
type Cites = (node: NodeJSON) => string | undefined;
type Side = 'previousElementSibling' | 'nextElementSibling';
/** Whether an element holds rows of a long document, and is none itself. */
const isChunk = (el: Element | null): el is HTMLElement =>
  !!el && el.hasAttribute('data-editor-chunk');
/** The row next to one, also in another chunk. */
export const nextRow = (el: Element, side: Side): HTMLElement | null => {
  const next = el[side];
  if (next || !isChunk(el.parentElement)) return next as HTMLElement | null;
  const chunk = el.parentElement[side];
  return isChunk(chunk)
    ? (chunk[
        side === 'nextElementSibling' ? 'firstElementChild' : 'lastElementChild'
      ] as HTMLElement | null)
    : (chunk as HTMLElement | null);
};
/** All rows of a view on the page, in order. */
export const rowsOf = (host: HTMLElement) =>
  Array.from(host.children, (el) =>
    isChunk(el) ? [...el.children] : el
  ).flat() as HTMLElement[];
/** The row around an element in a view. */
export const rowAround = (host: HTMLElement, inner: Element) => {
  let el: Element | null = inner;
  while (el && el.parentElement !== host && !isChunk(el.parentElement)) {
    el = el.parentElement;
  }
  return el as HTMLElement | null;
};
/** The margin of an element, joined with those of the ones that it starts or ends with. */
export const marginOf = (el: Element, side: 'Top' | 'Bottom') => {
  let margin: number | undefined;
  let at: Element | null = el;
  while (at) {
    const style = getComputedStyle(at);
    if (style.display !== 'contents') {
      const own = Number.parseFloat(style[`margin${side}`]) || 0;
      margin = margin === undefined ? own : Math.max(margin, own);
      if (
        !/^(block|list-item)$/.test(style.display) ||
        Number.parseFloat(style[`padding${side}`]) ||
        Number.parseFloat(style[`border${side}Width`])
      ) {
        break;
      }
    }
    at = at[side === 'Top' ? 'firstElementChild' : 'lastElementChild'];
  }
  return margin ?? 0;
};
/** How many rows of a table stand again on top of each page that cuts it. */
export const headRows = (table: HTMLTableElement) => {
  const said = table.dataset.editorRepeatHeaderRows;
  if (said === undefined) return table.tHead?.rows.length ?? 0;
  if (said && said !== 'true') return Number.parseInt(said, 10) || 0;
  const rows = [...table.rows];
  const body = rows.findIndex((tr) =>
    [...tr.cells].some((cell) => cell.localName !== 'th')
  );
  return body === -1 ? rows.length : body;
};
/** The boxes of a letter. The first one of a line can have another at the end of the line above. */
export const letterAt = (
  node: Node,
  at: number,
  letter = required(node.ownerDocument).createRange()
) => {
  letter.setStart(node, at);
  letter.setEnd(node, Math.min(at + 1, required(node.nodeValue).length));
  return letter.getClientRects();
};
/** What decides where lines wrap in a view. Browsers wrap text that can be edited by rules of its own. */
const WRAPS = [
  'line-break',
  '-webkit-line-break',
  '-webkit-nbsp-mode',
  'overflow-wrap',
  'white-space',
];
/** The element of a view without its content, for a copy of its rows that nobody edits. */
export function shellOf(host: HTMLElement) {
  const shell = host.cloneNode(false) as HTMLElement;
  for (const name of shell.getAttributeNames()) {
    if (
      /^(id|contenteditable|role|tabindex|data-editor|data-editor-(paged|root)|aria-.*)$/.test(
        name
      )
    ) {
      shell.removeAttribute(name);
    }
  }
  const style = getComputedStyle(host);
  for (const name of WRAPS) {
    shell.style.setProperty(name, style.getPropertyValue(name));
  }
  shell.style.cssText +=
    ';position:absolute;inset:auto;left:0;top:0;margin:0;padding:0;box-sizing:border-box;min-height:0;height:auto';
  return shell;
}
/** Two letters of a script with capitals. Words of the others do not break with a hyphen. */
const INSIDE = /^\p{LC}{2}/u;
/** Whether an element holds text. The empty text of a void is not drawn. */
export const isText = (state: EditorState, { type = '', children }: NodeJSON) =>
  !state.schema.nodes[type]?.void &&
  children?.some((n) => n.text !== undefined);
/** The text of a block, with as many signs for anything else as it has places. */
export const lettersOf = (state: EditorState, node: NodeJSON): string =>
  (node.children ?? []).reduce(
    (text, n) =>
      text +
      (typeof n.text === 'string'
        ? n.text
        : '\uFFFC'.repeat(widthOf(state, n))),
    ''
  );

/** Gives the first and the last line of each cell the space that a frame around the table takes above and below. */
const widen = (
  cells: ReadonlyArray<readonly Unit[]>,
  above: number,
  below: number
) =>
  above || below
    ? cells.map((lines) =>
        lines.map((l, i) => ({
          ...l,
          top: l.top - (i ? 0 : above),
          bottom: l.bottom + (i === lines.length - 1 ? below : 0),
        }))
      )
    : cells;

/** Where a page is drawn, from where it would be with all pages below each other. */
export interface Offset {
  readonly x: number;
  readonly y: number;
}
export const NOWHERE: Offset = { x: 0, y: 0 };
/** The element that a node is, or the one that it is in. */
export const elementAt = (node: Node | undefined) =>
  node?.nodeType === 1 ? (node as Element) : node?.parentElement;

export class Ruler {
  /** Offsets of the pages as they are drawn now. Empty when all lie below each other. */
  offsets: readonly Offset[] = [];
  /** Where runs start in the text blocks that pages cut, as they are drawn now, from the start of the block. */
  readonly runs = new Map<NodeKey, readonly number[]>();
  /** The same for text of notes, whose later parts say themselves how far away they are drawn. */
  readonly noteRuns = new Map<NodeKey, readonly number[]>();
  /** How the view is zoomed, and the left edge of the text on the screen. */
  scale = 1;
  left = 0;
  /** The width that the text has. The margins of a sheet are padding of the host, so that a drag can start in them. */
  width = 0;
  readonly #mounted: Drawn;
  /** The note that an inline element cites. */
  readonly #cites: Cites;
  /** One for all that is read. Firefox moves each range that was ever made with every change of the page. */
  readonly #text: Range;
  /** What was read of rows and cells since `begin`. Many pages can start in one. */
  readonly #naturals = new Map<Element, (y: number) => number>();
  constructor(mounted: Drawn, cites: Cites) {
    this.#mounted = mounted;
    this.#cites = cites;
    this.#text = mounted.host.ownerDocument.createRange();
  }
  /** Reads how the view is zoomed, before anything else is read. */
  begin() {
    this.#naturals.clear();
    const { host } = this.#mounted;
    const { left, width } = host.getBoundingClientRect();
    const { paddingLeft, paddingRight } = getComputedStyle(host);
    const before = Number.parseFloat(paddingLeft) || 0;
    this.width =
      host.offsetWidth - before - (Number.parseFloat(paddingRight) || 0);
    this.scale = (host.offsetWidth && width / host.offsetWidth) || 1;
    this.left = left + before * this.scale;
  }
  #offsetOf(node: Node): Offset {
    if (!this.offsets.length && !this.noteRuns.size) return NOWHERE;
    const el = elementAt(node);
    const note = el?.closest<HTMLElement>('[data-note-at]')?.dataset.noteAt;
    if (note) {
      const [x = 0, y = 0] = note.split(' ').map(Number);
      return { x, y };
    }
    return (
      this.offsets[
        Number(el?.closest<HTMLElement>('[data-page-at]')?.dataset.pageAt)
      ] ?? NOWHERE
    );
  }
  /** A box in the pixels of the document, where the flow would have it. */
  #flat({ top, bottom, left, height, width }: Box, { x, y }: Offset): Box {
    const s = this.scale;
    return {
      top: top / s - y,
      bottom: bottom / s - y,
      left: (left - this.left) / s - x,
      height: height / s,
      width: width / s,
    };
  }
  box(el: Element | Range) {
    return this.#flat(
      el.getBoundingClientRect(),
      this.#offsetOf('startContainer' in el ? this.#startOf(el) : el)
    );
  }
  /** Space between two elements as they are drawn. */
  between(above: Element, below: Element) {
    return (
      (below.getBoundingClientRect().top -
        above.getBoundingClientRect().bottom) /
      this.scale
    );
  }
  /** Whether something on the page is what the document has there, and not something that a component adds. */
  #isOwn(el: Element) {
    return this.#mounted.closest(el)?.[1] === el;
  }
  /** What a cell holds, from its first block to its last. They can lie on two pages. */
  #content(cell: Element) {
    const blocks = [...cell.querySelectorAll('[data-editor-node]')].filter(
      (el) => this.#mounted.closest(el.parentElement)?.[1] === cell
    );
    const first = blocks[0] ?? cell;
    const moved = first.matches('[data-page-on=block]')
      ? first
      : first.querySelector('[data-page-on=block]');
    const isFirst =
      moved && this.#edge(moved, cell, true).top === this.box(first).top;
    const top =
      this.box(first).top -
      (isFirst ? Number((moved as HTMLElement).dataset.pageSpace) : 0);
    return { top, height: this.box(blocks.at(-1) ?? cell).bottom - top };
  }
  /** The outermost block inside of another that starts, or ends, where a block does. */
  #edge(el: Element, inside: Element, isStart: boolean) {
    let out = el;
    for (
      let child = el, up = el.parentElement;
      up && up !== inside && inside.contains(up);
      child = up, up = up.parentElement
    ) {
      if ((isStart ? up.firstElementChild : up.lastElementChild) !== child) {
        break;
      }
      if (this.#isOwn(up)) out = up;
    }
    const { top, bottom } = this.box(out);
    return { key: this.#mounted.closest(out)?.[0], top, bottom };
  }
  /** How far the style of an element draws it from where it is in the flow. */
  raise(el: Element): Offset {
    const { position, top, left } = getComputedStyle(el);
    return position === 'static'
      ? NOWHERE
      : { x: Number.parseFloat(left) || 0, y: Number.parseFloat(top) || 0 };
  }
  /**
   * Where a place in the text is on the page, before what follows it or after what it follows. The view has none beside
   * something that is no text: it answers with the text next to it, which can lie on another page, or with nothing.
   */
  #spot(
    inside: Element,
    pos: number,
    side: 1 | -1
  ): readonly [Node, number] | null {
    const { view, root, editor } = this.#mounted;
    const at = view.toDOM(point(pos, root, side));
    if (
      at?.[0].nodeType === 3 &&
      at[1] !== (side > 0 ? required(at[0].nodeValue).length : 0)
    ) {
      return at;
    }
    const from = side > 0 ? pos : pos - 1;
    for (const [key, { pos: start }, node] of editor.state.doc.nodes(
      span(from, from + 1, root)
    )) {
      if (start !== from || node.text !== undefined) continue;
      const own = view.elementOf(key);
      if (own?.parentNode && inside.contains(own)) {
        return [
          own.parentNode,
          [...own.parentNode.childNodes].indexOf(own) + (side > 0 ? 0 : 1),
        ];
      }
    }
    return at;
  }
  /** Text between two places, until the next one is asked for. */
  #range(inside: Element, from: number, to: number) {
    const a = this.#spot(inside, from, 1);
    const b = this.#spot(inside, to, -1);
    if (!a || !b) return null;
    this.#text.setStart(...a);
    this.#text.setEnd(...b);
    return this.#text;
  }
  /** The first thing in a range. */
  #startOf({ startContainer: at, startOffset }: Range): Node {
    let node: Node | null =
      at.nodeType === 3 ? at : (at.childNodes[startOffset] ?? null);
    for (let up: Node | null = at; !node && up; up = up.parentNode) {
      node = up.nextSibling;
    }
    return node ?? at;
  }
  /** The tables that lie in no other one. */
  #tables(el: Element) {
    return el.localName === 'table'
      ? [el as HTMLTableElement]
      : [...el.querySelectorAll<HTMLTableElement>('table:not(table table)')];
  }
  /** The top of the first thing that each boundary moves, as it is drawn. */
  marks(el: Element) {
    const marks = new Map<
      string | undefined,
      { el: HTMLElement; y: number; space: number }
    >();
    // A row that is all text holds the space for a line that is not found yet itself.
    const own = el.matches('[data-page-on=end]') ? [el as HTMLElement] : [];
    for (const mark of [
      ...own,
      ...el.querySelectorAll<HTMLElement>('[data-page-space]'),
    ]) {
      const [id, box] = [mark.dataset.pageBreak, this.box(mark)];
      const top = mark.dataset.pageOn === 'end' ? box.bottom : box.top;
      if (top < (marks.get(id)?.y ?? 1 / 0)) {
        marks.set(id, {
          el: mark,
          y: top,
          space: Number(mark.dataset.pageSpace),
        });
      }
    }
    return marks;
  }
  /** Space that boundaries take inside of a row or a cell as it is drawn, by where it starts to count. */
  #spaces(el: Element, inCell: boolean) {
    const marks = [...this.marks(el).values()];
    if (inCell) {
      return marks.filter((mark) => mark.el.dataset.pageRow === undefined);
    }
    const tables = marks.length ? this.#tables(el) : [];
    return [
      ...marks.filter(
        (mark) =>
          !tables.some((table) => table !== mark.el && table.contains(mark.el))
      ),
      ...tables.flatMap((table) =>
        this.#rows(table).flatMap(({ tr, extra }) =>
          extra ? { y: this.box(tr).bottom, space: extra } : []
        )
      ),
    ];
  }
  #sum(el: Element, inCell = false) {
    return this.#spaces(el, inCell).reduce((sum, { space }) => sum + space, 0);
  }
  /** Turns a height on the page into one from the top of a row or the text of a cell. */
  #natural(el: Element, inCell = false) {
    const { top } = inCell ? this.#content(el) : this.box(el);
    const spaces = this.#spaces(el, inCell)
      .map(({ y, space }) => ({ from: y - space / 2, space }))
      .sort((a, b) => a.from - b.from);
    let sum = top;
    const sums = [top, ...spaces.map(({ space }) => (sum += space))];
    const natural = (y: number) =>
      y - sums[over(spaces, ({ from }) => from > y)];
    this.#naturals.set(el, natural);
    return natural;
  }
  /** Rows of a table by the bottom that they have on one page. */
  #rows(table: HTMLTableElement) {
    let last = this.box(table).top;
    let bottom = 0;
    return [...table.rows].flatMap((tr) => {
      if (!this.#isOwn(tr)) return [];
      const box = this.box(tr);
      let extra = Number(
        tr.querySelector<HTMLElement>('[data-page-row]')?.dataset.pageSpace ?? 0
      );
      if (tr.querySelector('[data-page-space]:not([data-page-row])')) {
        const cells = [...tr.cells].map((cell) => ({
          drawn: this.#content(cell).height,
          extra: this.#sum(cell, true),
        }));
        extra +=
          Math.max(...cells.map((c) => c.drawn)) -
          Math.max(...cells.map((c) => c.drawn - c.extra));
      }
      const height = box.bottom - last - extra;
      last = box.bottom;
      bottom += height;
      return { tr, bottom, height, extra };
    });
  }
  /** The height of a row on one page. */
  height(el: Element) {
    return this.box(el).height - this.#sum(el);
  }
  /** Lines of a text block: the top of their first letter, and the edges of their boxes. */
  #lines(
    inside: Element,
    key: NodeKey,
    from: number,
    to: number,
    natural: (y: number) => number
  ) {
    const lines: Array<{ top: number; bottom: number }> = [];
    const runs =
      this.noteRuns.get(key) ??
      (this.offsets.length ? this.runs.get(key) : undefined) ??
      [];
    const cuts = [
      from,
      ...runs.map((at) => from - 1 + at).filter((at) => at > from && at < to),
      to,
    ];
    const boxes = cuts.slice(1).flatMap((end, i) => {
      const run = this.#range(inside, cuts[i], end);
      return run
        ? Array.from(run.getClientRects(), (rect) =>
            this.#flat(rect, this.#offsetOf(this.#startOf(run)))
          )
        : [];
    });
    for (const box of boxes) {
      if (box.height < 1) continue;
      const top = natural(box.top);
      const bottom = top + box.height;
      const last = lines.at(-1);
      const middle = (top + bottom) / 2;
      if (last && middle < last.bottom && middle > last.top) {
        last.top = Math.min(last.top, top);
        last.bottom = Math.max(last.bottom, bottom);
      } else if (!last || top >= last.top) lines.push({ top, bottom });
    }
    const el = elementAt(this.#range(inside, from, to)?.startContainer);
    const each = Number.parseFloat(
      (el && getComputedStyle(el).lineHeight) ?? ''
    );
    const letters = Math.min(...lines.map(({ top, bottom }) => bottom - top));
    const lead = each ? (each - letters) / 2 : 0;
    /** The edge between two lines, from the one that nothing makes taller than a line of letters. */
    const isPlain = (l?: { top: number; bottom: number }) =>
      !!l && l.bottom - l.top < letters + 1;
    const edge = (i: number) => {
      const a = lines[i - 1];
      const b = lines[i];
      if (a && isPlain(a)) return a.bottom + lead;
      if (b && isPlain(b)) return b.top - lead;
      return a && b ? (a.bottom + b.top) / 2 : (a?.bottom ?? b?.top ?? 0);
    };
    return lines.map((_, i) => ({ top: edge(i), bottom: edge(i + 1) }));
  }
  /** What a row or a cell holds: lines, rows of tables, and things that nothing cuts. */
  #parts(
    state: EditorState,
    el: Element,
    from: number,
    to: number,
    natural: (y: number) => number,
    room: number,
    cell?: NodeKey
  ) {
    const units: Unit[] = [];
    const places: Array<readonly Place[]> = [];
    const rows: Array<TableRow | undefined> = [];
    const outer = this.#mounted.closest(el)?.[0];
    const others = new Map<NodeKey | undefined, HTMLElement>();
    for (const each of el.querySelectorAll('[contenteditable=false]')) {
      const [key, own] = this.#mounted.closest(each) ?? [];
      if (own) others.set(key, own);
    }
    const tables = new Map<NodeKey | undefined, HTMLTableElement>();
    for (const table of this.#tables(el)) {
      if ([...table.rows].some((tr) => this.#isOwn(tr))) {
        tables.set(this.#mounted.closest(table)?.[0], table);
      }
    }
    let next = 0;
    for (const [key, { pos }, node] of state.doc.nodes(
      span(from, to, this.#mounted.root)
    )) {
      const table = tables.get(key);
      const other = table ?? others.get(key);
      // A link or a mention inside of a text block is part of its lines.
      if (
        pos < next ||
        !(
          isText(state, node) ||
          table ||
          (other && state.schema.nodes[node.type ?? '']?.void)
        )
      ) {
        continue;
      }
      next = pos + widthOf(state, node);
      const own = key === outer ? null : this.#mounted.view.elementOf(key);
      const [start, end] = own
        ? [this.#edge(own, el, true), this.#edge(own, el, false)]
        : [];
      let read: {
        units: readonly Unit[];
        places: ReadonlyArray<readonly Place[]>;
        rows?: readonly TableRow[];
      };
      if (!other) {
        const lines = this.#lines(el, key, pos + 1, next - 1, natural);
        if (!lines.length && own) {
          // No letter is in an empty block, so it is a line as tall as its box.
          const { top, bottom } = this.box(own);
          lines.push({ top: natural(top), bottom: natural(bottom - 1) + 1 });
        }
        read = {
          units: lines.map(({ top, bottom }, i) => ({
            top,
            bottom,
            line: i,
            lines: lines.length,
          })),
          places: lines.map(({ top, bottom }) => [
            { key, y: top, line: bottom - top, cell },
          ]),
        };
      } else {
        const { top, bottom } = this.box(other);
        const y = natural(top);
        read =
          table && !cell
            ? this.#table(state, table, room)
            : {
                units: [{ top: 0, bottom: bottom - top, line: 0, lines: 0 }],
                places: [[{ key, y, line: 0 }]],
              };
        read.units = read.units.map((unit) => ({
          ...unit,
          top: unit.top + y,
          bottom: unit.bottom + y,
        }));
      }
      for (const [i, unit] of read.units.entries()) {
        const block = i ? undefined : start;
        // Padding and borders around the first and the last line belong to them.
        const bottom =
          i === read.units.length - 1 && end
            ? Math.max(unit.bottom, natural(end.bottom - 1) + 1)
            : unit.bottom;
        const [place, ...more] = read.places[i];
        if (read.rows) rows[units.length] = read.rows[i];
        const top = units.length
          ? block
            ? Math.min(unit.top, natural(block.top))
            : unit.top
          : 0;
        const cells =
          unit.cells && widen(unit.cells, unit.top - top, bottom - unit.bottom);
        units.push({ ...unit, top, bottom, cells });
        places.push(place ? [{ ...place, block: block?.key }, ...more] : []);
      }
    }
    return { units, places, rows };
  }
  #table(state: EditorState, table: HTMLTableElement, room: number) {
    const { doc } = state;
    const units: Unit[] = [];
    const places: Place[][] = [];
    const rows: TableRow[] = [];
    let together = 0;
    const head = headRows(table);
    /** Height of the head. One that would fill most of a page does not repeat. */
    const headOf = () => {
      const { bottom = 0 } = units[head - 1] ?? {};
      return bottom > room / 2 ? 0 : bottom;
    };
    for (const [i, { tr, bottom, height }] of this.#rows(table).entries()) {
      const cells = [...tr.cells].flatMap((td) => {
        const key = this.#isOwn(td)
          ? this.#mounted.closest(td)?.[0]
          : undefined;
        const node = key && doc.node(key);
        return node
          ? [
              {
                td,
                key,
                from: node.at.pos,
                to: node.at.pos + widthOf(state, node.value),
              },
            ]
          : [];
      });
      const last = units.at(-1);
      // A row that a cell of the row before reaches into stays with it.
      if (last && i < together) units[units.length - 1] = { ...last, bottom };
      else {
        const isTall =
          height > room - (i >= head ? headOf() : 0) &&
          cells.every(({ td }) => td.rowSpan === 1);
        const text = isTall
          ? cells.map(({ td, key, from, to }) =>
              this.#parts(
                state,
                td,
                from,
                to,
                this.#natural(td, true),
                room,
                key
              )
            )
          : [];
        const pad = isTall
          ? height -
            Math.max(
              ...cells.map(
                ({ td }) => this.#content(td).height - this.#sum(td, true)
              )
            )
          : 0;
        units.push({
          top: last?.bottom ?? 0,
          bottom,
          line: 0,
          lines: 0,
          cells: isTall ? text.map((t) => t.units) : undefined,
          pad,
        });
        places.push(
          cells.flatMap(({ from, to }) => {
            for (const [key, { pos }] of doc.nodes(
              span(from, to, this.#mounted.root)
            )) {
              if (pos > from) return [{ key, y: 0, line: 0 }];
            }
            return [];
          })
        );
        rows.push({
          key: required(this.#mounted.closest(tr))[0],
          keys: cells.map(({ key }) => key),
          cells: isTall
            ? text.map((t) => t.places.map(([place]) => place))
            : undefined,
        });
      }
      together = Math.max(
        together,
        ...[...tr.cells].map((td) => i + td.rowSpan)
      );
    }
    const top = head < units.length ? headOf() : 0;
    // The head repeats, and it is never alone at the end of a page.
    return {
      units: top
        ? units.map((unit, i) =>
            i < head ? unit : { ...unit, head: top, joined: i === head }
          )
        : units,
      places,
      rows,
    };
  }
  row(
    state: EditorState,
    el: HTMLElement,
    key: NodeKey,
    end: number,
    room: number
  ): Row | null {
    const node = state.doc.node(key);
    if (!node || !this.box(el).height) return null;
    const { value, at } = node;
    const height = this.height(el);
    const natural = this.#natural(el);
    const read =
      height > LINE * 2.5
        ? this.#parts(state, el, at.pos, end, natural, room)
        : { units: [], places: [], rows: [] };
    const units: readonly Unit[] = read.units;
    const last = units.at(-1);
    const trs = this.#tables(el).flatMap((table) => [...table.rows]);
    const cites = new Map<string, number>();
    for (const [, { pos }, inline] of state.doc.nodes(
      span(at.pos, end, this.#mounted.root)
    )) {
      const id = this.#cites(inline);
      if (id === undefined || cites.has(id)) continue;
      const box = this.#range(el, pos, pos + widthOf(state, inline));
      const own = box && this.#startOf(box);
      const tr = trs.find((each) => each.contains(own));
      const y = natural(tr || box ? this.box(tr ?? required(box)).bottom : 0);
      cites.set(
        id,
        Math.max(
          0,
          units.findLastIndex((u) => u.top <= y - 2)
        )
      );
    }
    return {
      value,
      height,
      ...read,
      units:
        last && units.length > (last.cells ? 0 : 1)
          ? [
              ...units.slice(0, -1),
              {
                ...last,
                bottom: height,
                cells: last.cells && widen(last.cells, 0, height - last.bottom),
              },
            ]
          : [],
      cites: Array.from(cites, ([id, unit]) => ({ id, unit })),
    };
  }
  /** The first letter of a line, and whether the line starts inside of a word. */
  first(state: EditorState, el: Element, { key, y, line, cell }: Place) {
    const node = state.doc.node(key);
    if (!node || !line) return null;
    const { root } = this.#mounted;
    const start = node.at.pos + 1;
    const text = lettersOf(state, node.value);
    const natural = this.#naturals.get(el) ?? this.#natural(el, !!cell);
    /** An emoji is two units long, and no place is between them. */
    const isHalf = (at: number) => (text.charCodeAt(at) & 0xfc_00) === 0xdc_00;
    const box = (at: number) => {
      const r = this.#range(
        el,
        start + at - Number(isHalf(at)),
        start + at + 1 + Number(isHalf(at + 1))
      );
      if (!r) return null;
      // Safari gives the first letter of a line from right to left a box without width on the line above as well.
      const [own, more] = Array.from(r.getClientRects()).filter(
        ({ width }) => width
      );
      return own && !more
        ? this.#flat(own, this.#offsetOf(this.#startOf(r)))
        : this.box(r);
    };
    /** The first letter that is not above a height. */
    const below = (edge: number, least = 0) => {
      let low = least;
      let high = text.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        let seen = mid;
        let at = box(seen);
        // Some things have no height, so the next one that has one tells on which side they are.
        while (!at?.height && seen + 1 < high) at = box((seen += 1));
        if (!at?.height || natural(at.top) + at.height / 2 >= edge) high = mid;
        else low = seen + 1;
      }
      return low;
    };
    let from = below(y);
    if (from === below(y + line, from)) {
      // No letter is on a blank line. Its line break is as many places before the next letter as it is lines above it.
      const next = box(from);
      from -= next ? Math.round((natural(next.top) - y) / line) : 1;
      if (text[from] !== '\n') return null;
    }
    const joined =
      from > 0 &&
      INSIDE.test(text.slice(from - 1)) &&
      getComputedStyle(el).hyphens === 'auto';
    return {
      at: state.doc.anchor(point(start + from, root)),
      joined,
    };
  }
}

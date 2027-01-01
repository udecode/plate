// One drawing pass: turns blocks into rows, in the elements and texts that showed them before.
import type { Doc, DOMSpec, EditorState, NodeKey, Span } from '../../model';
import type { Decoration, NodeView, ViewHooks } from '../../view/types';
import {
  attributes,
  type Cursor,
  cursor,
  element,
  finish,
  merged,
  put,
} from './dom';
import type { Renderer } from './render';
import { Leaf, Line, Row } from './rows';

type PlacedNode = ReturnType<Doc['blocks']>[number];
export type Of<K extends Decoration['kind']> = Extract<Decoration, { kind: K }>;
export type Slot = {
  /** An element that the view draws alone has only a host. */
  slot: Pick<NodeView, 'host'> & Partial<NodeView>;
  portal: ReturnType<ViewHooks['portal']>;
};
/** A decoration inside of a row. */
export type Part = Of<'mark' | 'replace' | 'widget'>;
/** What decorations do to a top block. */
export interface Look {
  text: string;
  readonly parts: Part[];
}
/** The decorations that change rows, with their ranges in order. */
export interface Extras {
  readonly attrs: ReadonlyMap<NodeKey, DOMSpec['attrs']>;
  /** What they do to each top block they touch. */
  readonly looks: ReadonlyMap<NodeKey, Look>;
  /** What they do to a block inside another one. */
  look(start: number, end: number): string;
}
/** Holds the caret in an empty text beside an inline element, where a line break would split the line. */
export const HOME = '\uFEFF';

export class Pass {
  /** Slots, elements and texts of the rows that are drawn again. */
  readonly old = new Map<string, Slot>();
  readonly texts = new Map<string, Text>();
  readonly next = new Map<string, Slot>();
  /** Rows inside the ones that are drawn again, which stay as they are. */
  readonly kept = new Set<Row>();
  /** Where the slots of the part being drawn are listed. */
  slots: string[] = [];
  /** The decorations in the row that is being drawn. */
  #parts: readonly Part[] = [];
  #adopted: ChildNode | null;
  readonly #draw: Renderer;
  readonly #state: EditorState;
  readonly #extras: Extras;
  constructor(draw: Renderer, state: EditorState, extras: Extras) {
    this.#draw = draw;
    this.#state = state;
    this.#extras = extras;
    this.#adopted = draw.isFirst ? draw.host.firstChild : null;
  }
  #attach(
    id: string,
    key: NodeView['key'],
    host: HTMLElement,
    contentDOM: HTMLElement | null
  ) {
    const { hooks, viewport } = this.#draw;
    let item = this.old.get(id);
    if (
      !item ||
      item.slot.host !== host ||
      item.slot.contentDOM !== contentDOM
    ) {
      item?.portal?.destroy();
      const slot = {
        key,
        host,
        contentDOM,
        ...(viewport.root !== undefined && { root: viewport.root }),
      };
      item = { slot, portal: hooks.portal(slot) };
      if (item.portal) this.#draw.portals.add(host);
      else this.#draw.portals.delete(host);
    }
    this.next.set(id, item);
    this.slots.push(id);
    this.old.delete(id);
  }
  /** The text that comes next, or a new one. */
  #text(c: Cursor, data: string, saved?: Text) {
    const node =
      saved ?? (c.next?.nodeType === 3 ? (c.next as Text) : undefined);
    if (!node) return this.#draw.doc.createTextNode(data);
    if (node.data !== data) node.data = data;
    return node;
  }
  widget(c: Cursor, key: string, block: boolean, hidden = '') {
    const { old, next } = this;
    const draw = this.#draw;
    const id = `widget:${key}`;
    if (next.has(id) || (draw.slots.has(id) && !old.has(id))) return;
    const el = element(
      draw.doc,
      block ? 'div' : 'span',
      old.get(id)?.slot.host
    );
    el.contentEditable = 'false';
    draw.ignored.set(el, hidden);
    put(c, el);
    this.#attach(id, { widget: key }, el, null);
  }
  /** Draws a spec, with `body` in its content hole. Returns the hole. `held` is where a component has the content now. */
  #shell(
    el: HTMLElement,
    { attrs, children = [0] }: DOMSpec,
    body: (c: Cursor) => void,
    extra?: DOMSpec['attrs'],
    held?: HTMLElement | null,
    own?: WeakSet<Node>
  ): HTMLElement | null {
    const { doc, ignored, shells } = this.#draw;
    let hole: HTMLElement | null = null;
    attributes(el, merged(attrs, extra));
    const c = cursor(el, own);
    for (const child of children) {
      let inner: HTMLElement | null = null;
      if (child === 0) inner = el;
      else if (typeof child === 'string') {
        const text = this.#text(c, child);
        ignored.set(text, '');
        shells.add(text);
        put(c, text);
      } else if (
        // A portal may wrap the live hole in an opaque control subtree.
        held &&
        held !== el &&
        held.parentElement !== el &&
        held.localName === child.tag &&
        child.children?.includes(0)
      ) {
        inner = this.#shell(held, child, body);
      } else {
        const nested = element(doc, child.tag, c.next);
        shells.add(nested);
        put(c, nested);
        inner = this.#shell(nested, child, body, undefined, held);
        if (inner) ignored.delete(nested);
        else ignored.set(nested, '');
      }
      if (inner && hole) throw new TypeError('Duplicate content hole');
      hole ??= inner;
      if (child === 0) body(c);
    }
    finish(c);
    return hole;
  }
  /** The element that comes next, unless what is there stands for something else. */
  #next(c: Cursor, tag: string) {
    const { doc, ignored } = this.#draw;
    const el = element(doc, tag, c.next && ignored.has(c.next) ? null : c.next);
    put(c, el);
    return el;
  }
  /** Draws elements inside of each other, with `body` in the last one. */
  #wrap(
    c: Cursor,
    [spec, ...inner]: readonly DOMSpec[],
    body: (c: Cursor) => void
  ) {
    if (!spec) {
      body(c);
      return;
    }
    const el = this.#next(c, spec.tag);
    if (!this.#shell(el, spec, (h) => this.#wrap(h, inner, body))) {
      throw new TypeError('Missing text hole');
    }
    // The text that was next can be in the element now.
    c.next = el.nextSibling;
  }
  /** Draws something that is no text, inside of the marks around it that hold `all`. */
  #held(c: Cursor, at: number, line: Line, body: (c: Cursor) => void) {
    const around = this.#parts.flatMap((d) =>
      d.kind === 'mark' &&
      d.all &&
      d.range.anchor.pos <= at &&
      (at < d.range.focus.pos || d.range.focus.pos === line.end)
        ? d.spec
        : []
    );
    this.#wrap(c, around, body);
  }
  #leaf(
    c: Cursor,
    { key, node: value, pos: start, size }: PlacedNode,
    line: Line
  ) {
    const { texts } = this;
    const draw = this.#draw;
    const parts = this.#parts;
    const text = value.text as string;
    const end = start + size;
    let spec = draw.hooks.spec(value, key);
    if (spec.children?.length === 1 && spec.children[0] === text) {
      spec = { ...spec, children: [0] };
    }
    const cuts = parts
      .flatMap((d) =>
        d.kind === 'widget' ? d.at : [d.range.anchor, d.range.focus]
      )
      .map(({ pos }) => pos)
      .filter((pos) => pos > start && pos < end);
    let next = start;
    for (const b of cuts[0]
      ? new Set([...cuts.sort((x, y) => x - y), end])
      : [end]) {
      const a = next;
      next = b;
      this.#widgets(c, a, line);
      const covers = ({ range }: { range: Span }) =>
        range.anchor.pos <= a && range.focus.pos >= b;
      const fold = parts.find(
        (d) => d.kind === 'replace' && !d.block && covers(d)
      ) as Of<'replace'> | undefined;
      if (fold) {
        const { anchor, focus } = fold.range;
        const hidden = line.text.slice(
          Math.max(0, anchor.pos - line.start),
          focus.pos - line.start
        );
        this.widget(c, fold.key, false, hidden);
        continue;
      }
      const wrappers = parts.flatMap((d) =>
        d.kind === 'mark' && covers(d) ? d.spec : []
      );
      if (spec.tag !== '#text') {
        const attrs = merged(spec.attrs, this.#extras.attrs.get(key));
        wrappers.push({ ...spec, ...(attrs && { attrs }) });
      }
      this.#wrap(c, wrappers, (into) => {
        const part = text.slice(a - start, b - start);
        // The page shows a last empty line only when something follows its line break.
        const pad =
          b === line.end && !line.parent && part.endsWith('\n') ? '\n' : '';
        const id = a === start ? key : `${key}:${a - start}`;
        const saved = texts.size ? texts.get(id) : undefined;
        const shown = part + pad;
        const isFree = saved && !draw.leaves.has(saved);
        const node = this.#text(into, shown, isFree ? saved : undefined);
        draw.ignored.delete(node);
        this.#place(new Leaf(line, id, node, a, b, pad), line);
        put(into, node);
      });
    }
    this.#widgets(c, end, line);
  }
  /** Draws the inline widgets at a place. */
  #widgets(c: Cursor, pos: number, line: Line) {
    for (const d of this.#parts) {
      if (d.kind === 'widget' && d.at.pos === pos) {
        this.#held(c, pos, line, (h) => {
          this.widget(h, d.key, false);
        });
      }
    }
  }
  #place(leaf: Leaf, line: Line) {
    line.leaves.push(leaf);
    this.#draw.leaves.set(leaf.node, leaf);
  }
  /** Something for the caret to stand in where a line has no letters. */
  #empty(c: Cursor, line: Line, pos: number) {
    const draw = this.#draw;
    this.#held(c, pos, line, (h) => {
      const gap = this.#next(h, 'span');
      attributes(gap);
      const inner = cursor(gap);
      if (line.parent || line.text) {
        const node = this.#text(inner, HOME);
        put(inner, node);
        this.#place(new Leaf(line, `home:${pos}`, node, pos, pos, HOME), line);
      } else {
        put(inner, element(draw.doc, 'br', inner.next));
        line.gap = gap;
      }
      finish(inner);
    });
  }
  /** Draws the blocks in a range. */
  rows(range: Span) {
    return this.#state.doc
      .blocks(range)
      .flatMap((each) => (each.node.children ? this.#element(each) : []));
  }
  /** Draws an element, in the block around it or in a line of that. */
  #element(at: PlacedNode, up?: Row, c?: Cursor, line?: Line): Row {
    const draw = this.#draw;
    const extras = this.#extras;
    const { hooks } = draw;
    const { nodes } = this.#state.schema;
    const { key, node: value, pos: start, size } = at;
    const end = start + size;
    const type = value.type as string;
    const known = up && !line && this.kept.size && draw.rows.get(key);
    if (known && c && this.kept.delete(known)) {
      put(c, known.host);
      known.up = up;
      up.rows.push(known);
      return known;
    }
    const look = up ? undefined : extras.looks.get(key);
    if (!up) this.#parts = look?.parts ?? [];
    const spec = hooks.spec(value, key);
    const was = this.old.get(key);
    const adopted = this.#adopted;
    if (!c && adopted) this.#adopted = adopted.nextSibling;
    const el = element(
      draw.doc,
      spec.tag,
      was?.slot.host ?? (draw.isFirst ? (c ? c.next : adopted) : null)
    );
    if (c) put(c, el);
    const { slots } = this;
    const row =
      line?.row ??
      new Row(
        draw.place,
        key,
        value,
        start,
        size,
        el,
        up ? extras.look(start, end) : (look?.text ?? '')
      );
    if (!line) {
      this.slots = row.slots;
      draw.rows.set(key, row).set(el, row);
      row.up = up;
      up?.rows.push(row);
    }
    const fold = this.#parts.find(
      (d) =>
        d.kind === 'replace' &&
        d.block &&
        d.range.anchor.pos <= start &&
        d.range.focus.pos >= end
    ) as Of<'replace'> | undefined;
    const content = (h: Cursor) => {
      const inside = at.inside();
      // An unknown element beside a text is part of its line.
      const isLine =
        inside.some(({ node }) => node.text !== undefined) ||
        inside.every(({ node }) => node.type && nodes[node.type]?.inline);
      const slices = draw.slices.get(h.parent)?.map((s) => ({
        ...s,
        c: cursor(s.host, draw.shells),
      }));
      const into = (i: number) =>
        slices?.find((s) => s.from <= i && i < s.to)?.c ?? h;
      const lead = into(0);
      const own = isLine
        ? new Line(
            row,
            key,
            line,
            lead.parent,
            start + 1,
            inside
              .map(
                ({ node, size: places }) =>
                  (node.text as string | undefined) ?? '\uFFFC'.repeat(places)
              )
              .join('')
          )
        : undefined;
      if (fold) this.widget(lead, fold.key, true);
      else if (own && !own.text) {
        this.#widgets(lead, own.start, own);
        this.#empty(lead, own, own.start);
      } else {
        for (const [i, each] of inside.entries()) {
          if (each.node.type) this.#element(each, row, into(own ? 0 : i), own);
          else if (own && each.size) this.#leaf(lead, each, own);
          else if (own) this.#empty(lead, own, each.pos);
        }
      }
      // A link ends before the line around it, so this order keeps ends sorted.
      if (own && !fold) row.lines.push(own);
      for (const s of slices ?? []) finish(s.c);
    };
    const held = was?.portal && was.slot.contentDOM;
    const extra = extras.attrs.get(key);
    let hole: HTMLElement | null = null;
    if (!nodes[type]?.void && spec.children?.length !== 0) {
      const own = was?.portal && held !== el ? draw.shells : undefined;
      hole = this.#shell(el, spec, content, extra, held, own);
    } else if (was?.portal || !spec.children) {
      attributes(el, merged(spec.attrs, extra));
    } else this.#shell(el, spec, () => {}, extra);
    if (
      hole ||
      spec.children?.some(
        (part) => typeof part === 'object' && part.children?.includes(0)
      )
    ) {
      el.removeAttribute('contenteditable');
    } else el.contentEditable = 'false';
    if (line) draw.ignored.set(el, '\uFFFC'.repeat(size));
    else if (hole) draw.ignored.delete(el);
    else draw.ignored.set(el, '\uFFFC');
    if (!hooks.drawn || hooks.drawn.has(type)) this.#attach(key, key, el, hole);
    else if (line) {
      this.slots.push(key);
      this.next.set(key, { slot: { host: el }, portal: null });
    }
    this.slots = slots;
    return row;
  }
}

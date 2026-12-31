// One drawing pass: turns blocks into rows, in the elements and texts that showed them before.
import type {
  DOMSpec,
  EditorState,
  NodeJSON,
  NodeKey,
  Span,
} from '../../model';
import { widthOf } from '../../model/slice';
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

export type Of<K extends Decoration['kind']> = Extract<Decoration, { kind: K }>;
export type Slot = {
  slot: NodeView;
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
  /** Slots and texts of the rows that are drawn again. */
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
  #text(c: Cursor, data = '') {
    return c.next?.nodeType === 3
      ? (c.next as Text)
      : this.#draw.doc.createTextNode(data);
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
  /** Draws a spec, with `body` in its content hole. Returns the hole. */
  #shell(
    el: HTMLElement,
    spec: DOMSpec,
    body: (c: Cursor) => void,
    extra?: DOMSpec['attrs'],
    slot?: Slot
  ) {
    const draw = this.#draw;
    let hole: HTMLElement | null = null;
    const write = (
      node: HTMLElement,
      s: DOMSpec,
      props?: DOMSpec['attrs']
    ): void => {
      attributes(node, merged(s.attrs, props));
      const was = slot?.portal && slot.slot.contentDOM;
      const c = cursor(
        node,
        slot?.portal && node === el && was !== node ? draw.shells : undefined
      );
      for (const child of s.children ?? [0]) {
        if (child === 0) {
          if (hole) throw new TypeError('Duplicate content hole');
          hole = node;
          body(c);
        } else if (typeof child === 'string') {
          const text = this.#text(c);
          if (text.nodeValue !== child) text.nodeValue = child;
          draw.ignored.set(text, '');
          draw.shells.add(text);
          put(c, text);
        } else {
          // A portal may wrap the live hole in an opaque control subtree.
          if (
            was &&
            was !== node &&
            was.parentElement !== node &&
            was.localName === child.tag &&
            child.children?.includes(0)
          ) {
            write(was, child);
            continue;
          }
          const nested = element(draw.doc, child.tag, c.next);
          draw.shells.add(nested);
          put(c, nested);
          write(nested, child);
          if (!hole || !nested.contains(hole)) draw.ignored.set(nested, '');
          else draw.ignored.delete(nested);
        }
      }
      finish(c);
    };
    write(el, spec, extra);
    return hole as HTMLElement | null;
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
    key: NodeKey,
    value: Extract<NodeJSON, { text: string }>,
    start: number,
    line: Line
  ) {
    const { texts } = this;
    const draw = this.#draw;
    const parts = this.#parts;
    const { text } = value;
    const end = start + text.length;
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
    for (const b of new Set([...cuts.sort((x, y) => x - y), end])) {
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
        const saved = texts.get(id);
        const shown = part + pad;
        const node =
          saved && !draw.leaves.has(saved) ? saved : this.#text(into, shown);
        draw.ignored.delete(node);
        if (node.data !== shown) node.data = shown;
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
        const node = this.#text(inner);
        if (node.data !== HOME) node.data = HOME;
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
    const draw = this.#draw;
    const extras = this.#extras;
    const state = this.#state;
    const { hooks } = draw;
    const { nodes } = state.schema;
    const rows: Row[] = [];
    const iter = state.doc.nodes(range)[Symbol.iterator]();
    let step = iter.next();
    const visit = (row?: Row, c?: Cursor, line?: Line) => {
      if (step.done) return;
      const [key, before, value] = step.value;
      const { pos: start } = before;
      const known = row && c && !line && draw.rows.get(key);
      if (known && this.kept.delete(known)) {
        step = iter.next(true);
        put(c, known.host);
        known.up = row;
        row.rows.push(known);
        return;
      }
      step = iter.next();
      if (!value.children) {
        if (c && line) this.#leaf(c, key, value, start, line);
        return;
      }
      const end = start + widthOf(state, value);
      const look = row ? undefined : extras.looks.get(key);
      if (!row) this.#parts = look?.parts ?? [];
      const skip = () => {
        while (!step.done && step.value[1].pos < end) step = iter.next();
      };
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
      const at =
        row && line
          ? row
          : new Row(
              draw.place,
              key,
              value,
              start,
              end - start,
              el,
              row ? extras.look(start, end) : (look?.text ?? '')
            );
      if (at !== row) {
        this.slots = at.slots;
        draw.rows.set(key, at).set(el, at);
        at.up = row;
        row?.rows.push(at);
      }
      const fold = this.#parts.find(
        (d) =>
          d.kind === 'replace' &&
          d.block &&
          d.range.anchor.pos <= start &&
          d.range.focus.pos >= end
      ) as Of<'replace'> | undefined;
      const content = (h: Cursor) => {
        // An unknown element beside a text is part of its line.
        const isLine =
          value.children.some((n) => n.text !== undefined) ||
          value.children.every((n) => n.type && nodes[n.type]?.inline);
        const slices = draw.slices.get(h.parent)?.map((s) => ({
          ...s,
          c: cursor(s.host, draw.shells),
        }));
        const into = (i: number) =>
          slices?.find((s) => s.from <= i && i < s.to)?.c ?? h;
        const lead = into(0);
        const texts = value.children.map(
          (n) =>
            (n.text as string | undefined) ?? '\uFFFC'.repeat(widthOf(state, n))
        );
        const own = isLine
          ? new Line(at, key, line, lead.parent, start + 1, texts.join(''))
          : undefined;
        if (fold) {
          skip();
          this.widget(lead, fold.key, true);
        } else if (own?.text) {
          let pos = start + 1;
          for (const child of value.children) {
            if (child.text === '') this.#empty(lead, own, pos);
            else visit(at, lead, own);
            pos += widthOf(state, child);
          }
        } else {
          for (let i = 0; !step.done && step.value[1].pos < end - 1; i += 1) {
            visit(at, into(i), own);
          }
          if (own) {
            this.#widgets(lead, own.start, own);
            this.#empty(lead, own, own.start);
          }
        }
        // A link ends before the line around it, so this order keeps ends sorted.
        if (own && !fold) at.lines.push(own);
        for (const s of slices ?? []) finish(s.c);
      };
      const isOpaque = nodes[value.type]?.void || spec.children?.length === 0;
      const extra = extras.attrs.get(key);
      const hole = isOpaque ? null : this.#shell(el, spec, content, extra, was);
      if (!hole) skip();
      if (isOpaque) {
        if (!was?.portal && spec.children) {
          this.#shell(el, spec, () => {}, extra);
        } else attributes(el, merged(spec.attrs, extra));
      }
      if (
        hole ||
        spec.children?.some(
          (part) => typeof part === 'object' && part.children?.includes(0)
        )
      ) {
        el.removeAttribute('contenteditable');
      } else el.contentEditable = 'false';
      if (line) draw.ignored.set(el, '\uFFFC'.repeat(end - start));
      else if (hole) draw.ignored.delete(el);
      else draw.ignored.set(el, '\uFFFC');
      this.#attach(key, key, el, hole);
      this.slots = slots;
      if (!row) rows.push(at);
    };
    while (!step.done) visit();
    return rows;
  }
}

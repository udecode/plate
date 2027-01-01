// One drawing pass: turns blocks into rows, in the elements and texts that showed them before.
import type {
  DOMPart,
  DOMSpec,
  EditorState,
  NodeJSON,
  NodeKey,
} from '../../model';
import { type Over, Overs } from '../../model/overs';
import type { NodeView, ViewHooks } from '../../view/types';
import {
  attributes,
  copyOf,
  type Cursor,
  cursor,
  element,
  finish,
  merged,
  modelOf,
  put,
} from './dom';
import type { Renderer } from './render';
import { Leaf, Line, type PlacedNode, Row, show } from './rows';

export type Slot = {
  /** An element that the view draws alone has only a host. */
  slot: Pick<NodeView, 'host'> & Partial<NodeView>;
  portal: ReturnType<ViewHooks['portal']>;
};
/** Holds the caret in an empty text beside an inline element, where a line break would split the line. */
export const HOME = '\uFEFF';

/** The attributes that parts add to a block. */
export function attrsOf(parts: readonly DOMPart[]) {
  let all: DOMSpec['attrs'];
  for (const d of parts) {
    if (d.kind !== 'node') continue;
    all = merged(
      merged(all, d.attrs),
      d.class ? { class: d.class } : undefined
    );
  }
  return all;
}

export class Pass {
  /** Slots, elements and texts of the rows that are drawn again. */
  readonly old = new Map<string, Slot>();
  readonly texts = new Map<string, Text>();
  readonly next = new Map<string, Slot>();
  /** Rows inside the ones that are drawn again, which stay as they are. */
  readonly kept = new Map<NodeKey, Row>();
  /** Where the slots of the part being drawn are listed. */
  slots: string[] = [];
  /** What the row that is being drawn shows over its text. */
  #overs = new Overs();
  #adopted: ChildNode | null;
  readonly #draw: Renderer;
  readonly #state: EditorState;
  constructor(draw: Renderer, state: EditorState) {
    this.#draw = draw;
    this.#state = state;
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
  /** The text that comes next, or a new one. One that is right where it is stays, however far an edit moved its place. */
  #text(c: Cursor, data: string, saved?: Text) {
    const next = c.next?.nodeType === 3 ? (c.next as Text) : undefined;
    const isRight = next?.data === data && !this.#draw.leaves.has(next);
    const node = isRight ? next : (saved ?? next);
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
    const around = this.#overs.all.flatMap(({ from, part, to }) =>
      'spec' in part && from <= at && (at < to || to === line.end)
        ? part.spec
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
    const text = value.text as string;
    const end = start + size;
    const drawn = draw.hooks.spec(value, key);
    let spec = drawn;
    if (spec.children?.length === 1 && spec.children[0] === text) {
      spec = { ...spec, children: [0] };
    }
    for (const [a, b, over] of this.#overs.pieces(start, end)) {
      this.#widgets(c, a, line);
      const wrappers: DOMSpec[] = [];
      let fold: Over | undefined;
      for (const each of over) {
        if ('spec' in each.part) wrappers.push(each.part.spec);
        else fold ??= each;
      }
      if (fold && 'key' in fold.part) {
        const hidden = line.text.slice(
          Math.max(0, fold.from - line.start),
          fold.to - line.start
        );
        this.widget(c, fold.part.key, false, hidden);
        continue;
      }
      if (spec.tag !== '#text') wrappers.push(spec);
      this.#wrap(c, wrappers, (into) => {
        const part = text.slice(a - start, b - start);
        // The page shows a last empty line only when something follows its line break.
        const pad =
          b === line.end && !line.parent && part.endsWith('\n') ? '\n' : '';
        const id = a === start ? key : `${key}:${a - start}`;
        const saved = texts.get(id);
        const isFree = saved && !draw.leaves.has(saved);
        const node = this.#text(into, part + pad, isFree ? saved : undefined);
        draw.ignored.delete(node);
        draw.leaves.set(node, new Leaf(line, id, node, a, b, pad, drawn));
        put(into, node);
      });
    }
    this.#widgets(c, end, line);
  }
  /** Draws the inline widgets at a place. */
  #widgets(c: Cursor, pos: number, line: Line) {
    for (const key of this.#overs.widgets.get(pos) ?? []) {
      this.#held(c, pos, line, (h) => {
        this.widget(h, key, false);
      });
    }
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
        draw.leaves.set(
          node,
          new Leaf(line, `home:${pos}`, node, pos, pos, HOME)
        );
      } else {
        put(inner, element(draw.doc, 'br', inner.next));
        line.gap = gap;
      }
      finish(inner);
    });
  }
  /** Draws an element that needs only its spec, and that nothing on the page showed. Most of a new page is that. */
  #copy(
    at: PlacedNode,
    parts: readonly DOMPart[],
    spec: DOMSpec,
    model: HTMLElement,
    c?: Cursor,
    up?: Row
  ): Row | undefined {
    const draw = this.#draw;
    const { nodes } = this.#state.schema;
    const { node } = at;
    const kids = node.children as readonly NodeJSON[];
    const [first] = kids;
    if (!first) return undefined;
    const isLine = first.text !== undefined;
    const inside = !isLine || this.texts.size ? at.inside() : [];
    // The caret stays in the text that it is in.
    if (isLine && inside.some((each) => this.texts.has(each.key))) {
      return undefined;
    }
    const [el, hole] = copyOf(model);
    if (isLine) {
      for (const kid of kids) {
        const { text } = kid;
        if (typeof text !== 'string' || !text || text.endsWith('\n')) {
          return undefined;
        }
        const look = draw.hooks.spec(kid);
        const mark = look.tag === '#text' ? hole : modelOf(draw.doc, look);
        if (!mark) return undefined;
        const [outer, into] = mark === hole ? [] : copyOf(mark);
        into?.append(text);
        hole.append(outer ?? text);
      }
    } else if (kids.some(({ type }) => !type || nodes[type]?.inline)) {
      return undefined;
    }
    if (c) put(c, el);
    const row = new Row(draw, at, el, parts, spec, up);
    if (isLine) row.hole = hole;
    else {
      const h = cursor(hole);
      for (const each of inside) this.row(each, row, h);
    }
    return row;
  }
  /** Draws an element, in the block around it or in a line of that. */
  row(at: PlacedNode, up?: Row, c?: Cursor, line?: Line): Row {
    const draw = this.#draw;
    const { hooks } = draw;
    const { nodes } = this.#state.schema;
    const { key, node: value, pos: start, size } = at;
    const type = value.type as string;
    const known = up && !line && this.kept.get(key);
    if (known && c) {
      this.kept.delete(key);
      put(c, known.host);
      known.up = up;
      up.push(known);
      return known;
    }
    const parts = draw.parts(value, key, up?.value);
    if (!line) this.#overs = new Overs(parts, start + 1);
    const spec = hooks.spec(value, key);
    const isPortal = hooks.drawn?.has(type) ?? true;
    const isVoid = nodes[type]?.void;
    const adopted = this.#adopted;
    const was = this.old.get(key);
    /** What the page held here before the first draw. */
    const there = draw.isFirst ? (c ? c.next : adopted) : null;
    const model =
      !parts.length &&
      !line &&
      !was &&
      !there &&
      !isPortal &&
      !isVoid &&
      modelOf(draw.doc, spec);
    const copy = model && this.#copy(at, parts, spec, model, c, up);
    if (copy) return copy;
    if (!c && adopted) this.#adopted = adopted.nextSibling;
    const el = element(draw.doc, spec.tag, was?.slot.host ?? there);
    if (c) put(c, el);
    const { slots } = this;
    const row = line?.row ?? new Row(draw, at, el, parts, spec, up);
    if (line) show(el, { key, row });
    else {
      row.slots = [];
      this.slots = row.slots;
      row.lines = [];
      if (parts.some((d) => d.kind === 'replace')) draw.folded.add(row);
    }
    const fold = parts.find((d) => d.kind === 'replace' && d.block) as
      | Extract<DOMPart, { kind: 'replace' }>
      | undefined;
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
          if (each.node.type) this.row(each, row, into(own ? 0 : i), own);
          else if (own && each.size) this.#leaf(lead, each, own);
          else if (own) this.#empty(lead, own, each.pos);
        }
      }
      // A link ends before the line around it, so this order keeps ends sorted.
      if (own && !fold) row.lines.push(own);
      for (const s of slices ?? []) finish(s.c);
    };
    const held = was?.portal && was.slot.contentDOM;
    // An element in a line has attributes of its own, and all else is of the block around it.
    const extra = attrsOf(parts);
    let hole: HTMLElement | null = null;
    if (!isVoid && spec.children?.length !== 0) {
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
    if (hole && !line) draw.ignored.delete(el);
    else draw.ignored.set(el, '\uFFFC'.repeat(line ? size : 1));
    if (isPortal) this.#attach(key, key, el, hole);
    else if (line) {
      this.slots.push(key);
      this.next.set(key, { slot: { host: el }, portal: null });
    }
    this.slots = slots;
    return row;
  }
}

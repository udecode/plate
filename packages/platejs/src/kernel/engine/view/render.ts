// The rows of a view: which of them a change draws again, and how places in them map to the document.
import type { Doc, EditorState, NodeKey, Point, Span } from '../../model';
import { widthOf } from '../../model/slice';
import type { ContentSlice, Decoration, ViewHooks } from '../../view/types';
import { advance, attributes, cursor, finish, put, settle } from './dom';
import { ordered, point, required, span } from './edit';
import {
  type Extras,
  HOME,
  type Look,
  type Of,
  type Part as Inside,
  Pass,
  type Slot,
} from './pass';
import {
  type Leaf,
  type Line,
  type Place,
  type Row,
  blockAt,
  firstNot,
} from './rows';
import type { Viewport } from './viewport';

type Part = Row | Span;
/** What comes in place of the rows `from` to `to` on the page, and at which index it starts then. */
interface Run {
  readonly from: number;
  readonly to: number;
  readonly start: number;
  readonly parts: readonly Part[];
}
const isRow = (part: Part): part is Row => 'host' in part;
/**
 * From this many rows on, the page holds them in chunks, and the browser lays out only the chunks near the viewport.
 */
const CHUNKED = 1000;
const CHUNK = 500;
const keyOf = (v: unknown): string => {
  if (v && typeof v === 'object') {
    const b = Array.isArray(v) ? '[]' : '{}';
    return `${b[0]}${Object.entries(v).map(([k, x]) => `${k.length}:${k}${keyOf(x)}`)}${b[1]}`;
  }
  const s = String(v);
  return `${typeof v}:${s.length}:${s}`;
};

function midPair(text: string, offset: number) {
  return (
    /[\uD800-\uDBFF]/.test(text.charAt(offset - 1)) &&
    /[\uDC00-\uDFFF]/.test(text.charAt(offset))
  );
}
export class Renderer {
  readonly slots = new Map<string, Slot>();
  /** Slots of the widgets that stand between rows. */
  #between: string[] = [];
  readonly leaves = new WeakMap<Node, Leaf>();
  /** Nodes that hold no text of the document, with what they stand for. */
  readonly ignored = new WeakMap<Node, string>();
  readonly homes = new WeakSet<Node>();
  /** Texts drawn with one more line break than they hold. */
  readonly tails = new WeakSet<Node>();
  readonly shells = new WeakSet<Node>();
  /** Elements that the host draws in. */
  readonly portals = new WeakSet<Node>();
  readonly slices = new WeakMap<HTMLElement, readonly ContentSlice[]>();
  /** The elements that hold rows, and whether they are on the screen. */
  readonly chunks = new WeakMap<Node, boolean>();
  #isChunked = false;
  #sight: IntersectionObserver | undefined;
  #caret: Node | null = null;
  /** Elements of rows that left the window, for rows that come into it. */
  readonly pool: HTMLElement[] = [];
  readonly place: Place;
  readonly doc: Document;
  isFirst = true;
  folds: ReadonlyArray<Of<'replace'>> = [];
  /** The blocks on the page, by key and by element. */
  readonly rows = new Map<Node | NodeKey, Row>();
  readonly #broken = new Set<Row>();
  #isBroken = false;
  /** Rows that decorations changed. */
  #adorned: Row[] = [];
  /** The row that an input method writes in. It counts in the document from before that. */
  #island: Row | undefined;
  readonly host: HTMLElement;
  readonly hooks: ViewHooks;
  readonly viewport: Viewport;
  constructor(
    host: HTMLElement,
    hooks: ViewHooks,
    viewport: Viewport,
    doc: Doc
  ) {
    this.host = host;
    this.hooks = hooks;
    this.viewport = viewport;
    this.doc = host.ownerDocument;
    this.place = { doc };
  }
  destroy() {
    this.#sight?.disconnect();
    for (const { slot, portal } of this.slots.values()) {
      if (!portal) continue;
      portal.destroy();
      slot.host.remove();
    }
    this.slots.clear();
    this.rows.clear();
    this.viewport.rows = [];
    this.pool.length = 0;
  }
  /** The innermost block around a node. */
  rowOf(node: Node) {
    const at = this.up(node, this.rows);
    return at && this.rows.get(at);
  }
  /** The nearest node around another one in the host that is one of these. */
  up(node: Node | null, known: { has(node: Node): boolean }) {
    let at = node;
    while (at && !known.has(at)) at = at === this.host ? null : at.parentNode;
    return at;
  }
  /** The lines in some rows, in order. */
  *lines(rows: readonly Row[] = this.viewport.rows): Generator<Line, void> {
    for (const row of rows) {
      yield* this.lines(row.rows);
      yield* row.lines;
    }
  }
  #linesAt(node: Node) {
    const row = this.rowOf(node);
    return row ? [...this.lines([row])] : [];
  }
  lineOf(node: Node) {
    return this.rowOf(node)?.lines.find((l) => l.hole.contains(node));
  }
  /**
   * The elements in a line that components draw and that a range has an edge of. There a browser can write next to the
   * content of the component, and it takes the elements of the component away with the last letter.
   */
  beside(range: Span | null) {
    if (!range) return [];
    const { anchor, focus } = range;
    let row = this.lineAt(anchor)?.row;
    while (row?.up && focus.pos > row.end) row = row.up;
    const lines = [...this.lines(row ? [row] : [])];
    const isEdge = (at: number) => anchor.pos <= at && focus.pos >= at - 1;
    return lines.flatMap(({ end, key, parent, start }) => {
      const item = this.slots.get(key);
      return parent && item?.portal && (isEdge(start) || isEdge(end + 1))
        ? item.slot.host
        : [];
    });
  }
  /** The line around a place. */
  lineAt({ pos, root }: Point) {
    const { viewport } = this;
    const { doc } = this.place;
    const index =
      root === viewport.root ? blockAt(doc, point(pos, root)) : undefined;
    const key = index !== undefined && viewport.keyAt(doc, index);
    const upTo = <T extends Row | Line>(list: readonly T[]) =>
      list[firstNot(list.length, (i) => required(list[i]).end < pos)];
    let row = key ? this.rows.get(key) : undefined;
    while (row?.rows.length) row = upTo(row.rows);
    let line = row && upTo(row.lines);
    while (line && line.start > pos) line = line.parent;
    return line;
  }
  /** Something other than this renderer changed the page, so the next draw repairs it. */
  changed(target: Node) {
    let row = this.rowOf(target);
    if (!row) this.#isBroken = true;
    for (; row; row = row.up) this.#broken.add(row);
  }
  /** Draws a block again that reads the same in a new document. */
  again(key: NodeKey, doc: Doc) {
    const row = this.rows.get(key);
    if (row && row.value === doc.node(key)?.value) this.changed(row.host);
  }
  /** What decorations do to each row in the drawn ranges. A row whose block and look are the same stays as it is. */
  #read(
    state: EditorState,
    spans: readonly Span[],
    decorations: readonly Decoration[]
  ): Extras {
    const { root } = this.viewport;
    const { doc } = state;
    const last = point(doc.size(root), root, -1);
    let folds: Array<Of<'replace'>> = [];
    const attrs = new Map<NodeKey, Record<string, string>>();
    const looks = new Map<NodeKey, Look>();
    type Touch = readonly [a: number, b: number, what: string];
    const touched: Touch[] = [];
    const lookOf = ([a, b, what]: Touch, start: number, end: number) =>
      `${Math.max(a - start, 0)},${Math.min(b, end) - start},${a >= start},${what};`;
    const touch = (range: Span, what: unknown, part?: Inside) => {
      const { pos: a } = range.anchor;
      const { pos: b } = range.focus;
      const one: Touch = [a, b, keyOf(what)];
      touched.push(one);
      for (const { anchor, focus } of spans) {
        const lo = Math.max(a, anchor.pos);
        const hi = Math.min(b, focus.pos);
        if (lo > hi || (lo === hi && a !== b)) continue;
        const index = blockAt(doc, point(lo, root));
        const from = index !== undefined && doc.point([index], 0, root);
        if (!from) continue;
        const blocks = doc.nodes(span(from, last))[Symbol.iterator]();
        for (let step = blocks.next(); !step.done; step = blocks.next(true)) {
          const [key, { pos: start }, value] = step.value;
          if (a === b ? start > hi : start >= hi) break;
          const look = looks.get(key) ?? { text: '', parts: [] };
          look.text += lookOf(one, start, start + widthOf(state, value));
          if (part) look.parts.push(part);
          looks.set(key, look);
        }
      }
    };
    for (const d of decorations) {
      if (d.kind === 'node') {
        const at = doc.node(d.node)?.at;
        if (!at || at.root !== root) continue;
        attrs.set(d.node, { ...attrs.get(d.node), ...d.attrs });
        touch(span(at), [d.node, d.attrs]);
      } else if (d.kind === 'mark' && d.range.anchor.root === root) {
        const mark = { ...d, range: ordered(d.range) };
        touch(mark.range, d.spec, mark);
      } else if (d.kind === 'widget' && !d.block && d.at.root === root) {
        touch(span(d.at), d.key, d);
      } else if (d.kind === 'replace' && d.range.anchor.root === root) {
        folds.push({ ...d, range: ordered(d.range) });
      }
    }
    const isHidden = (range: Span) =>
      folds.some(
        (d) =>
          d.block &&
          d.range.anchor.pos <= range.anchor.pos &&
          d.range.focus.pos >= range.focus.pos
      );
    // Something has to be on the page for the caret to go to.
    if (spans.every(isHidden)) folds = folds.filter((d) => !d.block);
    for (const d of folds) touch(d.range, [d.key, d.block, d.atomic], d);
    this.folds = folds;
    const look = (start: number, end: number) =>
      touched
        .filter(([a, b]) => a <= end && b >= start)
        .map((one) => lookOf(one, start, end))
        .join('');
    return { attrs, looks, look };
  }
  /** The rows that still show their block, and the ranges to draw around them. */
  #plan(
    state: EditorState,
    spans: readonly Span[],
    looks: Extras['looks'],
    island: Row | undefined
  ) {
    const { root, rows } = this.viewport;
    const { doc } = state;
    const known = rows
      .flatMap((row) => {
        const node =
          this.#broken.has(row) && row !== island ? null : doc.node(row.key);
        return node &&
          node.at.root === root &&
          (node.value === row.value || row === island)
          ? [
              {
                row,
                pos: node.at.pos,
                size: row === island ? widthOf(state, node.value) : row.size,
              },
            ]
          : [];
      })
      .sort((a, b) => a.pos - b.pos);
    const parts: Part[] = [];
    let next = 0;
    for (const { anchor, focus } of spans) {
      let { pos } = anchor;
      const upTo = (end: number) => {
        if (pos < end) {
          parts.push(span(point(pos, root), point(end, root, -1)));
        }
      };
      for (
        let one = known[next];
        one && one.pos < focus.pos;
        one = known[next]
      ) {
        next += 1;
        const { row } = one;
        if (
          one.pos < pos ||
          (row !== island && row.look !== (looks.get(row.key)?.text ?? '')) ||
          // A row right after another one is a row still. Any other can have moved into a block.
          (one.pos !== pos && doc.resolve(point(one.pos, root)).length)
        ) {
          continue;
        }
        upTo(one.pos);
        parts.push(row);
        pos = one.pos + one.size;
      }
      upTo(focus.pos);
    }
    return parts;
  }
  /**
   * What to put between the rows that stay, in order: a run for each place where the document on the page and the new one
   * differ, and for each row that decorations or the page changed.
   */
  #runs(before: Doc, doc: Doc, looks: Extras['looks']): Run[] {
    const { root } = this.viewport;
    const again = new Set([...this.#broken].filter((row) => !row.up));
    for (const row of this.#adorned) {
      if (row.look !== (looks.get(row.key)?.text ?? '')) again.add(row);
    }
    for (const [key, { text }] of looks) {
      const row = this.rows.get(key);
      if (row && row.look !== text) again.add(row);
    }
    const moved = doc.splices(before, root);
    const runs = [...moved];
    let next = 0;
    let by = 0;
    for (const { index } of [...again].sort((a, b) => a.index - b.index)) {
      let run = moved[next];
      while (run && run[1] <= index) {
        by = run[3] - run[1];
        next += 1;
        run = moved[next];
      }
      if (run && run[0] <= index) continue;
      runs.push([index, index + 1, index + by, index + by + 1]);
    }
    return runs
      .sort(([a], [b]) => a - b)
      .map(([from, to, start, end]) => {
        const parts: Part[] = [];
        for (let i = start; i < end; i += 1) {
          const at = required(doc.point([i], 0, root));
          const [found] = doc.nodes(span(at, point(at.pos + 1, root, -1)));
          const [key, , value] = required(found);
          const row = this.rows.get(key);
          parts.push(
            row?.value === value && !row.up && !again.has(row)
              ? row
              : span(
                  at,
                  doc.point([i + 1], 0, root, -1) ??
                    point(doc.size(root), root, -1)
                )
          );
        }
        return { from, to, start, parts };
      });
  }
  draw(
    state: EditorState,
    spans: readonly Span[],
    decorations: readonly Decoration[],
    isStale: boolean,
    island?: Row
  ) {
    const { hooks, viewport } = this;
    const { rows: prior } = viewport;
    const { doc } = state;
    if (this.#island !== island) {
      if (this.#island) {
        this.#island.place = this.place;
        this.#broken.add(this.#island);
      }
      if (island) island.place = { doc: this.place.doc };
      this.#island = island;
    }
    const { doc: before } = this.place;
    this.place.doc = doc;
    const extras = this.#read(state, spans, decorations);
    const { looks } = extras;
    const blocks = decorations.filter(
      (d) => d.kind === 'widget' && d.block && d.at.root === viewport.root
    ) as Array<Of<'widget'>>;
    const canSplice =
      !isStale &&
      prior.length > 0 &&
      spans.length > 0 &&
      !hooks.viewport &&
      !island &&
      !this.#isBroken &&
      !blocks.length &&
      !this.#between.length;
    const runs = canSplice
      ? this.#runs(before, doc, looks)
      : [
          {
            from: 0,
            to: prior.length,
            start: 0,
            parts:
              isStale && !island
                ? spans
                : this.#plan(state, spans, looks, island),
          },
        ];
    const pass = new Pass(this, state, extras);
    const release = (ids: readonly string[]) => {
      for (const id of ids) {
        const item = this.slots.get(id);
        if (item) pass.old.set(id, item);
      }
    };
    const retire = (row: Row) => {
      release(row.slots);
      this.rows.delete(row.key);
      this.rows.delete(row.host);
      for (const { leaves } of row.lines) {
        for (const l of leaves) {
          pass.texts.set(l.id, l.node);
          this.leaves.delete(l.node);
        }
      }
      const now = isStale ? undefined : doc.node(row.key)?.value.children;
      const same = new Set(now);
      for (const inner of row.rows) {
        if (
          same.has(inner.value) &&
          !this.#broken.has(inner) &&
          inner.look === (looks.size ? extras.look(inner.start, inner.end) : '')
        ) {
          pass.kept.add(inner);
          continue;
        }
        retire(inner);
        // The blocks after one that is gone stay where they are.
        if (now && !doc.node(inner.key)) inner.host.remove();
      }
    };
    const kept = new Set(runs.flatMap(({ parts }) => parts));
    const gone = runs
      .flatMap(({ from, to }) => prior.slice(from, to))
      .filter((row) => !kept.has(row));
    release(this.#between);
    for (const row of gone) retire(row);
    let done = 0;
    const rows = runs
      .flatMap(({ from, to, parts }) => {
        const stay = prior.slice(done, from);
        done = to;
        return [
          ...stay,
          ...parts.flatMap((part) => (isRow(part) ? part : pass.rows(part))),
        ];
      })
      .concat(prior.slice(done));
    if (hooks.viewport) {
      for (const row of rows) {
        const { at } = required(doc.node(row.key));
        row.index = required(doc.path(at)?.path[0]);
      }
    } else {
      for (const { host } of gone) if (!this.rows.has(host)) host.remove();
    }
    if (island) {
      const { value } = required(doc.node(island.key));
      attributes(island.host, hooks.spec(value, island.key).attrs);
    }
    this.#arrange(pass, rows, blocks, island, runs);
    for (const { key, host } of hooks.viewport ? gone : []) {
      const isFree = pass.old.has(key) && !pass.old.get(key)?.portal;
      if (isFree && this.pool.length < rows.length) this.pool.push(host);
    }
    // The rows around these left the window.
    for (const row of pass.kept) retire(row);
    for (const [id, item] of pass.old) {
      this.slots.delete(id);
      item.portal?.destroy();
    }
    for (const [id, item] of pass.next) this.slots.set(id, item);
    for (const item of pass.next.values()) item.portal?.update(state);
    this.#adorned = [...looks.keys()].flatMap(
      (key) => this.rows.get(key) ?? []
    );
    // What an input method did to the blocks in its row is put right when it ends.
    for (let row of this.#broken) {
      const broken = row;
      while (row.up) row = row.up;
      if (row !== island) this.#broken.delete(broken);
    }
    this.#isBroken = false;
    this.isFirst = false;
  }
  /** Puts the rows in order, with block widgets between them. */
  #arrange(
    pass: Pass,
    rows: Row[],
    blocks: ReadonlyArray<Of<'widget'>>,
    island: Row | undefined,
    runs: readonly Run[]
  ) {
    const { chunks, host, viewport } = this;
    const { rows: prior, root } = viewport;
    // A row can move under a different parent while descendants are being assembled.
    const top = cursor(host);
    /** Where the next row goes: in the host, or in a chunk with so many rows. */
    let at = top;
    let size = 0;
    let most = CHUNK;
    const between: string[] = [];
    pass.slots = between;
    let index = 0;
    const open = (chunk: Node, tail?: ChildNode | null) => {
      if (at !== top && !tail) finish(at);
      put(top, chunk);
      at = { ...cursor(chunk as HTMLElement), stop: top.stop };
      for (let n = tail; n;) {
        const after = n.nextSibling;
        put(at, n);
        n = after;
      }
      if (tail) advance(at, chunk.firstChild);
      size = chunk.childNodes.length;
    };
    const place = (node: Node) => {
      // Never reinsert the composing row, even when the previous window moves past it.
      const isHeld = node === island?.host;
      const { parentNode: home } = node;
      if (this.#isChunked) {
        settle(top);
        const next: Node | null = top.next;
        const chunk = isHeld ? home : next;
        if (
          chunk &&
          chunk !== at.parent &&
          chunks.has(chunk) &&
          (at === top || (home === next && !(at.next && at.stop)) || isHeld)
        ) {
          finish(top, chunk);
          open(chunk);
        }
        if (at === top || (home !== at.parent && size >= most)) {
          const made = this.doc.createElement('div');
          made.setAttribute('data-editor-chunk', '');
          made.style.containIntrinsicSize = `auto ${CHUNK * 28}px`;
          chunks.set(made, false);
          this.#sight ??= new IntersectionObserver((entries) => {
            for (const entry of entries) {
              chunks.set(entry.target, entry.isIntersecting);
            }
            this.show();
          });
          this.#sight.observe(made);
          open(made, at === top ? null : at.next);
        }
        if (home !== at.parent) size += 1;
      }
      const row = rows[index];
      if (row?.host === node) {
        for (const { at: spot, key } of blocks) {
          if (spot.pos >= row.start && spot.pos < row.end) {
            pass.widget(at, key, true);
          }
        }
        index += 1;
      }
      if (isHeld && home === at.parent) finish(at, node);
      put(at, node);
    };
    if (this.hooks.viewport) viewport.layout(rows, place);
    else {
      viewport.rows = rows;
      viewport.counts = { visible: rows.length, overscan: 0, pinned: 0 };
      const [first] = runs;
      const last = runs.at(-1);
      if (!first || !last) return;
      const by = rows.length - prior.length;
      let end = last.to + by;
      index = first.start;
      const isChunked = island ? this.#isChunked : rows.length >= CHUNKED;
      if (isChunked !== this.#isChunked) {
        this.#isChunked = isChunked;
        index = 0;
        end = rows.length;
      }
      this.#sweep();
      const before = rows[index - 1]?.host;
      top.stop = rows[end]?.host;
      if (before) {
        if (isChunked) {
          top.next = before.parentNode as Element;
          open(top.next);
        }
        advance(at, before.nextSibling);
      }
      if (before || top.stop) most *= 2;
      const start = index;
      for (const { host: node } of rows.slice(index, end)) place(node);
      for (const [i, row] of rows
        .slice(start, by ? undefined : end)
        .entries()) {
        row.index = start + i;
      }
    }
    for (const { at: spot, key } of blocks) {
      if (spot.pos === this.place.doc.size(root)) pass.widget(at, key, true);
    }
    finish(at);
    if (!top.stop) finish(top);
    this.#sweep();
    this.#between = between;
  }
  /** Takes the chunks off the page whose last row left. */
  #sweep() {
    if (!this.#isChunked) return;
    for (const el of [...this.host.children]) {
      if (this.chunks.has(el) && !el.firstChild) el.remove();
    }
  }
  /**
   * Lets the browser skip the layout of chunks. The ones on the screen would cut off what hangs outside of them, such as
   * a handle beside a block. A caret cannot move into a chunk without layout, so the ones next to it have one, and the
   * last one.
   */
  show(caret = this.#caret) {
    this.#caret = caret;
    if (!this.#isChunked) return;
    for (const el of this.host.children) {
      const { nextSibling: next, previousSibling: before } = el;
      const isSeen = this.chunks.get(el);
      if (isSeen === undefined) continue;
      (el as HTMLElement).style.contentVisibility =
        !next ||
        isSeen ||
        before?.contains(caret) ||
        el.contains(caret) ||
        next.contains(caret)
          ? 'visible'
          : 'auto';
    }
  }
  expandAtomic(selection: Span): Span {
    let { anchor, focus } = ordered(selection);
    for (const fold of this.folds) {
      if (
        !fold.atomic ||
        fold.range.focus.pos <= anchor.pos ||
        fold.range.anchor.pos >= focus.pos
      ) {
        continue;
      }
      if (fold.range.anchor.pos < anchor.pos) ({ anchor } = fold.range);
      if (fold.range.focus.pos > focus.pos) ({ focus } = fold.range);
    }
    return { anchor, focus };
  }
  /** The text of a line as the page has it now, up to a place in it. */
  textOf(line: Line, until?: Node, offset = 0) {
    let text = '';
    const visit = (node: Node): boolean => {
      if (node !== line.hole) {
        const hidden = this.ignored.get(node);
        if (
          hidden !== undefined ||
          (node.nodeType === 1 &&
            (node as Element).getAttribute('contenteditable') === 'false')
        ) {
          text += hidden ?? '';
          return !!until && node.contains(until);
        }
      }
      if (node.nodeType === 3) {
        const data = node.nodeValue ?? '';
        const value = this.tails.has(node) ? data.replace(/\n$/, '') : data;
        const part = node === until ? value.slice(0, offset) : value;
        text += this.homes.has(node) ? part.replace(HOME, '') : part;
      } else {
        for (const [i, child] of node.childNodes.entries()) {
          if ((node === until && i === offset) || visit(child)) return true;
        }
      }
      return node === until;
    };
    visit(line.hole);
    return text.replaceAll('\u00A0', ' ');
  }
  toDOM(at: Point): readonly [Node, number] | null {
    const { root, rows } = this.viewport;
    const { doc } = this.place;
    const { pos } = at;
    if (at.root !== root || !Number.isSafeInteger(pos)) return null;
    const line = this.lineAt(at);
    if (line) {
      const candidates = line.leaves.filter(
        (l) => l.start <= pos && pos <= l.end
      );
      const leaf = at.assoc === 1 ? candidates.at(-1) : candidates[0];
      if (leaf) {
        const offset = this.homes.has(leaf.node) ? 1 : pos - leaf.start;
        if (midPair(leaf.node.data, offset)) return null;
        return [leaf.node, offset];
      }
      if (!line.text.length) return [line.gap ?? line.hole, 0];
      if (pos === line.start) return [line.hole, 0];
      if (pos === line.end) return [line.hole, line.hole.childNodes.length];
    }
    if (pos < 0 || pos > doc.size(root) || doc.resolve(at).length) return null;
    const [first] = doc.nodes(
      span(point(pos, root), point(Math.min(pos + 1, doc.size(root)), root, -1))
    );
    const row = first && this.rows.get(first[0]);
    const before = row ? undefined : rows.findLast((each) => each.end === pos);
    const { host } = row ?? before ?? {};
    if (!host) return null;
    const { parentNode: home } = host as { parentNode: ParentNode };
    return [home, [...home.childNodes].indexOf(host) + Number(!row)];
  }
  fromDOM(node: Node, offset: number, assoc: -1 | 1) {
    const leaf = this.leaves.get(node);
    const { root } = this.viewport;
    if (leaf) {
      return midPair(leaf.node.data, offset)
        ? null
        : point(Math.min(leaf.start + offset, leaf.end), root, assoc);
    }
    const line = this.lineOf(node);
    if (line) {
      return point(
        line.start + this.textOf(line, node, offset).length,
        root,
        node.firstChild ? assoc : -1
      );
    }
    const rowIn = (
      at: Node | null | undefined,
      side: 'firstChild' | 'lastChild'
    ) => (at && this.chunks.has(at) ? at[side] : at);
    const child = rowIn(node.childNodes[offset], 'firstChild');
    // A link comes before the line around it, which starts earlier.
    const after =
      child &&
      this.#linesAt(child).find(
        ({ hole, parent }) =>
          child.contains(hole) && !child.contains(parent?.hole ?? null)
      );
    const previous = rowIn(node.childNodes[offset - 1], 'lastChild');
    const before =
      previous &&
      this.#linesAt(previous).findLast((l) => previous.contains(l.hole));
    if (before && (assoc < 0 || !after)) return point(before.end, root, assoc);
    return after ? point(after.start, root, assoc) : null;
  }
}

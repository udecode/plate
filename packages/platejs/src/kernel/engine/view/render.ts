// The rows of a view: which of them a change draws again, and how places in them map to the document.
import type { Doc, EditorState, NodeKey, Point, Span } from '../../model';
import { widthOf } from '../../model/slice';
import type { ContentSlice, Decoration, ViewHooks } from '../../view/types';
import { advance, attributes, cursor, finish, put } from './dom';
import { ordered, point, required, span } from './edit';
import { type Extras, HOME, type Of, Pass, type Slot } from './pass';
import { type Leaf, type Line, type Place, type Row, blockAt } from './rows';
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
    let at: Node | null = node;
    while (at && at !== this.host && !this.rows.has(at)) at = at.parentNode;
    return at ? this.rows.get(at) : undefined;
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
  /** The top row around a node, or the one after the widget around it. */
  rowNear(node: Node) {
    let at: Node | null = node;
    while (at && at.parentNode !== this.host) at = at.parentNode;
    while (at && !this.rows.has(at)) at = at.nextSibling;
    return at ? this.rows.get(at) : undefined;
  }
  isInPortal(node: Node) {
    let at: Node | null = node;
    while (at && at !== this.host && !this.portals.has(at)) at = at.parentNode;
    return !!at && at !== this.host;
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
    const upTo = <T extends Row | Line>(list: readonly T[]) => {
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (required(list[mid]).end < pos) lo = mid + 1;
        else hi = mid;
      }
      return list[lo];
    };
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
    doc: Doc,
    spans: readonly Span[],
    decorations: readonly Decoration[]
  ): Extras {
    const { root } = this.viewport;
    const marks: Array<Of<'mark'>> = [];
    const widgets: Array<Of<'widget'>> = [];
    let folds: Array<Of<'replace'>> = [];
    const attrs = new Map<NodeKey, Record<string, string>>();
    const looks = new Map<NodeKey, string>();
    type Touch = readonly [a: number, b: number, what: readonly unknown[]];
    const touched: Touch[] = [];
    const lookOf = ([a, b, what]: Touch, start: number, end: number) =>
      JSON.stringify([
        Math.max(a - start, 0),
        Math.min(b, end) - start,
        a >= start,
        ...what,
      ]);
    const touch = (range: Span, what: readonly unknown[]) => {
      const { pos: a } = range.anchor;
      const { pos: b } = range.focus;
      const one: Touch = [a, b, what];
      touched.push(one);
      for (const { anchor, focus } of spans) {
        const lo = Math.max(a, anchor.pos);
        const hi = Math.min(b, focus.pos);
        if (lo > hi || (lo === hi && a !== b)) continue;
        let index = blockAt(doc, point(lo, root));
        while (index !== undefined) {
          const start = doc.point([index], 0, root);
          if (!start || (a === b ? start.pos > hi : start.pos >= hi)) break;
          index += 1;
          const { pos: end } = doc.point([index], 0, root) ?? {
            pos: doc.size(root),
          };
          const [first] = doc.nodes(span(start, point(end, root, -1)));
          if (!first) break;
          looks.set(
            first[0],
            (looks.get(first[0]) ?? '') + lookOf(one, start.pos, end)
          );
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
        marks.push(mark);
        touch(mark.range, [d.spec]);
      } else if (d.kind === 'widget' && d.at.root === root) {
        widgets.push(d);
        if (!d.block) touch(span(d.at), [d.key]);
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
    for (const d of folds) touch(d.range, [d.key, d.block, d.atomic]);
    this.folds = folds;
    const look = (start: number, end: number) =>
      touched
        .filter(([a, b]) => a <= end && b >= start)
        .map((one) => lookOf(one, start, end))
        .join('');
    return { marks, widgets, folds, attrs, looks, look };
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
          (row !== island && row.look !== (looks.get(row.key) ?? '')) ||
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
      if (row.look !== (looks.get(row.key) ?? '')) again.add(row);
    }
    for (const [key, look] of looks) {
      const row = this.rows.get(key);
      if (row && row.look !== look) again.add(row);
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
    if (this.#island && this.#island !== island) {
      this.#island.place = this.place;
      this.#broken.add(this.#island);
    }
    if (island && this.#island !== island) {
      island.place = { doc: this.place.doc };
    }
    this.#island = island;
    const { doc: before } = this.place;
    this.place.doc = doc;
    const extras = this.#read(doc, spans, decorations);
    const { looks } = extras;
    const blocks = extras.widgets.filter((d) => d.block);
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
    const { host, viewport } = this;
    const { rows: prior, root } = viewport;
    // A row can move under a different parent while descendants are being assembled.
    const top = cursor(host);
    const between: string[] = [];
    pass.slots = between;
    let index = 0;
    const place = (node: Node) => {
      const row = rows[index];
      if (row?.host === node) {
        for (const { at, key } of blocks) {
          if (at.pos >= row.start && at.pos < row.end) {
            pass.widget(top, key, true);
          }
        }
        index += 1;
      }
      // Never reinsert the composing row, even when the previous window moves past it.
      if (node === island?.host && node.parentNode === host) {
        while (top.next && top.next !== node) {
          const stale = top.next;
          top.next = stale.nextSibling;
          stale.remove();
        }
      }
      put(top, node);
    };
    if (this.hooks.viewport) viewport.layout(rows, place);
    else {
      viewport.rows = rows;
      const [first] = runs;
      const last = runs.at(-1);
      if (!first || !last) return;
      const by = rows.length - prior.length;
      const end = last.to + by;
      index = first.start;
      const before = rows[index - 1];
      top.stop = rows[end]?.host;
      advance(top, before ? before.host.nextSibling : host.firstChild);
      for (const { host: node } of rows.slice(index, end)) place(node);
      for (const [i, row] of rows
        .slice(first.start, by ? undefined : end)
        .entries()) {
        row.index = first.start + i;
      }
    }
    for (const { at, key } of blocks) {
      if (at.pos === this.place.doc.size(root)) pass.widget(top, key, true);
    }
    finish(top);
    this.#between = between;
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
      const hidden = this.ignored.get(node);
      if (node !== line.hole && hidden !== undefined) {
        text += hidden;
        return !!until && node.contains(until);
      }
      if (
        node !== line.hole &&
        node.nodeType === 1 &&
        (node as Element).getAttribute('contenteditable') === 'false'
      ) {
        return !!until && node.contains(until);
      }
      if (node.nodeType === 3) {
        const data = node.nodeValue ?? '';
        const value =
          this.tails.has(node) && data.endsWith('\n')
            ? data.slice(0, -1)
            : data;
        const part = node === until ? value.slice(0, offset) : value;
        text += this.homes.has(node) ? part.replace(HOME, '') : part;
      } else {
        let i = 0;
        for (let child = node.firstChild; child; child = child.nextSibling) {
          if ((node === until && i === offset) || visit(child)) return true;
          i += 1;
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
    const index = Array.prototype.indexOf.call(this.host.childNodes, host);
    return [this.host, index + Number(!row)];
  }
  fromDOM(node: Node, offset: number, assoc: -1 | 1) {
    if (!this.host.contains(node)) return null;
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
        node.hasChildNodes() ? assoc : -1
      );
    }
    const child = node.childNodes[offset];
    // A link comes before the line around it, which starts earlier.
    const after =
      child &&
      this.#linesAt(child).find(
        ({ hole, parent }) =>
          child.contains(hole) && !child.contains(parent?.hole ?? null)
      );
    const previous = node.childNodes[offset - 1];
    const before =
      previous &&
      this.#linesAt(previous).findLast((l) => previous.contains(l.hole));
    if (before && (assoc < 0 || !after)) return point(before.end, root, assoc);
    return after ? point(after.start, root, assoc) : null;
  }
}

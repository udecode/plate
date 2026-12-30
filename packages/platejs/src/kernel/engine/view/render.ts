// The rows of a view: which of them a change draws again, and how places in them map to the document.
import type { Doc, EditorState, NodeKey, Point, Span } from '../../model';
import { widthOf } from '../../model/slice';
import type { ContentSlice, Decoration, ViewHooks } from '../../view/types';
import { advance, attributes, cursor, finish, put } from './dom';
import { ordered, point, required, span } from './edit';
import { type Extras, HOME, type Of, Pass, type Slot } from './pass';
import { type Leaf, type Line, type Place, type Row, blockAt } from './rows';
import type { Viewport } from './viewport';

/**
 * What can differ from the last draw. `rows` means the rows of these blocks and no others, `list` means that rows can
 * also have come, gone or moved, and `all` means that the host may draw every block another way.
 */
export interface Changed {
  readonly scope: 'rows' | 'list' | 'all';
  readonly keys: ReadonlySet<NodeKey>;
}
type Part = Row | Span;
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
  private between: string[] = [];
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
  private readonly rows = new Map<Node | NodeKey, Row>();
  private readonly broken = new Set<Row>();
  private isBroken = false;
  /** Rows that decorations changed. */
  private adorned: Row[] = [];
  /** The row that an input method writes in. It counts in the document from before that. */
  private island: Row | undefined;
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
  rowOf(node: Node) {
    let at: Node | null = node;
    while (at && at.parentNode !== this.host) at = at.parentNode;
    return at ? this.rows.get(at) : undefined;
  }
  /** The row around a node, or the one after the widget around it. */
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
    const { lines = [] } = (range && this.lineAt(range.anchor)?.row) ?? {};
    const isEdge = (at: number) =>
      !!range && range.anchor.pos <= at && range.focus.pos >= at - 1;
    return lines.flatMap(({ end, key, parent, start }) => {
      const item = this.slots.get(key);
      return parent && item?.portal && (isEdge(start) || isEdge(end + 1))
        ? item.slot.host
        : [];
    });
  }
  /** The line around a place, or the first one after it in the same row. */
  lineAt({ pos, root }: Point) {
    const { viewport } = this;
    const { doc } = this.place;
    const index =
      root === viewport.root ? blockAt(doc, point(pos, root)) : undefined;
    const key = index !== undefined && viewport.keyAt(doc, index);
    const lines = (key && this.rows.get(key)?.lines) || [];
    let lo = 0;
    let hi = lines.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (required(lines[mid]).end < pos) lo = mid + 1;
      else hi = mid;
    }
    let line: Line | undefined = lines[lo];
    while (line && line.start > pos) line = line.parent;
    return line;
  }
  /** Something other than this renderer changed the page, so the next draw repairs it. */
  changed(target: Node) {
    const row = this.rowOf(target);
    if (row) this.broken.add(row);
    else this.isBroken = true;
  }
  /** What decorations do to each row in the drawn ranges. A row whose block and look are the same stays as it is. */
  private read(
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
    const touch = (range: Span, what: readonly unknown[]) => {
      const { pos: a } = range.anchor;
      const { pos: b } = range.focus;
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
          const look = JSON.stringify([
            Math.max(a - start.pos, 0),
            Math.min(b, end) - start.pos,
            a >= start.pos,
            ...what,
          ]);
          looks.set(first[0], (looks.get(first[0]) ?? '') + look);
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
    return { marks, widgets, folds, attrs, looks };
  }
  /** The rows that still show their block, and the ranges to draw around them. */
  private plan(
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
          this.broken.has(row) && row !== island ? null : doc.node(row.key);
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
  /** The rows to draw again when no row came, went or moved. Null when one did. */
  private targets({ keys }: Changed, doc: Doc, looks: Extras['looks']) {
    const { rows, root } = this.viewport;
    if (
      !rows.length ||
      doc.point([rows.length], 0, root) ||
      !doc.point([rows.length - 1], 0, root)
    ) {
      return null;
    }
    const targets = new Set(this.broken);
    const isGone = (row: Row) => !doc.node(row.key);
    for (const key of keys) {
      const row = this.rows.get(key);
      if (row) targets.add(row);
      else {
        const at = doc.node(key)?.at;
        if (at && at.root === root && !doc.resolve(at).length) return null;
      }
    }
    for (const row of this.adorned) {
      if (row.look !== (looks.get(row.key) ?? '')) targets.add(row);
    }
    for (const [key, look] of looks) {
      const row = this.rows.get(key);
      if (!row) return null;
      if (row.look !== look) targets.add(row);
    }
    return [...targets].some(isGone) ? null : targets;
  }
  draw(
    state: EditorState,
    spans: readonly Span[],
    decorations: readonly Decoration[],
    changed: Changed,
    island?: Row
  ) {
    const { hooks, viewport } = this;
    const { root, rows: prior } = viewport;
    const { doc } = state;
    if (this.island && this.island !== island) {
      this.island.place = this.place;
      this.broken.add(this.island);
    }
    if (island && this.island !== island) {
      island.place = { doc: this.place.doc };
    }
    this.island = island;
    this.place.doc = doc;
    const extras = this.read(doc, spans, decorations);
    const { looks } = extras;
    const blocks = extras.widgets.filter((d) => d.block);
    const inPlace =
      changed.scope === 'rows' &&
      !hooks.viewport &&
      !island &&
      !this.isBroken &&
      !blocks.length &&
      !this.between.length
        ? this.targets(changed, doc, looks)
        : null;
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
    };
    const enter = (row: Row) => {
      this.rows.set(row.key, row).set(row.host, row);
      return row;
    };
    if (inPlace) {
      for (const row of inPlace) retire(row);
      for (const row of inPlace) {
        const { at, value } = required(doc.node(row.key));
        const end = point(at.pos + widthOf(state, value), root, -1);
        const now = enter(required(pass.rows(span(at, end))[0]));
        now.index = row.index;
        prior[row.index] = now;
        if (now.host !== row.host) row.host.replaceWith(now.host);
      }
    } else {
      const parts =
        changed.scope === 'all' && !island
          ? spans
          : this.plan(state, spans, looks, island);
      const kept = new Set<Part>(parts);
      const gone = prior.filter((row) => !kept.has(row));
      release(this.between);
      for (const row of gone) retire(row);
      const rows = parts.flatMap((part) => {
        if (!isRow(part)) return pass.rows(part).map(enter);
        if (hooks.viewport) {
          const { at } = required(doc.node(part.key));
          part.index = required(doc.path(at)?.path[0]);
        }
        return [part];
      });
      if (island) {
        const { value } = required(doc.node(island.key));
        attributes(island.host, hooks.spec(value, island.key).attrs);
      }
      this.arrange(pass, rows, blocks, island);
      for (const { key, host } of hooks.viewport ? gone : []) {
        const isFree = pass.old.has(key) && !pass.old.get(key)?.portal;
        if (isFree && this.pool.length < rows.length) this.pool.push(host);
      }
    }
    for (const [id, item] of pass.old) {
      this.slots.delete(id);
      item.portal?.destroy();
    }
    for (const [id, item] of pass.next) this.slots.set(id, item);
    for (const item of pass.next.values()) item.portal?.update(state);
    this.adorned = [...looks.keys()].flatMap((key) => this.rows.get(key) ?? []);
    this.broken.clear();
    this.isBroken = false;
    this.isFirst = false;
  }
  /** Puts the rows in order, with block widgets between them. */
  private arrange(
    pass: Pass,
    rows: Row[],
    blocks: ReadonlyArray<Of<'widget'>>,
    island: Row | undefined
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
      let end = rows.length;
      if (
        !this.isBroken &&
        !blocks.length &&
        host.childNodes.length === prior.length
      ) {
        while (rows[index] && rows[index] === prior[index]) index += 1;
        const by = prior.length - end;
        while (end > index && rows[end - 1] === prior[end - 1 + by]) end -= 1;
        const before = rows[index - 1];
        top.stop = rows[end]?.host;
        advance(top, before ? before.host.nextSibling : host.firstChild);
      }
      for (const { host: node } of rows.slice(index, end)) place(node);
      for (const [i, row] of rows.entries()) row.index = i;
    }
    for (const { at, key } of blocks) {
      if (at.pos === this.place.doc.size(root)) pass.widget(top, key, true);
    }
    finish(top);
    this.between = between;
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
      this.rowOf(child)?.lines.find(
        ({ hole, parent }) =>
          child.contains(hole) && !child.contains(parent?.hole ?? null)
      );
    const previous = node.childNodes[offset - 1];
    const before =
      previous &&
      this.rowOf(previous)?.lines.findLast((l) => previous.contains(l.hole));
    if (before && (assoc < 0 || !after)) return point(before.end, root, assoc);
    return after ? point(after.start, root, assoc) : null;
  }
}

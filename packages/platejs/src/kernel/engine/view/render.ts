// The rows of a view: which of them a change draws again, and how places in them map to the document.
import type {
  Doc,
  DOMPart,
  EditorState,
  NodeJSON,
  NodeKey,
  Point,
  Span,
} from '../../model';
import { firstNot, isMidSurrogatePair } from '../../model/search';
import type { ContentSlice, ViewHooks } from '../../view/types';
import {
  attributes,
  type Cursor,
  cursor,
  finish,
  merged,
  put,
  resume,
} from './dom';
import { ordered, point, required, span } from './edit';
import { attrsOf, HOME, Pass, type Slot } from './pass';
import {
  Leaf,
  Line,
  type Place,
  type PlacedNode,
  type Row,
  show,
  shownBy,
} from './rows';
import type { Viewport } from './viewport';

type Part = Row | PlacedNode;
/** What comes in place of the rows `from` to `to` on the page, and at which index it starts then. */
interface Run {
  readonly from: number;
  readonly to: number;
  readonly start: number;
  readonly parts: readonly Part[];
}
const isRow = (part: Part): part is Row => 'host' in part;
const NONE: readonly DOMPart[] = [];
interface Fold {
  readonly key: string;
  readonly range: Span;
  readonly atomic: boolean | undefined;
  readonly block: boolean | undefined;
}

export class Renderer {
  readonly slots = new Map<string, Slot>();
  readonly leaves = new WeakMap<Node, Leaf>();
  /** Nodes that hold no text of the document, with what they stand for. */
  readonly ignored = new WeakMap<Node, string>();
  readonly shells = new WeakSet<Node>();
  /** Elements that the host draws in. */
  readonly portals = new WeakSet<Node>();
  readonly slices = new WeakMap<HTMLElement, readonly ContentSlice[]>();
  declare readonly place: Place;
  declare readonly doc: Document;
  isFirst = true;
  /** Rows with something that stands for content. */
  readonly folded = new Set<Row>();
  /** Rows that the page changed. */
  readonly #broken = new Set<Row>();
  /** The node that the page changed since the last draw. Null stands for several. */
  hurt: Node | null = null;
  #isBroken = false;
  /** The row that an input method writes in. It counts in the document from before that. */
  #island: Row | undefined;
  declare readonly host: HTMLElement;
  declare readonly hooks: ViewHooks;
  declare readonly viewport: Viewport;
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
    // Somebody can keep an element, and that must not keep the view.
    const drop = (row: Row) => {
      show(row.host, undefined);
      row.rows.forEach(drop);
    };
    this.viewport.rows.forEach(drop);
    for (const { slot, portal } of this.slots.values()) {
      show(slot.host, undefined);
      portal?.destroy();
      if (portal) slot.host.remove();
    }
    this.slots.clear();
    this.viewport.rows = [];
  }
  /** The innermost element of the document around a node, which can be in the lines of a row. */
  closest(node: Node | null): Node | null {
    let at = node;
    while (at && shownBy(at)?.row.view !== this) at = at.parentNode;
    return at;
  }
  /** The innermost block around a node. */
  rowOf(node: Node) {
    const el = this.closest(node);
    return el ? shownBy(el)?.row : undefined;
  }
  /** The row of a block, by its place in the document that the rows on the page are for. */
  rowAt(key: NodeKey, doc = this.place.doc) {
    const { root, rows } = this.viewport;
    const at = doc.node(key)?.at;
    const path = (at?.root === root && at && doc.path(at)?.path) || [];
    const [top = 0, ...inner] = path;
    let row = rows[firstNot(rows.length, (i) => required(rows[i]).index < top)];
    for (const i of inner) row = row?.rows[i];
    return row?.key === key ? row : undefined;
  }
  /** Finds the texts in a row that was drawn as a copy. */
  index(row: Row, hole: HTMLElement) {
    const { root } = this.viewport;
    const { end, start, value } = row;
    const kids = value.children as ReadonlyArray<{ text: string }>;
    const text = kids.map((kid) => kid.text).join('');
    const line = new Line(row, row.key, undefined, hole, start + 1, text);
    const nodes = this.doc.createTreeWalker(hole, 4);
    for (const [key, { pos }, kid] of row.place.doc.nodes(
      span(point(start + 1, root), point(end - 1, root))
    )) {
      const { text: part } = kid as { text?: string };
      // The blocks around the texts come first.
      if (!part) continue;
      const node = nodes.nextNode() as Text;
      const to = pos + part.length;
      const spec = this.hooks.spec(kid, key);
      this.leaves.set(node, new Leaf(line, key, node, pos, to, '', spec));
    }
    return line;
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
    const upTo = <T extends Row | Line>(list: readonly T[]) =>
      list[firstNot(list.length, (i) => required(list[i]).end < pos)];
    if (root !== viewport.root) return undefined;
    let row = upTo(viewport.rows);
    while (row?.rows.length) row = upTo(row.rows);
    let line: Line | undefined = row && upTo(row.lines);
    while (line && line.start > pos) line = line.parent;
    return line;
  }
  /** Something other than this renderer changed the page, so the next draw repairs it. */
  changed(target: Node) {
    let row = this.rowOf(target);
    if (!row) this.#isBroken = true;
    this.hurt = this.#broken.size && this.hurt !== target ? null : target;
    for (; row; row = row.up) this.#broken.add(row);
  }
  /** Draws a block again that reads the same in a new document. */
  again(key: NodeKey, doc: Doc) {
    // Most blocks that a change names are others now, and to find the row of one takes longer.
    const isSame = this.place.doc.node(key)?.value === doc.node(key)?.value;
    const row = isSame && this.rowAt(key);
    if (row) this.changed(row.host);
  }
  /** The element of a block, or of an element in a line. */
  elementOf(key: NodeKey) {
    return this.rowAt(key)?.host ?? this.slots.get(key)?.slot.host ?? null;
  }
  /** What a block shows besides its content. */
  parts(node: NodeJSON, key: NodeKey, up?: NodeJSON) {
    return this.hooks.parts?.(node, key, up) ?? NONE;
  }
  /** What stands for content. The blocks that one fold closes count as one. */
  get folds() {
    const { root } = this.viewport;
    const folds = new Map<string, Fold>();
    for (const row of this.folded) {
      for (const d of row.parts) {
        if (d.kind !== 'replace') continue;
        const { atomic, block, key } = d;
        const was = folds.get(key)?.range;
        const from = block ? row.start : row.start + 1 + d.from;
        const to = block ? row.end : row.start + 1 + d.to;
        folds.set(key, {
          key,
          atomic,
          block,
          range: span(
            point(Math.min(from, was?.anchor.pos ?? from), root),
            point(Math.max(to, was?.focus.pos ?? to), root, -1)
          ),
        });
      }
    }
    return [...folds.values()];
  }
  /**
   * Which rows on the page come out for which blocks: one for each place where the document on the page and the new one
   * differ, and for each row that is drawn again.
   */
  #runs(before: Doc, doc: Doc, again: ReadonlySet<Row>) {
    const moved = doc.splices(before, this.viewport.root);
    const runs = [...moved];
    for (const { index } of again) {
      const [, end = 0, , to = 0] =
        moved.findLast(([from]) => from <= index) ?? [];
      const now = index + to - end;
      if (index >= end) runs.push([index, index + 1, now, now + 1]);
    }
    return runs.sort(([a], [b]) => a - b);
  }
  /**
   * Writes what changed in one text into the row that shows it, and returns by how much it grew. The row has to be drawn
   * when anything else in it changed, or looks different now.
   */
  #patch(
    row: Row,
    node: NodeJSON,
    up?: NodeJSON,
    isAlike = () => true
  ): number | undefined {
    const { hooks } = this;
    const { doc } = this.place;
    const { key, rows, value } = row;
    const { children: was = [] } = value;
    const { children: now = [] } = node;
    const isOther = (child: NodeJSON, i: number) => child !== was[i];
    const at = now.findIndex(isOther);
    const next = now[at];
    if (
      !next ||
      was.length !== now.length ||
      now.findLastIndex(isOther) > at ||
      row.parts.length ||
      row.hole ||
      row.slots.length
    ) {
      return undefined;
    }
    // A row that is drawn after all would ask for these again, so they come last.
    let parts = NONE;
    const isSame = () => {
      if (!isAlike() || row.spec !== hooks.spec(node, key)) return false;
      parts = this.parts(node, key, up);
      // What a block says of the ones in it can change with any of them.
      return (
        !parts.length &&
        rows.every(
          (each, i) =>
            i === at || each.parts === this.parts(each.value, each.key, node)
        )
      );
    };
    let by: number | undefined;
    const inner = rows[at];
    if (inner) {
      if (doc.node(inner.key)?.value === next) {
        by = this.#patch(inner, next, node, isSame);
      }
    } else {
      const { text } = next;
      const leaves = row.lines[0]?.leaves ?? [];
      const leaf = leaves[at];
      if (
        leaf &&
        // What stands behind the letters is no longer in its place after them.
        !leaf.pad &&
        leaves.length === now.length &&
        this.host.contains(leaf.node) &&
        (!this.#broken.size ||
          (this.hurt === leaf.node && this.textOf(leaf.node) === text)) &&
        typeof text === 'string' &&
        /[^\n]$/.test(text) &&
        isSame() &&
        leaf.spec === hooks.spec(next)
      ) {
        by = text.length - leaf.text.length;
        leaf.text = text;
      }
    }
    if (by === undefined) return undefined;
    row.value = node;
    row.parts = parts;
    row.size += by;
    return by;
  }
  draw(
    state: EditorState,
    spans: readonly Span[],
    isStale: boolean,
    island?: Row
  ) {
    const { hooks, viewport } = this;
    const { rows: prior, root } = viewport;
    const { doc } = state;
    const { doc: before } = this.place;
    if (this.#island !== island) {
      if (this.#island) {
        this.#island.home = this.place;
        this.changed(this.#island.host);
      }
      if (island) island.home = { doc: before };
      this.#island = island;
    }
    this.place.doc = doc;
    /** Rows that their parts or the page changed. */
    const again = new Set(
      [...this.#broken].filter((row) => !row.up && row !== island)
    );
    const moved =
      isStale ||
      !prior.length ||
      !spans.length ||
      hooks.viewport ||
      island ||
      this.#isBroken
        ? undefined
        : this.#runs(before, doc, again);
    /** The rows that can go. */
    const old = moved
      ? moved.flatMap(([from, to]) => prior.slice(from, to))
      : prior;
    let next = 0;
    let places: Map<NodeKey, number> | undefined;
    /** What shows the blocks from one place up to another: rows that stay, and ranges to draw. */
    const partsOf = (from: number, to: number) => {
      const parts: Part[] = [];
      const range = span(point(from, root), point(to, root));
      for (const each of doc.blocks(range)) {
        const { key, node } = each;
        // Most rows are where they were, so few draws need the map.
        if (old[next]?.value !== node) {
          places ??= new Map(old.map((prev, i) => [prev.key, i]));
          next = places.get(key) ?? next;
        }
        const found = old[next];
        const isHere = found?.value === node || found?.key === key;
        if (isHere) next += 1;
        if (
          found &&
          isHere &&
          (found === island ||
            (!found.up &&
              !isStale &&
              ((found.value === node && !again.has(found)) ||
                this.#patch(found, node) !== undefined)))
        ) {
          parts.push(found);
        } else if (node.children) parts.push(each);
      }
      return parts;
    };
    const runs: readonly Run[] = moved?.map(([from, to, start, end]) => ({
      from,
      to,
      start,
      parts: partsOf(
        viewport.boundary(doc, start),
        viewport.boundary(doc, end)
      ),
    })) ?? [
      {
        from: 0,
        to: prior.length,
        start: 0,
        parts: spans.flatMap((s) => partsOf(s.anchor.pos, s.focus.pos)),
      },
    ];
    const pass = new Pass(this, state);
    const retire = (row: Row) => {
      for (const id of row.slots) {
        const item = this.slots.get(id);
        if (!item) continue;
        show(item.slot.host, undefined);
        pass.old.set(id, item);
      }
      if (!pass.old.has(row.key)) {
        pass.old.set(row.key, { slot: row, portal: null });
      }
      show(row.host, undefined);
      this.folded.delete(row);
      for (const { leaves } of row.hole ? [] : row.lines) {
        for (const l of leaves) {
          pass.texts.set(l.id, l.node);
          this.leaves.delete(l.node);
        }
      }
      const value = isStale ? undefined : doc.node(row.key)?.value;
      const now = value?.children;
      const same = new Set(now);
      for (const inner of row.rows) {
        if (
          same.has(inner.value) &&
          !this.#broken.has(inner) &&
          inner.parts === this.parts(inner.value, inner.key, value)
        ) {
          pass.kept.set(inner.key, inner);
          continue;
        }
        retire(inner);
        // The blocks after one that is gone stay where they are.
        if (now && !doc.node(inner.key)) inner.host.remove();
      }
    };
    const kept = new Set(runs.flatMap(({ parts }) => parts));
    const gone = old.filter((row) => !kept.has(row));
    for (const row of gone) retire(row);
    const drawn = runs.map(({ parts }) =>
      parts.map((part) => (isRow(part) ? part : pass.row(part)))
    );
    for (const { host } of gone) {
      if (!shownBy(host)) host.remove();
    }
    if (island) {
      const { value } = required(doc.node(island.key));
      // Without them the row would jump back to where no decoration moves it.
      attributes(
        island.host,
        merged(
          hooks.spec(value, island.key).attrs,
          attrsOf(this.parts(value, island.key))
        )
      );
    }
    this.#arrange(pass, drawn, island, runs);
    // The rows around these left the window.
    for (const row of pass.kept.values()) retire(row);
    for (const [id, item] of pass.old) {
      this.slots.delete(id);
      this.portals.delete(item.slot.host);
      item.portal?.destroy();
    }
    for (const [id, item] of pass.next) this.slots.set(id, item);
    for (const item of pass.next.values()) item.portal?.update(state);
    // What an input method did to the blocks in its row is put right when it ends.
    for (let row of this.#broken) {
      const broken = row;
      while (row.up) row = row.up;
      if (row !== island) this.#broken.delete(broken);
    }
    this.#isBroken = false;
    this.isFirst = false;
  }
  /** The slots of the widgets in front of a row, or of those behind it. */
  #beside(row: Row | undefined, isBehind: boolean) {
    return (row?.parts ?? NONE).flatMap((d) =>
      d.kind === 'widget' && d.block && !!d.at === isBehind ? d.key : []
    );
  }
  /** Puts the rows in order, with block widgets between them. */
  #arrange(
    pass: Pass,
    drawn: readonly Row[][],
    island: Row | undefined,
    runs: readonly Run[]
  ) {
    const { host, viewport } = this;
    const { rows: prior } = viewport;
    const place = (at: Cursor, node: Node) => {
      const row = shownBy(node)?.row;
      const widgets = (isBehind: boolean) => {
        for (const key of this.#beside(row, isBehind)) {
          const id = `widget:${key}`;
          const item = !pass.old.has(id) && this.slots.get(id);
          pass.slots = required(row).slots;
          if (item) put(at, item.slot.host);
          else pass.widget(at, key, true);
        }
      };
      widgets(false);
      // Never reinsert the composing row, even when the previous window moves past it.
      if (row && row === island && node.parentNode === host) finish(at, node);
      put(at, node);
      widgets(true);
    };
    if (this.hooks.viewport) {
      const at = cursor(host);
      viewport.layout(drawn.flat(), (node) => place(at, node));
      finish(at);
      return;
    }
    let last = 0;
    let isShifted = false;
    const rows = runs
      .flatMap(({ from, to }, i) => {
        const now = drawn[i] ?? [];
        const kept = prior.slice(last, from);
        last = to;
        isShifted ||= now.length !== to - from;
        return kept.concat(now);
      })
      .concat(prior.slice(last));
    viewport.rows = rows;
    viewport.counts = { visible: rows.length, overscan: 0, pinned: 0 };
    /** The last node of a row on the page, or the first one. */
    const edge = (row: Row | undefined, isBehind: boolean) =>
      this.#beside(row, isBehind).reduce<ChildNode | null | undefined>(
        (el) => (isBehind ? el?.nextSibling : el?.previousSibling),
        row?.host
      ) ?? undefined;
    const cursors = runs.map(({ start }, i) => {
      const now = drawn[i] ?? [];
      const end = start + now.length;
      const at = cursor(
        host,
        undefined,
        edge(rows[start - 1], true),
        edge(rows[end], false)
      );
      for (const row of now) place(at, row.host);
      for (let j = start; j < (isShifted && !i ? rows.length : end); j += 1) {
        required(rows[j]).index = j;
      }
      return [at, rows[end]] as const;
    });
    // A row can go to a later place, so what is left goes last. The widgets of the next row are on the page only now.
    for (const [at, next] of cursors) {
      at.stop = edge(next, false);
      resume(at);
      finish(at);
    }
  }
  expandAtomic(selection: Span): Span {
    let { anchor, focus } = ordered(selection);
    for (const { atomic, range } of this.folds) {
      const { anchor: from, focus: to } = range;
      if (!atomic || to.pos <= anchor.pos || from.pos >= focus.pos) continue;
      if (from.pos < anchor.pos) anchor = from;
      if (to.pos > focus.pos) focus = to;
    }
    return { anchor, focus };
  }
  /** The text in a line or in a part of it as the page has it now, up to a place in it. */
  textOf(hole: Node, until?: Node, offset = 0) {
    let text = '';
    const visit = (node: Node): boolean => {
      if (node !== hole) {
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
        const pad = this.leaves.get(node)?.pad;
        const value = pad === '\n' ? data.replace(/\n$/, '') : data;
        const part = node === until ? value.slice(0, offset) : value;
        text += pad === HOME ? part.replace(HOME, '') : part;
      } else {
        for (const [i, child] of node.childNodes.entries()) {
          if ((node === until && i === offset) || visit(child)) return true;
        }
      }
      return node === until;
    };
    visit(hole);
    return text.replaceAll('\u00A0', ' ');
  }
  toDOM(at: Point): readonly [Node, number] | null {
    const { host } = this;
    const { root, rows } = this.viewport;
    const { pos } = at;
    if (at.root !== root || !Number.isSafeInteger(pos)) return null;
    const line = this.lineAt(at);
    if (line) {
      const leaf = line.leafAt(at);
      if (leaf && host.contains(leaf.node)) {
        const offset = Math.min(
          leaf.pad === HOME ? 1 : pos - leaf.start,
          leaf.node.data.length
        );
        return isMidSurrogatePair(leaf.node.data, offset)
          ? null
          : [leaf.node, offset];
      }
      if (!host.contains(line.hole)) return null;
      if (!line.text.length) return [line.gap ?? line.hole, 0];
      if (pos <= line.start) return [line.hole, 0];
      if (pos >= line.end || leaf) {
        return [line.hole, line.hole.childNodes.length];
      }
    }
    const next = firstNot(rows.length, (i) => required(rows[i]).start < pos);
    const isNext = rows[next]?.start === pos;
    const row = rows[isNext ? next : next - 1];
    if (!row || row.host.parentNode !== host || (!isNext && row.end !== pos)) {
      return null;
    }
    return [host, [...host.childNodes].indexOf(row.host) + Number(!isNext)];
  }
  fromDOM(node: Node, offset: number, assoc: -1 | 1) {
    const { root } = this.viewport;
    // Asks the row for its lines, which finds the texts in them.
    const line = this.lineOf(node);
    const leaf = this.leaves.get(node);
    if (leaf) {
      return isMidSurrogatePair(leaf.node.data, offset)
        ? null
        : point(Math.min(leaf.start + offset, leaf.end), root, assoc);
    }
    if (line) {
      return point(
        line.start + this.textOf(line.hole, node, offset).length,
        root,
        node.firstChild ? assoc : -1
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

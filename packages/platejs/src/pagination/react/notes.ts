// Draws notes at the end of the pages that cite them. A note stays one block where the document has it, and its parts on
// later pages move there on their own.
import {
  type Anchor,
  type EditorState,
  type NodeJSON,
  type NodeKey,
  point,
  span,
  widthOf,
} from '../../core';
import { required } from '../../dom/layout';
import { type Book, exact, posOf } from './book';
import { NOTE_GAP, RULE } from './layout';
import { isText, type Offset } from './measure';

/** Adds something to the list of a key. */
export const addTo = <K, V>(all: Map<K, V[]>, key: K, value: V) => {
  const list = all.get(key) ?? [];
  all.set(key, list);
  list.push(value);
};
/** What a row is drawn with. The range of a mark counts from the start of its block. */
export type RowPart =
  | Readonly<{
      kind: 'node';
      node: NodeKey;
      attrs: Readonly<Record<string, string>>;
    }>
  | Readonly<{
      kind: 'run';
      block: NodeKey;
      from: number;
      to: number;
      attrs: Readonly<Record<string, string>>;
    }>;
export type Runs = ReadonlyArray<
  readonly [block: NodeKey, starts: readonly number[]]
>;
/** The part of a note that lies on a later page than its start, from where it would be with all of it on one. */
interface NotePart extends Offset {
  readonly page: number;
  readonly at: Anchor;
}

export class Notes {
  #css: ReadonlyMap<NodeKey, string> = new Map();
  #parts: ReadonlyMap<NodeKey, readonly NotePart[]> = new Map();
  /** The first note of each page, which has a line above it. */
  readonly #firsts = new Set<NodeKey>();
  readonly #book: Book;
  constructor(book: Book) {
    this.#book = book;
  }
  /** The style of a note that no page shows. It is out of sight and still in the document. */
  hidden(key: NodeKey) {
    const { rows, layout } = this.#book;
    const { width } = layout.column(
      rows.sections[rows.citing(rows.ids.get(key)) ?? 0]
    );
    return `position:absolute;margin:0;width:${width}px;left:var(--page-before,0px);top:0;visibility:hidden`;
  }
  /** Puts notes at the end of the pages that cite them. */
  place(state: EditorState) {
    const { rows, layout, pages } = this.#book;
    this.#firsts.clear();
    if (!rows.held.size) return;
    const css = new Map<NodeKey, string>();
    const parts = new Map<NodeKey, NotePart[]>();
    /** The parts as they are drawn now, by note and page. */
    const old = new Map(
      Array.from(this.#parts, ([key, list]) => [
        key,
        new Map(list.map((part) => [part.page, part])),
      ])
    );
    const cursors = new Map<NodeKey, number>();
    /** Where notes start, from the top left of the text of the first page. */
    const starts = new Map<string, Offset>();
    for (const [page, { notes }] of pages.entries()) {
      if (!notes.length) continue;
      const { x } = layout.offset(page);
      let y =
        layout.topOf(page) + layout.talls[page] - layout.noted(page) + RULE;
      for (const [n, { id, height, from }] of notes.entries()) {
        const key = rows.notes.get(id);
        const start = starts.get(id);
        const top = y;
        y += height + NOTE_GAP;
        if (!key) continue;
        if (!from || !start) {
          starts.set(id, { x, y: top });
          // As wide as the text that cites it, wherever it ends up. Its height then never depends on its page.
          const { left, width } = layout.column(
            rows.sections[rows.citing(id) ?? 0]
          );
          if (!n) this.#firsts.add(key);
          css.set(
            key,
            `position:absolute;z-index:1;box-sizing:border-box;margin:0;width:${width}px;left:calc(var(--page-before,0px) + ${left + x}px);top:${exact(top)}px`
          );
          continue;
        }
        const pos = this.#partAt(state, key, from, cursors);
        if (pos === null) continue;
        const was = old.get(key)?.get(page);
        const own = { x: x - start.x, y: exact(top - start.y - from) };
        const isSame =
          was?.x === own.x && was.y === own.y && posOf(state, was.at) === pos;
        const at = point(pos, this.#book.mounted.root);
        addTo(
          parts,
          key,
          isSame ? was : { ...own, page, at: state.doc.anchor(at) }
        );
      }
    }
    this.#parts = parts;
    this.#css = css;
  }
  /** The place in a note that lies some way below its top. Parts come in order, so a cursor goes on from the last one. */
  #partAt(
    state: EditorState,
    key: NodeKey,
    from: number,
    cursors: Map<NodeKey, number>
  ): number | null {
    const { units = [], places } = this.#book.rows.known.get(key) ?? {};
    let i = cursors.get(key) ?? 0;
    if ((units[i]?.top ?? 1 / 0) > from + 0.5) i = 0;
    while (i < units.length && units[i].top < from - 0.5) i += 1;
    if (i >= units.length || Math.abs(units[i].top - from) >= 0.5) return null;
    cursors.set(key, i + 1);
    const [place] = places?.[i] ?? [];
    const el = place && this.#book.elementOf(key);
    if (!el) return null;
    const block = place.block && state.doc.node(place.block)?.at;
    if (block) return block.pos + 1;
    const start = this.#book.startOf(state, el, place);
    return (start && posOf(state, start.at)) ?? null;
  }
  /** All that decides what a note is drawn with. */
  inputs(key: NodeKey): readonly unknown[] {
    return [
      this.#css.get(key) ?? this.hidden(key),
      this.#firsts.has(key),
      ...(this.#parts.get(key) ?? []),
    ];
  }
  /** A note where its page has it. Each text on a later page moves on its own. */
  look(state: EditorState, key: NodeKey, value: NodeJSON) {
    const { doc } = state;
    const { pos, root } = required(doc.node(key)).at;
    const parts = this.#parts.get(key) ?? [];
    const end = pos + widthOf(state, value) - 1;
    const starts = parts.map(({ at }) => posOf(state, at) ?? end);
    const list: RowPart[] = [
      {
        kind: 'node',
        node: key,
        attrs: {
          style: this.#css.get(key) ?? this.hidden(key),
          'data-page-note': this.#firsts.has(key) ? 'first' : '',
        },
      },
    ];
    const noteRuns = new Map<NodeKey, number[]>();
    for (const [i, { page, x, y }] of parts.entries()) {
      const [start, to] = [starts[i], starts[i + 1] ?? end];
      if (start <= pos || start >= to) continue;
      // Nothing is below a note, so no block needs more room for it.
      for (const [block, { pos: from }, node] of doc.nodes(
        span(start, to, root)
      )) {
        const [a, b] = [
          Math.max(start, from + 1),
          Math.min(to, from + widthOf(state, node) - 1),
        ];
        if (!isText(state, node) || a >= b) continue;
        addTo(noteRuns, block, a - from);
        list.push({
          kind: 'run',
          block,
          from: a - from,
          to: b - from,
          attrs: {
            'data-note-at': `${x} ${y}`,
            ...(a === start ? { 'data-note-part': `${page}` } : {}),
            style: `position:relative;top:${y}px${x ? `;left:${x}px` : ''}`,
          },
        });
      }
    }
    return { list, noteRuns: [...noteRuns] as Runs, isNote: true };
  }
  /** The page of a place in a note. */
  pageAt(state: EditorState, key: NodeKey, pos: number, page: number) {
    const isPast = ({ at }: NotePart) => pos >= (posOf(state, at) ?? 1 / 0);
    return this.#parts.get(key)?.findLast(isPast)?.page ?? page;
  }
}

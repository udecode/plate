// Keeps the rows of a document in order, with what is known of each, and follows edits. It never looks at the page.
import {
  type EditorState,
  type NodeJSON,
  type NodeKey,
  type Point,
  point,
  span,
  widthOf,
} from '../../core';
import { sameJson } from '../../core/json';
import { blockAt, required } from '../../dom/layout';
import { type Block, mayCut } from '../compose';
import { LINE, type Row } from './measure';

export interface Known extends Row {
  /** Space between the row and the one before it in the text. */
  readonly before: number;
}
export interface RowOptions {
  readonly keepWithNext: (node: NodeJSON) => boolean | undefined;
  /** The index of the last block of each section but the last one. */
  readonly ends: readonly number[];
  /** The section whose pages each section goes on with. Its own when it starts a page. */
  readonly flows: readonly number[];
  /** The note that an inline element cites, and the one that a block holds. */
  readonly cites: (node: NodeJSON) => string | undefined;
  readonly holds: (node: NodeJSON) => string | undefined;
}
/** Letters on a line of a block that was never on the page. */
const LETTERS = 84;
/** What the properties of a block say about pages. */
interface Rule {
  readonly before: boolean | 'column';
  /** The next block starts a page. */
  readonly isLast: boolean;
  readonly keepWithNext: boolean;
  /** No page cuts it when one can hold it. */
  readonly isWhole: boolean;
  /** One line of it can stand alone. */
  readonly isLoose: boolean;
}
/** What a note or a page break takes in the text. Neither is a reason for another page. */
const NOTHING: Block = { height: 0, before: 0, units: [] };
export class Rows {
  order: readonly NodeKey[] = [];
  /** The section of each row. Empty when there is only one. */
  sections: readonly number[] = [];
  readonly known = new Map<NodeKey, Known>();
  /** What each row reads. */
  readonly values = new Map<NodeKey, NodeJSON>();
  /** Blocks that hold notes, by note, and the note of each. */
  readonly notes = new Map<string, NodeKey>();
  readonly ids = new Map<NodeKey, string>();
  /** Those that the text cites. They lie on the pages that do, and the others stay in the text. */
  readonly held = new Set<NodeKey>();
  /** Rows whose margin above has to be read again. */
  readonly under = new Set<NodeKey>();
  readonly #index = new Map<NodeKey, number>();
  /** The section that each block starts. It stays with the block when others come before it. */
  #starts: ReadonlyMap<NodeKey, number> = new Map();
  /** The row that shows each note, which is the first one that cites it. */
  #shown: ReadonlyMap<string, NodeKey> = new Map();
  /** The notes that a block cites. */
  readonly #cites = new WeakMap<NodeJSON, readonly string[]>();
  /** No other note is cited or held than when `#shown` was made, and no row is in another place. */
  #isSettled = true;
  /** What the composer reads. Each is made when it asks. */
  #blocks: Array<Block | undefined> = [];
  #state: EditorState | null = null;
  /** Changes with what is known of any row, and with the list of rows. */
  version = 0;
  /** Rows to compose again, and how many there are more than before. */
  #first = 1 / 0;
  #last = -1;
  #moved = 0;
  readonly #root: string | undefined;
  #options: RowOptions;
  /** Height for content on a page of a section. */
  readonly #room: (section: number) => number;
  constructor(
    root: string | undefined,
    options: RowOptions,
    room: (section: number) => number
  ) {
    this.#root = root;
    this.#options = options;
    this.#room = room;
  }
  /** Takes other options. Any of them can make other rows of the document. */
  configure(options: RowOptions) {
    this.#options = options;
    if (!this.#state) return;
    this.#divide();
    this.#list();
    this.#settle();
  }
  /** Finds the blocks that sections start with. */
  #divide() {
    this.#starts = new Map(
      this.#options.ends.flatMap((end, i) =>
        this.#inside(end + 1, end + 2).map(({ key }) => [key, i + 1] as const)
      )
    );
  }
  at(key: NodeKey | undefined) {
    return this.#index.get(key as NodeKey);
  }
  /** Whether sections end with these blocks now. An edit moves the first block of a section with all the others. */
  isDivided(ends: readonly number[]) {
    const starts = [...this.#starts.keys()].map(
      (key) => (this.at(key) ?? 0) - 1
    );
    return sameJson(starts, ends);
  }
  /** Lines wrap somewhere else now, so nothing that was read holds. */
  forget() {
    this.known.clear();
    this.#blocks.fill(undefined);
    this.mark(0);
    this.mark(this.order.length);
  }
  mark(i: number | undefined) {
    this.version += 1;
    if (i === undefined) return;
    if (i < this.#blocks.length) this.#blocks[i] = undefined;
    this.#first = Math.min(this.#first, i);
    this.#last = Math.max(this.#last, i);
  }
  /** The rows to compose again. They count as done then. */
  take() {
    const [first, last, moved] = [this.#first, this.#last, this.#moved];
    this.#first = 1 / 0;
    this.#last = -1;
    this.#moved = 0;
    return last < 0 ? null : { first, last, moved };
  }
  /** Keeps what was read of a row, or that nothing is known of it any more. */
  learn(key: NodeKey, now?: Known) {
    const was = this.known.get(key);
    this.version += 1;
    if (now) this.known.set(key, now);
    else this.known.delete(key);
    const sizesOf = (known: Known) => {
      const { height, before, units, cites } = known;
      return [height, before, units, cites];
    };
    if (was && now && sameJson(sizesOf(was), sizesOf(now))) return;
    this.mark(this.#index.get(key));
    if (this.held.has(key)) this.mark(this.citing(this.ids.get(key)));
  }
  /** The row that shows a note. */
  citing(id = '') {
    return this.at(this.#shown.get(id));
  }
  /** What only a note cites is on no page, so it stays in the text. */
  #citesOf(value: NodeJSON): readonly string[] {
    const { cites, holds } = this.#options;
    const read = (node: NodeJSON): readonly string[] =>
      [cites(node) ?? [], ...(node.children ?? []).map(read)].flat();
    const ids =
      this.#cites.get(value) ?? (holds(value) === undefined ? read(value) : []);
    this.#cites.set(value, ids);
    return ids;
  }
  /** Takes notes out of the text while a row cites them, and puts them back when none does. */
  #settle() {
    if (this.#isSettled) return;
    this.#isSettled = true;
    const was = this.#shown;
    const now = new Map<string, NodeKey>();
    for (const key of this.notes.size ? this.order : []) {
      for (const id of this.#citesOf(required(this.values.get(key)))) {
        if (!now.has(id)) now.set(id, key);
      }
    }
    this.#shown = now;
    for (const [id, key] of now) {
      const old = was.get(id);
      if (old !== key) for (const each of [key, old]) this.mark(this.at(each));
    }
    for (const key of new Set([...this.held, ...this.ids.keys()])) {
      const i = this.at(key) ?? 0;
      if (this.held.has(key) === now.has(this.ids.get(key) ?? '')) continue;
      if (!this.held.delete(key)) this.held.add(key);
      for (const at of [i, this.#nextTo(i)]) {
        this.mark(at);
        this.under.add(this.order[at]);
      }
    }
  }
  #ruleOf(node: NodeJSON): Rule {
    const { type = '' } = node;
    return {
      before:
        node.pageBreakBefore === true ||
        (node.columnBreakBefore === true && 'column'),
      isLast: type === 'page_break' || node.pageBreakAfter === true,
      keepWithNext:
        typeof node.keepWithNext === 'boolean'
          ? node.keepWithNext
          : /^(?:h[1-6]|heading)$/.test(type) ||
            !!this.#options.keepWithNext(node),
      isWhole: node.keepLinesTogether === true,
      isLoose: node.widowControl === false,
    };
  }
  /** Takes what a row reads now. */
  #keep(key: NodeKey, value: NodeJSON) {
    const was = this.values.get(key);
    this.values.set(key, value);
    if (!was || was === value) return;
    this.#isSettled &&=
      !this.notes.size || sameJson(this.#citesOf(was), this.#citesOf(value));
    if (sameJson(this.#ruleOf(was), this.#ruleOf(value))) return;
    const i = this.at(key) ?? 0;
    this.mark(i);
    // The next row starts a page when this one ends it.
    this.mark(this.#nextTo(i));
  }
  /** The row before one in the text, or -1. */
  priorTo(i: number) {
    let prior = i - 1;
    while (this.held.has(this.order[prior])) prior -= 1;
    return prior;
  }
  /** The row after one in the text, or how many rows there are. */
  #nextTo(i: number) {
    let next = i + 1;
    while (this.held.has(this.order[next])) next += 1;
    return Math.min(next, this.order.length);
  }
  #guess(node: NodeJSON): Block {
    const lines = Math.max(
      1,
      Math.ceil(widthOf(required(this.#state), node) / LETTERS)
    );
    const units = Array.from({ length: lines }, (_, line) => ({
      top: line * LINE,
      bottom: (line + 1) * LINE,
      line,
      lines,
    }));
    return { ...NOTHING, height: lines * LINE, units };
  }
  /** The height of a note, and where pages can cut it. */
  #noteOf(key: NodeKey) {
    const { height, units } =
      this.known.get(key) ?? this.#guess(required(this.values.get(key)));
    return {
      height,
      cuts: units.flatMap((unit, i) =>
        i && !unit.cells && mayCut(unit) ? [unit.top] : []
      ),
    };
  }
  readonly block = (i: number): Block => {
    const made = this.#blocks[i];
    if (made) return made;
    const key = this.order[i];
    const at = this.sections[i] ?? 0;
    const section = this.#options.flows[at] ?? at;
    const block = {
      ...(this.held.has(key) ? NOTHING : this.#ruled(i, section)),
      section,
    };
    this.#blocks[i] = block;
    return block;
  };
  /** A row in the text, with what its properties and those of the row before say. */
  #ruled(i: number, section: number): Block {
    const key = this.order[i];
    const value = required(this.values.get(key));
    const known = this.known.get(key);
    const { height, before, units } =
      value.type === 'page_break' ? NOTHING : (known ?? this.#guess(value));
    const rule = this.#ruleOf(value);
    const prior = this.priorTo(i);
    const isAfterBreak =
      prior >= 0 &&
      this.#ruleOf(required(this.values.get(this.order[prior]))).isLast;
    const notes = (known?.cites ?? []).flatMap(({ id, unit }) => {
      const holder = this.notes.get(id);
      return holder && this.citing(id) === i
        ? [{ id, unit, ...this.#noteOf(holder) }]
        : [];
    });
    return {
      height,
      before,
      units:
        rule.isWhole && height <= this.#room(section)
          ? []
          : rule.isLoose
            ? units.map((unit) => ({ ...unit, line: 0, lines: 0 }))
            : units,
      keepWithNext: rule.keepWithNext,
      breakBefore: isAfterBreak || rule.before,
      notes,
    };
  }
  /** Follows an edit, whatever made it. Returns the rows that read another way. */
  follow(state: EditorState): readonly NodeKey[] {
    const { doc } = state;
    const before = this.#state?.doc;
    const old = this.order;
    this.#state = state;
    if (!before) {
      this.#divide();
      this.#list();
      this.#settle();
      return this.order;
    }
    const runs = doc.splices(before, this.#root);
    if (!runs.length) return [];
    const { holds } = this.#options;
    const isUndivided = [...this.#starts.keys()].some((key) => !doc.node(key));
    if (isUndivided) this.#divide();
    /** The rows are the same ones, and what they are for is too. */
    const isListed = runs.every(
      ([from, to, start, end]) =>
        to - from === end - start &&
        this.#inside(start, end).every(({ key, node }, k) => {
          if (old[from + k] !== key) return false;
          this.#keep(key, node);
          return holds(node) === this.ids.get(key);
        })
    );
    if (isUndivided) this.#list();
    else if (!isListed) {
      this.#list(runs[0][0], old.length - required(runs.at(-1))[1]);
    }
    const edited = runs.flatMap((run) => this.order.slice(run[2], run[3]));
    this.#settle();
    return edited;
  }
  /** The row around a place in the text. */
  around(at: Point): NodeKey | undefined {
    const state = this.#state;
    if (!state || at.root !== this.#root) return undefined;
    return this.order[blockAt(state.doc, at) ?? -1];
  }
  #startOf(i: number) {
    const { doc } = required(this.#state);
    return doc.point([i], 0, this.#root)?.pos ?? doc.size(this.#root);
  }
  /** The blocks from one row up to another. What is inside of them stays unread. */
  #inside(from: number, to: number) {
    const [start, end] = [this.#startOf(from), this.#startOf(to)];
    const { doc } = required(this.#state);
    return end > start ? doc.blocks(span(start, end, this.#root)) : [];
  }
  /** Lists the rows between those that stay on both ends. */
  #list(head = 0, tail = 0): void {
    const { holds } = this.#options;
    const { doc } = required(this.#state);
    const end = point(doc.size(this.#root) - 1, this.#root);
    const count = (blockAt(doc, end) ?? -1) + 1;
    const old = this.order;
    const keys: NodeKey[] = [];
    const notes: Array<readonly [string, NodeKey]> = [];
    for (const { key, node } of this.#inside(head, count - tail)) {
      this.#keep(key, node);
      keys.push(key);
      const note = holds(node);
      if (note !== undefined) notes.push([note, key]);
    }
    const gone = old.slice(head, old.length - tail);
    // The first of two blocks for one note holds it, so all of them count.
    if (
      head + tail &&
      (notes.length || gone.some((key) => this.ids.has(key)))
    ) {
      this.#list();
      return;
    }
    const put = <T>(list: readonly T[], more: readonly T[]) =>
      list.slice(0, head).concat(more, list.slice(list.length - tail));
    this.order = put(old, keys);
    this.#blocks = put(
      this.#blocks,
      keys.map(() => undefined)
    );
    // Old ones can stand below another row now.
    for (const [k, key] of this.order.slice(head, count - tail + 1).entries()) {
      const was = this.#index.get(key);
      if (was !== undefined && old[was - 1] !== this.order[head + k - 1]) {
        this.under.add(key);
      }
    }
    const stay = new Set(keys);
    const lost = gone.filter((key) => !stay.has(key));
    for (const key of lost) {
      this.#index.delete(key);
      this.values.delete(key);
      this.held.delete(key);
    }
    for (
      let i = head;
      i < (count === old.length ? head + keys.length : count);
      i += 1
    ) {
      this.#index.set(this.order[i], i);
    }
    this.#isSettled = false;
    for (const key of lost) this.learn(key);
    if (!head && !tail) {
      this.notes.clear();
      this.ids.clear();
      for (const [id, key] of notes) {
        if (this.notes.has(id)) continue;
        this.notes.set(id, key);
        this.ids.set(key, id);
      }
    }
    this.mark(head);
    // The row after the last one can stand below a page break now.
    this.mark(this.#nextTo(head + keys.length - 1));
    this.#moved += count - old.length;
    if (this.#starts.size || this.sections.length) {
      const was = this.sections[old.length - tail] ?? 0;
      let section = 0;
      const sections = this.order.map((key) => {
        section = this.#starts.get(key) ?? section;
        return section;
      });
      this.sections = section ? sections : [];
      // Rows of another section can have another width.
      if (tail && was !== (this.sections[count - tail] ?? 0)) {
        for (const key of this.order.slice(count - tail)) this.learn(key);
      }
    }
  }
}

// The rows on the page. A row looks up where it starts, and its lines and texts count from there, so an edit moves
// nothing in the rows that it did not draw.
import type {
  Doc,
  DOMPart,
  DOMSpec,
  NodeJSON,
  NodeKey,
  Point,
} from '../../model';
import { firstNot } from '../../model/search';
import { required } from './edit';

export type PlacedNode = ReturnType<Doc['blocks']>[number];

/** The document that places on the page belong to. */
export interface Place {
  doc: Doc;
}
/** What draws rows. `index` finds the texts in a row on the page. */
interface Drawer {
  readonly place: Place;
  index(row: Row, hole: HTMLElement): Line;
}
/** The index of the top block at a place. The end of an element has no path, and neither has the middle of an emoji. */
export function blockAt(doc: Doc, at: Point): number | undefined {
  for (let { pos } = at; pos >= 0; pos -= 1) {
    const found = doc.path({ ...at, pos });
    if (found) return found.path[0];
  }
  return undefined;
}

/** What an element on the page shows: a block, or an element in the lines of one. */
export interface Shown {
  readonly key: NodeKey;
  readonly row: Row;
}
const SHOWN = Symbol.for('platejs.shown');
type Shows = Node & { [SHOWN]?: Shown | undefined };
/** A property costs less than an entry in a map, and a page has one for each block. */
export const shownBy = (node: Node): Shown | undefined =>
  (node as Shows)[SHOWN];
export const show = (node: Node, shown: Shown | undefined) => {
  (node as Shows)[SHOWN] = shown;
};

const NONE: never[] = [];
/** A block on the page. The blocks in it are rows of their own, so an edit draws the ones around it and no others. */
export class Row implements Shown {
  /** What drew it. None once something else shows its block. */
  declare readonly view: Drawer;
  declare home: Place;
  declare readonly key: NodeKey;
  declare value: NodeJSON;
  declare size: number;
  declare readonly host: HTMLElement;
  /** The block around it. */
  declare up: Row | undefined;
  /** What it was drawn with besides its content. */
  declare parts: readonly DOMPart[];
  declare readonly spec: DOMSpec;
  index = 0;
  rows: Row[] = NONE;
  /** Slots drawn in this row. */
  slots: string[] = NONE;
  /** Holds texts that nothing asked the lines of yet. Most rows are never asked. */
  hole: HTMLElement | undefined = undefined;
  #lines: Line[] = NONE;
  #doc: Doc;
  #at: number;
  constructor(
    view: Drawer,
    { key, node, pos, size }: PlacedNode,
    host: HTMLElement,
    parts: readonly DOMPart[],
    spec: DOMSpec,
    up: Row | undefined
  ) {
    this.view = view;
    this.home = view.place;
    this.key = key;
    this.value = node;
    this.size = size;
    this.host = host;
    this.parts = parts;
    this.spec = spec;
    this.up = up;
    this.#doc = this.home.doc;
    this.#at = pos;
    show(host, this);
    up?.push(this);
  }
  push(row: Row) {
    if (this.rows === NONE) this.rows = [row];
    else this.rows.push(row);
  }
  get row() {
    return this;
  }
  get lines(): Line[] {
    const { hole } = this;
    if (hole) {
      this.hole = undefined;
      this.#lines = [this.view.index(this, hole)];
    }
    return this.#lines;
  }
  set lines(lines) {
    this.#lines = lines;
  }
  get place(): Place {
    return this.up?.place ?? this.home;
  }
  get start() {
    const { doc } = this.place;
    if (doc !== this.#doc) {
      this.#at = required(doc.node(this.key)).at.pos;
      this.#doc = doc;
    }
    return this.#at;
  }
  get end() {
    return this.start + this.size;
  }
}
/** The content of a block that holds text, or of an element in such a line. */
export class Line {
  declare readonly row: Row;
  declare readonly key: NodeKey;
  declare readonly parent: Line | undefined;
  declare readonly hole: HTMLElement;
  /** An element in the line counts as one object replacement character for each place in it. */
  declare text: string;
  readonly leaves: Leaf[] = [];
  /** Holds the line break that an empty line shows. */
  gap?: HTMLElement;
  readonly #from: number;
  constructor(
    row: Row,
    key: NodeKey,
    parent: Line | undefined,
    hole: HTMLElement,
    start: number,
    text: string
  ) {
    this.row = row;
    this.key = key;
    this.parent = parent;
    this.hole = hole;
    this.#from = start - row.start;
    this.text = text;
  }
  get start() {
    return this.row.start + this.#from;
  }
  get end() {
    return this.start + this.text.length;
  }
  /** The text that holds a place. Where two meet, it is the one on the side that the place belongs to. */
  leafAt({ assoc, pos }: Point) {
    const at = pos - this.start;
    const { leaves } = this;
    const next = firstNot(leaves.length, (i) =>
      required(leaves[i]).isPast(at, assoc)
    );
    const leaf = leaves[assoc > 0 ? next - 1 : next];
    return leaf && leaf.start <= pos && pos <= leaf.end ? leaf : undefined;
  }
}
/** A text node on the page. */
export class Leaf {
  /** What the text was named after when it was drawn. */
  declare readonly id: string;
  declare readonly node: Text;
  declare readonly line: Line;
  #from: number;
  #size: number;
  /** What the page shows besides the text: a place for the caret in front of it, or a line break behind it. */
  declare readonly pad: string;
  /** What drew it. */
  declare spec: DOMSpec | undefined;
  constructor(
    line: Line,
    id: string,
    node: Text,
    start: number,
    end: number,
    pad: string,
    spec?: DOMSpec
  ) {
    this.pad = pad;
    this.spec = spec;
    this.line = line;
    this.id = id;
    this.node = node;
    this.#from = start - line.start;
    this.#size = end - start;
    line.leaves.push(this);
  }
  get start() {
    return this.line.start + this.#from;
  }
  /** Whether the text that holds a place in the line comes later, or could. */
  isPast(at: number, assoc: -1 | 1) {
    return assoc > 0 ? this.#from <= at : this.#from + this.#size < at;
  }
  get text() {
    return this.line.text.slice(this.#from, this.#from + this.#size);
  }
  /** Takes another text. The ones after it only move. */
  set text(text) {
    const { leaves, text: whole } = this.line;
    const end = this.#from + this.#size;
    const by = text.length - this.#size;
    this.line.text = whole.slice(0, this.#from) + text + whole.slice(end);
    for (const leaf of leaves) if (leaf.#from >= end) leaf.#from += by;
    this.#size += by;
    if (this.node.data !== text) this.node.data = text;
  }
  get end() {
    return this.start + this.#size;
  }
}

// The rows on the page. A row looks up where it starts, and its lines and texts count from there, so an edit moves
// nothing in the rows that it did not draw.
import type { Doc, NodeJSON, NodeKey, Point } from '../../model';
import { point, required, span } from './edit';

/** The document that places on the page belong to. */
export interface Place {
  doc: Doc;
}
/** The index of the top block at a place. The end of an element has no path, and neither has the middle of an emoji. */
export function blockAt(doc: Doc, at: Point): number | undefined {
  for (let { pos } = at; pos >= 0; pos -= 1) {
    const found = doc.path({ ...at, pos });
    if (found) return found.path[0];
  }
  return undefined;
}
/** The key, the place and the value of each block from the one that starts at a place on. */
export function* blocks(doc: Doc, from: Point) {
  const to = point(doc.size(from.root), from.root, -1);
  const all = doc.nodes(span(from, to))[Symbol.iterator]();
  for (let step = all.next(); !step.done; step = all.next(true)) {
    yield step.value;
  }
}
/** The first number for which a test fails, up to `end`. */
export function firstNot(end: number, test: (at: number) => boolean) {
  let low = 0;
  let high = end;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (test(mid)) low = mid + 1;
    else high = mid;
  }
  return low;
}
/** A block on the page. The blocks in it are rows of their own, so an edit draws the ones around it and no others. */
export class Row {
  readonly rows: Row[] = [];
  /** The block around it. */
  up: Row | undefined;
  readonly key: NodeKey;
  readonly value: NodeJSON;
  readonly size: number;
  readonly host: HTMLElement;
  readonly lines: Line[] = [];
  /** Slots drawn in this row. */
  readonly slots: string[] = [];
  /** The decorations it was drawn with. */
  readonly look: string;
  index = 0;
  #place: Place;
  #doc: Doc;
  #at: number;
  constructor(
    place: Place,
    key: NodeKey,
    value: NodeJSON,
    start: number,
    size: number,
    host: HTMLElement,
    look: string
  ) {
    this.#place = place;
    this.#doc = place.doc;
    this.#at = start;
    this.key = key;
    this.value = value;
    this.size = size;
    this.host = host;
    this.look = look;
  }
  get place(): Place {
    return this.up?.place ?? this.#place;
  }
  set place(place) {
    this.#place = place;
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
  readonly row: Row;
  readonly key: NodeKey;
  readonly parent: Line | undefined;
  readonly hole: HTMLElement;
  /** An element in the line counts as one object replacement character for each place in it. */
  readonly text: string;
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
}
/** A text node on the page. */
export class Leaf {
  readonly id: string;
  readonly node: Text;
  readonly #line: Line;
  readonly #from: number;
  readonly #size: number;
  /** What the page shows besides the text: a place for the caret in front of it, or a line break behind it. */
  readonly pad: string;
  constructor(
    line: Line,
    id: string,
    node: Text,
    start: number,
    end: number,
    pad: string
  ) {
    this.pad = pad;
    this.#line = line;
    this.id = id;
    this.node = node;
    this.#from = start - line.start;
    this.#size = end - start;
  }
  get start() {
    return this.#line.start + this.#from;
  }
  get end() {
    return this.start + this.#size;
  }
}

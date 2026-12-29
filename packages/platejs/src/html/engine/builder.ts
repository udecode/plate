import type { Descendant, ElementNode } from '../../core/types';

export type Props = Readonly<Record<string, unknown>>;
/** Makes of a block what a list item shows. Its first block carries the marker. */
export type Place = (block: ElementNode, isHead: boolean) => ElementNode;

interface Leaf {
  [mark: string]: unknown;
  text: string;
}

/** A line of text that is still open. */
interface Line {
  readonly block: ElementNode;
  /** Raw spaces behind the text, which the next content of the line keeps. */
  gap: Readonly<{ marks: Props; text: string }> | null;
  /** The children among which the last text stands. */
  home: Descendant[];
  /** Whether a space here says nothing. */
  isStart: boolean;
  readonly kids: Descendant[];
  leaf: Leaf | null;
  /** The children of the line and of each inline element that content made here. */
  readonly lists: Descendant[][];
  /** The space or break at the end. It says nothing when the line ends there. */
  loose: '' | '\n' | ' ';
  marks: Props;
  /** The children of each inline element around the next text. */
  readonly opened: Descendant[][];
}

/** Spaces or a break that no block has taken yet. */
interface Held {
  /** Whether `white-space: pre` makes content of the text. */
  readonly isRaw?: boolean;
  readonly marks: Props;
  readonly text: string;
}

/** The place where blocks go. */
interface Frame {
  /** Makes the block of text that stands in none. */
  fresh: () => ElementNode;
  held: Held[];
  readonly into: Descendant[];
  /** Whether the text stands in a block of text, which other blocks cut. */
  isInText: boolean;
  item: { isHead: boolean; readonly place: Place } | null;
  /** What a space in front of the next line is: nothing, or content. */
  lead: 'drop' | 'keep';
  line: Line | null;
  /** Whether a break only ends the line of the image in front of it. */
  isAfterImage: boolean;
}

/** More nodes than this come from hostile input, not from a document. */
export const MAX_NODES = 2_000_000;
/** Content whose nested inline elements make too many copies. */
export class TooManyNodesError extends Error {
  constructor() {
    super(`HTML makes over ${MAX_NODES} nodes.`);
    this.name = 'TooManyNodesError';
  }
}
const paragraph = (): ElementNode => ({ children: [], type: 'paragraph' });
const openFrame = (lead: Frame['lead']): Frame => ({
  fresh: paragraph,
  held: [],
  into: [],
  isAfterImage: false,
  isInText: false,
  item: null,
  lead,
  line: null,
});
const openLine = (block: ElementNode): Line => {
  const kids: Descendant[] = [];
  return {
    block,
    gap: null,
    home: kids,
    isStart: true,
    kids,
    leaf: null,
    lists: [kids],
    loose: '',
    marks: {},
    opened: [],
  };
};
const asEmpty = (block: ElementNode): ElementNode => ({
  ...block,
  children: [{ text: '' }],
});
const isLeaf = (node: Descendant | undefined): node is Leaf =>
  typeof node?.text === 'string';
/** Whether nothing stands in a line, so that another block can take its place. */
const isBlank = ({ kids }: Line): boolean => !kids.length;
const isSame = (a: Props, b: Props): boolean => {
  if (a === b) return true;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => a[key] === b[key])
  );
};
/** Puts empty text on each side of an inline element, as an editor has it. */
const pad = (kids: Descendant[]): void => {
  if (kids.every(isLeaf)) return;
  const given = kids.splice(0);
  for (const kid of given) {
    if (!isLeaf(kid) && !isLeaf(kids.at(-1))) kids.push({ text: '' });
    kids.push(kid);
  }
  if (!isLeaf(kids.at(-1))) kids.push({ text: '' });
};
/** Removes the space or break that ends a line. */
const dropLoose = (line: Line): void => {
  const { home, leaf } = line;
  line.loose = '';
  if (!leaf) return;
  leaf.text = leaf.text.slice(0, -1);
  if (leaf.text || home.length === 1) return;
  home.splice(home.lastIndexOf(leaf), 1);
  const last = home.at(-1);
  line.leaf = null;
  if (!isLeaf(last)) return;
  const { text: _, ...marks } = last;
  line.leaf = last;
  line.marks = marks;
};

/**
 * Turns the events of a reader into blocks. It gives spaces and breaks the meaning that
 * they have in a browser: spaces collapse across elements and vanish at the edges of a
 * line, and the last break of a block says nothing.
 */
export class Builder {
  /** Whether all content stands in no block, as in a copied word. */
  isLoose = true;
  private at: Frame;
  private readonly isSlice: boolean;
  private readonly readsNbsp: boolean;
  private size = 0;
  private wraps: ElementNode[] = [];

  /** The first and last line of a slice go on outside of it, so their spaces stay. */
  constructor({ isSlice = false, readsNbsp = false } = {}) {
    this.at = openFrame(isSlice ? 'keep' : 'drop');
    this.isSlice = isSlice;
    this.readsNbsp = readsNbsp;
  }

  /** Whether the next text stands in a heading, a paragraph or the like. */
  get isInText(): boolean {
    return this.at.isInText;
  }

  /** Adds a block. One from inside a line, such as an image, leaves the spaces beside it. */
  add(block: ElementNode, isInLine = false): void {
    const { at } = this;
    this.clear();
    this.end(isInLine);
    this.flush();
    this.isLoose = false;
    this.push(block);
    at.isAfterImage = isInLine;
  }

  /** Ends the open line, because a block starts or ends here. */
  boundary(): void {
    const { line } = this.at;
    this.isLoose = false;
    if (line && !isBlank(line)) this.end();
    this.flush();
  }

  /** Puts text in blocks that `fresh` makes. An empty box is one of them, if it is kept. */
  box(fresh: () => ElementNode, body: () => void, isKept = false): void {
    const { at } = this;
    this.boundary();
    if (at.isInText) {
      body();
      this.boundary();
      return;
    }
    const outer = at.fresh;
    const { length } = at.into;
    at.fresh = fresh;
    body();
    this.keep(length);
    this.boundary();
    if (isKept && at.into.length === length) this.push(asEmpty(fresh()));
    at.fresh = outer;
  }

  br(marks: Props): void {
    const { at } = this;
    const { held, line } = at;
    if (line) {
      if (line.loose === ' ') dropLoose(line);
      this.append(this.enter(), '\n', marks);
      line.isStart = false;
      line.loose = '\n';
      return;
    }
    const last = held.at(-1);
    if (last?.text === ' ' && !last.isRaw) held.pop();
    if (!at.isAfterImage) held.push({ marks, text: '\n' });
    at.isAfterImage = false;
    at.lead = 'drop';
  }

  /** The blocks that a body makes, away from the ones around it. */
  collect(body: () => void, isApart = false): Descendant[] {
    const { at, isLoose, wraps } = this;
    const own = openFrame('drop');
    this.at = own;
    if (isApart) this.wraps = [];
    body();
    this.keep(0);
    this.boundary();
    this.at = at;
    this.isLoose = isLoose;
    this.wraps = wraps;
    return own.into;
  }

  /** Adds raw spaces that are layout, unless a line stands in front and goes on. */
  gap(given: string, marks: Props): void {
    const { line } = this.at;
    if (!line || isBlank(line)) return;
    const text = given.replace(/\r\n?/g, '\n');
    line.gap = { marks, text: (line.gap?.text ?? '') + text };
  }

  finish(): Descendant[] {
    this.keep(0);
    this.end(this.isSlice);
    this.flush();
    return this.at.into;
  }

  /** Adds an inline element that holds no text. After some, a space says nothing. */
  inline(element: ElementNode, isStart = false): void {
    const line = this.enter();
    this.count();
    (line.opened.at(-1) ?? line.kids).push(element);
    line.isStart = isStart;
    line.loose = '';
  }

  /** Adds a list item, which has at least one block. */
  item(place: Place, body: () => void): void {
    const { at } = this;
    const { fresh, isInText, item: outer } = at;
    const own = { isHead: true, place };
    this.clear();
    this.boundary();
    if (outer?.isHead) this.push(asEmpty(paragraph()));
    const { length } = at.into;
    Object.assign(at, { fresh: paragraph, isInText: false, item: own });
    body();
    this.keep(length);
    this.boundary();
    if (own.isHead) this.push(asEmpty(paragraph()));
    Object.assign(at, { fresh, isInText, item: outer });
  }

  /** Adds a block of text. A block inside cuts it, and `next` makes the one after that. */
  open(block: ElementNode, body: () => void, next = () => block): void {
    const { at } = this;
    const { fresh, isInText } = at;
    const line = openLine(block);
    this.clear();
    this.boundary();
    Object.assign(at, { fresh: next, isInText: true, line });
    body();
    if (at.line === line) this.end();
    this.boundary();
    Object.assign(at, { fresh, isInText });
  }

  /** Adds text. Raw text keeps its spaces and line endings, as in `white-space: pre`. */
  text(given: string, marks: Props, isRaw = false): void {
    const { held, lead, line } = this.at;
    let text = isRaw
      ? given.replace(/\r\n?/g, '\n')
      : given.replace(/[ \t\r\n\f]{2,}|[\t\r\n\f]/g, ' ');
    if (!isRaw && text.startsWith(' ')) {
      const isLost = line
        ? line.isStart || line.loose
        : held.length || lead === 'drop';
      if (isLost) text = text.slice(1);
      else if (!line && text === ' ') {
        held.push({ marks, text });
        return;
      }
    }
    if (!text) return;
    if (isRaw && !line && /^[ \t\n\f]*$/.test(text) && text.includes('\n')) {
      held.push({ isRaw, marks, text });
      return;
    }
    const own = this.enter();
    const loose = !isRaw && text.endsWith(' ') ? ' ' : '';
    if (this.readsNbsp && !isRaw) text = text.replaceAll('\u00A0', ' ');
    this.append(own, text, marks);
    own.isStart = false;
    own.loose = loose;
  }

  /** Puts an inline element around content, also when blocks cut it into parts. */
  wrap(element: ElementNode, body: () => void): void {
    const { size, wraps } = this;
    wraps.push(element);
    body();
    if (this.size === size) {
      const { kids, opened } = this.enter();
      (opened.at(-1) ?? kids).push({ text: '' });
    }
    wraps.pop();
    const { line } = this.at;
    if (line && line.opened.length > wraps.length) {
      line.opened.length = wraps.length;
    }
  }

  private append(line: Line, text: string, marks: Props): void {
    const home = line.opened.at(-1) ?? line.kids;
    const { leaf } = line;
    if (leaf && home.at(-1) === leaf) {
      if (isSame(marks, line.marks)) {
        leaf.text += text;
        return;
      }
      if (!leaf.text) home.pop();
    }
    this.count();
    const next = { ...marks, text };
    line.home = home;
    line.leaf = next;
    line.marks = marks;
    home.push(next);
  }

  /** Forgets the open line when it is still blank, because a block takes its place. */
  private clear(): void {
    const { at } = this;
    if (at.line && isBlank(at.line)) at.line = null;
  }

  private count(): void {
    this.size += 1;
    if (this.size > MAX_NODES) throw new TooManyNodesError();
  }

  /** Ends the open line. The space at its end stays when only an image cuts it. */
  private end(isCut = false): void {
    const { at } = this;
    const { line } = at;
    if (!line) return;
    at.line = null;
    if (line.loose === '\n' || (line.loose && !isCut)) dropLoose(line);
    if (!line.kids.length) line.kids.push({ text: '' });
    if (!this.isSlice) line.lists.forEach(pad);
    this.push({ ...line.block, children: line.kids });
  }

  /** The line of the next content, with a copy of each inline element around it. */
  private enter(): Line {
    const { at, wraps } = this;
    let { line } = at;
    if (!line) {
      line = openLine(at.fresh());
      for (const { isRaw, marks, text } of at.held) {
        this.append(line, text, marks);
        line.loose = isRaw ? '' : text === '\n' ? '\n' : ' ';
      }
      Object.assign(at, { held: [], isAfterImage: false, lead: 'drop', line });
    }
    const { gap } = line;
    if (gap) {
      line.gap = null;
      line.loose = '';
      this.append(line, gap.text, gap.marks);
    }
    while (line.opened.length < wraps.length) {
      const inner: Descendant[] = [];
      const kids = line.opened.at(-1) ?? line.kids;
      this.count();
      kids.push({ ...wraps[line.opened.length], children: inner });
      line.lists.push(inner);
      line.opened.push(inner);
    }
    return line;
  }

  /** Makes an empty line of each break that no text took. Raw line endings are layout. */
  private flush(): void {
    const { at } = this;
    const { held } = at;
    Object.assign(at, { held: [], isAfterImage: false, lead: 'drop' });
    for (const { isRaw, text } of held) {
      if (isRaw || text !== '\n') continue;
      this.isLoose = false;
      this.push(asEmpty(at.fresh()));
    }
  }

  /** Makes a line of raw line endings when nothing else stands in their box. */
  private keep(length: number): void {
    const { at } = this;
    if (
      !at.line &&
      at.into.length === length &&
      at.held.some(({ isRaw }) => isRaw)
    ) {
      this.enter();
    }
  }

  private push(block: ElementNode): void {
    const { into, item } = this.at;
    this.count();
    into.push(item ? item.place(block, item.isHead) : block);
    if (item) item.isHead = false;
  }
}

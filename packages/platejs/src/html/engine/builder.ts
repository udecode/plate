import type { ElementNode, Json, NodeJSON as Descendant } from '../../core';

export type Props = Readonly<Record<string, unknown>>;
export type Place = (block: ElementNode, isHead: boolean) => ElementNode;

interface Leaf {
  [mark: string]: Json | undefined;
  text: string;
}
interface Line {
  readonly block: ElementNode;
  gap: Readonly<{ marks: Props; text: string }> | null;
  home: Descendant[];
  isStart: boolean;
  readonly kids: Descendant[];
  leaf: Leaf | null;
  readonly lists: Descendant[][];
  loose: '' | '\n' | ' ';
  marks: Props;
  readonly opened: Descendant[][];
}
interface Held {
  readonly isRaw?: boolean;
  readonly marks: Props;
  readonly text: string;
}
interface Frame {
  fresh: () => ElementNode;
  held: Held[];
  readonly into: Descendant[];
  isAfterImage: boolean;
  isInText: boolean;
  item: { isHead: boolean; readonly place: Place } | null;
  lead: 'drop' | 'keep';
  line: Line | null;
}

export const MAX_NODES = 2_000_000;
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
const isSame = (a: Props, b: Props) => {
  if (a === b) return true;
  const k = Object.keys(a);
  return (
    k.length === Object.keys(b).length && k.every((key) => a[key] === b[key])
  );
};
const pad = (kids: Descendant[]): void => {
  if (kids.every(isLeaf)) return;
  for (const kid of kids.splice(0)) {
    if (!isLeaf(kid) && !isLeaf(kids.at(-1))) kids.push({ text: '' });
    kids.push(kid);
  }
  if (!isLeaf(kids.at(-1))) kids.push({ text: '' });
};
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

/** Accumulates HTML walk events into normalized Plate blocks with browser-matching whitespace collapse. */
export class Builder {
  isLoose = true;
  private at: Frame;
  private readonly isSlice: boolean;
  private readonly readsNbsp: boolean;
  private size = 0;
  private wraps: ElementNode[] = [];

  constructor({ isSlice = false, readsNbsp = false } = {}) {
    this.at = openFrame(isSlice ? 'keep' : 'drop');
    this.isSlice = isSlice;
    this.readsNbsp = readsNbsp;
  }

  get isInText() {
    return this.at.isInText;
  }

  add(block: ElementNode, isInLine = false): void {
    this.clear();
    this.end(isInLine);
    this.flush();
    this.isLoose = false;
    this.push(block);
    this.at.isAfterImage = isInLine;
  }

  boundary(): void {
    this.isLoose = false;
    if (this.at.line?.kids.length) this.end();
    this.flush();
  }

  box(fresh: () => ElementNode, body: () => void, isKept = false): void {
    const { at } = this;
    this.boundary();
    if (at.isInText) {
      body();
      this.boundary();
      return;
    }
    const [outer, length] = [at.fresh, at.into.length];
    at.fresh = fresh;
    body();
    this.keep(length);
    this.boundary();
    if (isKept && at.into.length === length) this.push(asEmpty(fresh()));
    at.fresh = outer;
  }

  br(marks: Props): void {
    const { at } = this;
    if (at.line) {
      if (at.line.loose === ' ') dropLoose(at.line);
      this.append(this.enter(), '\n', marks);
      at.line.isStart = false;
      at.line.loose = '\n';
      return;
    }
    if (at.held.at(-1)?.text === ' ' && !at.held.at(-1)?.isRaw) at.held.pop();
    if (!at.isAfterImage) at.held.push({ marks, text: '\n' });
    at.isAfterImage = false;
    at.lead = 'drop';
  }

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

  gap(given: string, marks: Props): void {
    const { line } = this.at;
    if (!line?.kids.length) return;
    line.gap = {
      marks,
      text: (line.gap?.text ?? '') + given.replace(/\r\n?/g, '\n'),
    };
  }

  finish(): Descendant[] {
    this.keep(0);
    this.end(this.isSlice);
    this.flush();
    return this.at.into;
  }

  inline(element: ElementNode, isStart = false): void {
    const line = this.enter();
    this.count();
    (line.opened.at(-1) ?? line.kids).push(element);
    line.isStart = isStart;
    line.loose = '';
  }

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

  text(given: string, marks: Props, isRaw = false): void {
    const { held, lead, line } = this.at;
    let text = isRaw
      ? given.replace(/\r\n?/g, '\n')
      : given.replace(/[ \t\r\n\f]{2,}|[\t\r\n\f]/g, ' ');
    if (!isRaw && text.startsWith(' ')) {
      if (line ? line.isStart || line.loose : held.length || lead === 'drop') {
        text = text.slice(1);
      } else if (!line && text === ' ') {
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

  wrap(element: ElementNode, body: () => void): void {
    const { size, wraps } = this;
    wraps.push(element);
    body();
    if (this.size === size) {
      const { kids, opened } = this.enter();
      (opened.at(-1) ?? kids).push({ text: '' });
    }
    wraps.pop();
    if (this.at.line && this.at.line.opened.length > wraps.length) {
      this.at.line.opened.length = wraps.length;
    }
  }

  private append(line: Line, text: string, marks: Props): void {
    const home = line.opened.at(-1) ?? line.kids;
    if (line.leaf && home.at(-1) === line.leaf) {
      if (isSame(marks, line.marks)) {
        line.leaf.text += text;
        return;
      }
      if (!line.leaf.text) home.pop();
    }
    this.count();
    const next = { ...marks, text };
    line.home = home;
    line.leaf = next;
    line.marks = marks;
    home.push(next);
  }

  private clear() {
    if (this.at.line && !this.at.line.kids.length) this.at.line = null;
  }
  private count() {
    this.size += 1;
    if (this.size > MAX_NODES) throw new TooManyNodesError();
  }

  private end(isCut = false): void {
    const { line } = this.at;
    if (!line) return;
    this.at.line = null;
    if (line.loose === '\n' || (line.loose && !isCut)) dropLoose(line);
    if (!line.kids.length) line.kids.push({ text: '' });
    if (!this.isSlice) line.lists.forEach(pad);
    this.push({ ...line.block, children: line.kids });
  }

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
    if (line.gap) {
      const g = line.gap;
      line.gap = null;
      line.loose = '';
      this.append(line, g.text, g.marks);
    }
    while (line.opened.length < wraps.length) {
      const inner: Descendant[] = [];
      this.count();
      (line.opened.at(-1) ?? line.kids).push({
        ...wraps[line.opened.length],
        children: inner,
      });
      line.lists.push(inner);
      line.opened.push(inner);
    }
    return line;
  }

  private flush(): void {
    const { held } = this.at;
    Object.assign(this.at, { held: [], isAfterImage: false, lead: 'drop' });
    for (const { isRaw, text } of held) {
      if (!isRaw && text === '\n') {
        this.isLoose = false;
        this.push(asEmpty(this.at.fresh()));
      }
    }
  }

  private keep(length: number) {
    if (
      !this.at.line &&
      this.at.into.length === length &&
      this.at.held.some(({ isRaw }) => isRaw)
    ) {
      this.enter();
    }
  }

  private push(block: ElementNode) {
    const { into, item } = this.at;
    this.count();
    into.push(item ? item.place(block, item.isHead) : block);
    if (item) item.isHead = false;
  }
}

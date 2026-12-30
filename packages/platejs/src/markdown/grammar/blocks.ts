import { readDefinitions } from './inline';
import * as J from './jsx';
import * as T from './text';

type LeafKind = 'code' | 'expression' | 'heading' | 'html' | 'math' | 'tags';
type TextKind = 'definition' | 'paragraph' | 'rule' | 'table';
type HolderKind = 'document' | 'element' | 'item' | 'list' | 'note' | 'quote';
type BlockKind = HolderKind | LeafKind | TextKind;

const HOLDERS: ReadonlySet<string> = new Set([
  'document',
  'element',
  'item',
  'list',
  'note',
  'quote',
]);
const NONE: never[] = [];

export type Side = 'center' | 'left' | 'right' | null;
/** A registered tag of a line that has nothing else. */
type PlacedTag = Readonly<{ from: number; tag: T.Tag }>;

/** One block. Leaves keep raw text lines, and containers keep `kids`. */
export class Block {
  readonly kids: Block[];
  readonly depth: number;
  /** The block around it. The document stands in itself. */
  readonly parent: Block;
  /** How many quotes hold this block, counting itself. */
  readonly quotes: number;
  open = true;
  /** Where the block itself starts. At the top, `from` is where its line does. */
  start: number;
  to = -1;
  lines: string[] = [];
  /** Where each line of text starts in the source. */
  starts: number[] = [];
  text = '';
  /** Heading level, list start, or HTML block type. */
  level = 0;
  /** Info string, note label or list marker. */
  info = '';
  fence = '';
  /** Columns that belong to the marker or to the fence. */
  indent = 0;
  /** Whether a blank line stands between two blocks or two items in here. */
  loose = false;
  checked: boolean | null = null;
  align: readonly Side[] = NONE;
  tag: T.Tag | null = null;
  tags: readonly PlacedTag[] = NONE;
  kind: BlockKind;
  from: number;
  constructor(
    kind: BlockKind,
    parent: Block | null,
    from: number,
    start = from
  ) {
    this.kind = kind;
    this.parent = parent ?? this;
    this.from = from;
    this.start = start;
    this.depth = parent ? parent.depth + 1 : 0;
    this.quotes = (parent?.quotes ?? 0) + Number(kind === 'quote');
    this.kids = HOLDERS.has(kind) ? [] : NONE;
  }
}

/** Raised where a document nests deeper than its reader allows. */
export class NestingError extends RangeError {
  readonly maximum: number;
  constructor(maximum: number) {
    super(`Markdown nests deeper than ${maximum} levels.`);
    this.maximum = maximum;
    this.name = 'NestingError';
  }
}

// With `$` for the end of a line, a pattern would also stop before U+2028.
const ATX = /#{1,6}(?![^ \t\r\n])/y;
export const RULE = /([*_-])[ \t]*\1[ \t]*\1(?!.*(?!\1)[^ \t\r\n])/y;
const SETEXT = /(?:=+|-+)[ \t]*(?![^\r\n])/y;
export const FENCE = /`{3,}(?![^`\r\n]*`)|~{3,}|\${2,}(?![^$\r\n]*\$)/y;
const MARKER = /(?:[*+-]|(\d{1,9})[.)])(?![^ \t\r\n])/y;
/** Marks alone on a line. What follows decides what they are. */
const MARKS = /(?:#{1,6}|\*{1,3}|_{1,3}|\+|([-=`~])\1?)(?![^\r\n])/y;
/** The cells of an alignment row, one by one, because a row may be very long. */
const CELLS = /(?:^\|)?[ \t]*:?-+:?[ \t]*(?:\||$)/gy;
const SIDES: readonly Side[] = [null, 'left', 'right', 'center'];
/** Nothing has to follow, so an item may hold a check and no text yet. */
const TASK = /^\[([ \txX])\](?:[ \t\n]+|$)/;

/** HTML names that start a block in CommonMark. */
const BLOCK_NAMES =
  'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul';
/** Start and end conditions for the CommonMark HTML block types. */
const HTML_BLOCKS: ReadonlyArray<readonly [RegExp, RegExp?]> = [
  [
    /<(?:pre|script|style|textarea)(?=[ \t>]|$)/iy,
    /<\/(?:pre|script|style|textarea)>/i,
  ],
  ...T.MARKUP,
  [new RegExp(`</?(?:${BLOCK_NAMES})(?=[ \\t]|/?>|$)`, 'iy')],
  [new RegExp(`${T.HTML_TAG.source}[ \\t]*$`, 'iy')],
];

/**
 * One cell of a row: its source, with the backslashes before its pipes. Between
 * those pipes it has `[left, right)`. The range `[start, to)` has the pipe
 * before it, and in the last cell the rest.
 */
export type Cell = {
  from: number;
  left: number;
  right: number;
  start: number;
  text: string;
  to: number;
};

/** The cells of a row, and where each one stands in it. */
export const splitRow = (line: string): Cell[] => {
  const cells: Cell[] = [];
  const end = T.trimEnd(line).length;
  let from = T.skipBlank(line, 0);
  let start = 0;

  if (line[from] === '|') from += 1;
  for (let at = from; at <= end; at += 1) {
    if (at < end) {
      const mark = line[at];

      // A backslash hides the pipe or the backslash behind it.
      if (mark === '\\' && at + 1 < end) at += 1;
      if (mark !== '|') continue;
    } else if (from === end) break;
    const inner = T.skipBlank(line, from);

    cells.push({
      from: Math.min(inner, at),
      left: from,
      right: at,
      start,
      text: T.trimEnd(line.slice(inner, Math.min(at, end))),
      to: at,
    });
    from = at + 1;
    start = at;
  }
  const last = cells.at(-1);

  if (last) last.to = line.length;

  return cells;
};

/** The columns that an alignment row sets, or null for any other row. */
export const readSides = (row: string): readonly Side[] | null => {
  if (T.trim(row.replace(CELLS, ''))) return null;
  const cells = splitRow(row);

  return cells.length
    ? cells.map(
        ({ text }) =>
          SIDES[Number(text.startsWith(':')) + 2 * Number(text.endsWith(':'))]
      )
    : null;
};

/** Takes the first `count` characters off a text, and the lines they fill. */
const cut = (block: Block, count: number): void => {
  const gone = block.text.slice(0, count);
  const starts = block.starts.slice(gone.split('\n').length - 1);

  starts[0] += count - gone.lastIndexOf('\n') - 1;
  block.start = starts[0];
  block.starts = starts;
  block.text = block.text.slice(count);
};

const canHold = (parent: BlockKind, child: BlockKind): boolean =>
  (parent === 'list') === (child === 'item') && HOLDERS.has(parent);

/** Statements of MDX. Prose may open with these verbs, so the next word decides. */
const MODULE =
  /import (?:["'{*]|[^\s,{*"']+\s*(?:,\s*[{*]|from\s*["']))|export (?:[{*]|(?:async|class|const|default|function|let|var)\b)/y;
const [NO_MATCH, CONTAINER, LEAF, LINE_DONE] = [0, 1, 2, 3];

/** Source from an offset on, with spaces for the marks of the quotes around it. */
type View = { braces: J.Braces; from: number; text: string };

/** Whether each tag that opens in here closes again, in the right order. */
const isClosed = (pieces: readonly J.Piece[]): boolean => {
  const names: string[] = [];

  return (
    pieces.every(({ tag }) => {
      if (tag?.closing) return names.pop() === tag.name;
      if (tag && !tag.empty) names.push(tag.name);

      return true;
    }) && names.length === 0
  );
};

export type BlockOptions = Readonly<{
  /** Where the first line starts, behind a byte order mark. */
  from?: number;
  /** The input is a part of a longer source, which goes on below it. */
  goesOn?: boolean;
  /** Containers may nest this deep. More is an error, never flat text. */
  maxDepth?: number;
  refs?: T.References;
  /** More source may follow, so a last line that is still undecided shows nothing. */
  unfinished?: T.OpenLinks;
}>;

/** CommonMark's block algorithm over source offsets, plus the GFM blocks. */
export const parseBlocks = (
  input: string,
  syntax: T.Syntax,
  {
    from: first = 0,
    goesOn = false,
    maxDepth = 1000,
    refs = T.references(),
    unfinished,
  }: BlockOptions = {}
) => {
  // CommonMark reads this character as another one of the same length.
  const source = input.replaceAll('\0', '\uFFFD');
  const mdx = !!syntax.mdx;
  const root = new Block('document', null, 0);
  let tip = root;
  let matched = root;
  let oldTip = root;
  let lineFrom = 0;
  let eol = 0;
  let lastEol = 0;
  /** Where the next line starts. A multiline tag moves it. */
  let resume = first;
  /** The position, and the columns left of a tab that was used in part. */
  let at = 0;
  let column = 0;
  let spare = 0;
  /** How much deeper notes start their text here than the lines below need. */
  let hang = 0;
  /** The next content on the line, and the columns of space before it. */
  let next = 0;
  let indent = 0;
  let blank = false;
  /** Whether an item or a note starts on this line, which then is not blank. */
  let marked = false;
  /** How many quotes hold the line above, if that is blank, or else -1. */
  let gap = -1;
  /** The text that a tag may use, for each number of quotes around it. */
  const views: View[] = [];
  /** Where the last tags side by side end, and the start of their first line. */
  let held = 0;
  let holder = 0;
  /** The first line that depends on lines below, although they are not its own. */
  let unsure = Number.POSITIVE_INFINITY;
  /** The leaf that more source would go on. */
  let growing: Block | null = null;

  if (mdx) {
    views[0] = { braces: J.braceMatcher(source), from: 0, text: source };
  }

  /** Notes a line where a search found no end. Other text there could give one. */
  const miss = (to: number, line = lineFrom): void => {
    if (to < 0) unsure = Math.min(unsure, line);
  };
  /** Finds the end of the line at `from` and returns where the next starts. */
  const endLine = (from: number): number => {
    eol = from + T.sizeAt(/[^\r\n]*/y, source, from);

    return eol + (source.startsWith('\r\n', eol) ? 2 : 1);
  };
  /** Whether more source may go on this line. */
  const isPartial = (): boolean => !!unfinished && eol === source.length;
  const measure = (): void => {
    let to = column + spare;

    for (
      next = at;
      next < eol && T.isBlank(source.charCodeAt(next));
      next += 1
    ) {
      to += source[next] === '\t' ? 4 - (to % 4) : 1;
    }
    indent = to - column;
    blank = next >= eol;
  };
  const skip = (count: number): void => {
    for (let left = Math.min(count, indent); left > 0; left -= 1) {
      if (spare) spare -= 1;
      else {
        if (source[at] === '\t') spare = 3 - (column % 4);
        at += 1;
      }
      column += 1;
      indent -= 1;
    }
  };
  const skipMarker = (length: number, space: number): void => {
    skip(indent);
    at += length;
    column += length;
    measure();
    skip(space);
  };
  /** Removes definitions from a paragraph, and fixes the text of a leaf. */
  const settle = (block: Block): void => {
    block.text = block.lines.join('\n');
    if (block.kind !== 'paragraph') return;
    const isOpen = !!unfinished && block.to === source.length;
    const used = readDefinitions(
      block.text,
      refs.links,
      isOpen ? unfinished : undefined
    );

    if (used) cut(block, used);
    block.text = T.trimEnd(block.text);
    // After definitions alone, the next line starts the content again.
    if (!block.text) {
      block.lines = [];
      block.starts = [];
    }
  };
  /** Closes a block for good, or only because the source ends in it. */
  const close = (block: Block, isAtEnd = false): void => {
    const { kids, kind, parent } = block;

    block.open = false;
    tip = parent;
    if (kind === 'note' || kind === 'item' || kind === 'list') {
      block.to = Math.max(block.to, kids.at(-1)?.to ?? -1);
      const [head] = kids;
      const task =
        syntax.tasks && kind === 'item' && head?.kind === 'paragraph'
          ? TASK.exec(head.text)
          : null;

      if (task) {
        cut(head, task[0].length);
        block.checked = task[1] === 'x' || task[1] === 'X';
      }
    } else if (kind === 'quote') {
      block.to = lastEol;
    } else if (kind !== 'element') {
      // Blank lines after indented code are not part of it.
      if (kind === 'code' && !block.fence) {
        block.lines.length =
          block.lines.findLastIndex((line) => /[^ \t]/.test(line)) + 1;
      }
      const { length } = block.lines;

      settle(block);
      if (kind !== 'paragraph' || block.text) return;
      // Definitions show nothing, but an item that holds one is not empty.
      if (length) block.kind = 'definition';
      else parent.kids.pop();
    } else if (isAtEnd && unfinished) {
      block.to = Math.max(block.to, kids.at(-1)?.to ?? -1);
    } else if (!block.text) {
      // Without its closing tag, the opening tag is only source text.
      if (isAtEnd) miss(-1, block.from);
      Object.assign(block, { kids: NONE, kind: 'html', text: block.info });
      for (const kid of kids) parent.kids.push(kid);
    }
  };
  const finish = (block: Block): number => {
    close(block);
    block.to = eol;

    return LINE_DONE;
  };
  const closeUnmatched = (): void => {
    for (; oldTip !== matched; oldTip = oldTip.parent) close(oldTip);
  };
  const open = (kind: BlockKind, from = next): Block => {
    if (lineFrom > holder && lineFrom < held) miss(-1, holder);
    closeUnmatched();
    while (!canHold(tip.kind, kind)) close(tip);
    const block = new Block(kind, tip, tip === root ? lineFrom : from, from);

    if (HOLDERS.has(kind) && block.depth > maxDepth) {
      throw new NestingError(maxDepth);
    }
    if (gap === tip.quotes && tip.kids.length) tip.loose = true;
    block.to = eol;
    tip.kids.push(block);
    tip = block;

    return block;
  };
  const addLine = (block: Block): void => {
    if (!blank || block.fence || block.kind === 'html') block.to = eol;
    // Definitions above it are gone, so the paragraph starts here.
    if (block.kind === 'paragraph' && !block.lines.length) block.start = at;
    block.lines.push(' '.repeat(spare) + source.slice(at, eol));
    block.starts.push(at);
  };
  /** Whether the indent makes code. In MDX it is only layout, at any depth. */
  const isDeep = () => indent > 3 && !mdx;
  const continues = (block: Block): number => {
    const { fence, kind, level } = block;

    if (kind === 'list' || kind === 'element') return CONTAINER;
    if (kind === 'quote') {
      if (isDeep() || source[next] !== '>') return NO_MATCH;
      skipMarker(1, 1);

      return CONTAINER;
    }
    if (kind === 'note' || kind === 'item') {
      const isEmpty = kind === 'item' && !block.kids.length;

      if (blank ? isEmpty : indent < block.indent) return NO_MATCH;
      skip(blank ? indent : block.indent);

      return CONTAINER;
    }
    if (kind === 'html') return blank && level > 4 ? NO_MATCH : LEAF;
    if (kind !== 'code' && kind !== 'math') return blank ? NO_MATCH : LEAF;
    if (!fence && indent < 4 && !blank) return NO_MATCH;
    if (fence && !isDeep() && source.startsWith(fence, next)) {
      const rest = T.trimEnd(source.slice(next, eol));

      if (rest === fence[0].repeat(rest.length)) return finish(block);
    }
    skip(fence ? block.indent : 4);

    return LEAF;
  };
  const startUnderline = (paragraph: Block): number => {
    if (!T.match(SETEXT, source, next)) return NO_MATCH;
    closeUnmatched();
    settle(paragraph);
    if (!paragraph.text) return NO_MATCH;
    paragraph.kind = 'heading';
    paragraph.level = source[next] === '=' ? 1 : 2;
    paragraph.lines = [paragraph.text];

    return finish(paragraph);
  };
  /** Whether the last line may still underline a paragraph or make it a table. */
  const isUndecided = (paragraph: Block): boolean => {
    const row = source.slice(next, eol);
    const header = paragraph.lines.at(-1) ?? '';

    if (!isPartial()) return false;
    if (/^([-=])\1?[ \t]*$/.test(row)) return true;

    return (
      !!syntax.tables &&
      header.includes('|') &&
      /^[ \t|:-]+$/.test(row) &&
      splitRow(row).length < splitRow(header).length
    );
  };
  const startTable = (paragraph: Block): number => {
    const line = source.slice(next, eol);
    const row = isPartial()
      ? line.replace(/(^|\|)[ \t]*:[ \t]*$/, '$1:-')
      : line;

    const sides = syntax.tables ? readSides(row) : null;
    const { lines, starts } = paragraph;
    // The line before this one is the header, unless a definition took it. Earlier
    // lines stay a paragraph.
    const above = lines.length - 1;
    const header = lines[above] ?? '';
    const start = starts[above];

    if (!sides || splitRow(header).length !== sides.length) return NO_MATCH;
    closeUnmatched();
    lines.pop();
    starts.pop();
    if (above) paragraph.to = starts[above - 1] + lines[above - 1].length;
    close(paragraph);
    const table = open('table', start);

    table.from = above ? start : paragraph.from;
    table.lines = [header];
    table.starts = [start];
    table.align = sides;

    return LINE_DONE;
  };
  const startItem = (container: Block): number => {
    const [marker, start] = T.match(MARKER, source, next) ?? [];

    if (!marker) return NO_MATCH;
    // Only a bullet or a list from 1, with content, may end a paragraph.
    const isEmpty = !T.trim(source.slice(next + marker.length, eol));

    if (
      container.kind === 'paragraph' &&
      (isEmpty || Number(start ?? 1) !== 1)
    ) {
      return NO_MATCH;
    }
    closeUnmatched();
    const info = marker.at(-1);

    if (tip.kind !== 'list' || tip.info !== info) {
      Object.assign(open('list'), { info, level: Number(start ?? -1) });
    }
    const item = open('item');
    const before = indent + marker.length;

    marked = true;
    skipMarker(marker.length, 0);
    const spaces = blank || (indent > 4 && !mdx) ? 1 : indent;

    item.indent = before + spaces;
    skip(spaces);

    return CONTAINER;
  };
  const startHtml = (): number => {
    // A registered name never opens raw HTML, which would hide the lines below.
    if (T.isTagAhead(source, next, syntax)) return NO_MATCH;
    const line = source.slice(next, eol);
    const level = HTML_BLOCKS.findIndex(([start]) => T.match(start, line, 0));
    // The last type, any tag that is alone on its line, ends no paragraph.
    const isLast = level === HTML_BLOCKS.length - 1;

    if (level === -1 || (isLast && tip.kind === 'paragraph')) return NO_MATCH;
    // Its indent is part of the source that it shows.
    open('html', at).level = level;

    return LEAF;
  };
  /** A line of registered block tags alone. Like a rule, it ends a paragraph. */
  const startTags = (): number => {
    const tags: PlacedTag[] = [];

    for (let from = next; from < eol;) {
      const tag = T.registeredTagAt(source, from, syntax);

      if (
        !tag &&
        tags.length &&
        unfinished &&
        T.mayBecomeTag(source, from, syntax)
      ) {
        break;
      }
      if (!tag || syntax.tags?.get(tag.name) !== 'block') return NO_MATCH;
      tags.push({ from, tag });
      from = T.skipBlank(source, tag.to);
    }
    const line = open('tags');

    line.tags = tags;

    return finish(line);
  };
  /** The lines from here that have the same quotes. */
  const viewOf = ({ quotes }: Block): View => {
    const known = views[quotes];

    if (known && next < known.from + known.text.length) return known;
    const prefix = `(?:[ \\t]*>){${quotes}}`;
    const line = new RegExp(`(${prefix})([^\\r\\n]*(?:\\r\\n?|\\n|$))`, 'y');
    let text = source.slice(next, resume);

    for (;;) {
      const [raw, marks = '', rest = ''] =
        T.match(line, source, next + text.length) ?? [];

      if (!raw) break;
      text += ' '.repeat(marks.length) + rest;
    }
    const view = { braces: J.braceMatcher(text), from: next, text };

    views[quotes] = view;

    return view;
  };
  /** Source over several lines, without the indent of its first line. */
  const layout = (text: string): string => {
    const lead = new RegExp(`\\n[ \\t]{0,${next - lineFrom - hang}}`, 'g');

    return T.unixLines(text).replace(lead, '\n');
  };
  /** Tags and expressions up to the end of a line. There are none with other text. */
  const piecesOf = ({ braces, from, text }: View): J.Piece[] => {
    const pieces: J.Piece[] = [];
    let piece = J.pieceAt(text, next - from, braces);

    while (piece.to > 0 && from + piece.to > held) {
      held = from + piece.to;
      holder = lineFrom;
      pieces.push(piece);
      piece = J.pieceAfter(text, piece, braces);
    }
    miss(piece.to);
    const last = pieces.at(-1)?.to ?? 0;

    return T.match(/[ \t]*(?:[\r\n]|$)/y, text, last) ? pieces : [];
  };
  /** A block of source up to `to`, which may be on a later line. */
  const startSource = (kind: BlockKind, view: View, to: number): number => {
    const block = open(kind);

    block.lines = [layout(view.text.slice(next - view.from, to))];
    block.starts = [next];
    resume = endLine(view.from + to);

    return finish(block);
  };
  const placePiece = (
    { from, text }: View,
    { at: start, tag, to }: J.Piece
  ): void => {
    const raw = layout(text.slice(start, to));

    if (tag?.closing) {
      let element = tip;

      while (element !== root && element.tag?.name !== tag.name) {
        element = element.parent;
      }
      if (element !== root) {
        for (let block = tip; block !== element; block = block.parent) {
          close(block);
        }
        element.text = 'complete';
        finish(element);

        return;
      }
    }
    if (tag && !tag.closing) {
      const element = open('element', from + start);

      element.info = raw;
      element.tag = J.jsxTagAt(raw);
      if (!tag.empty) return;
      element.text = 'complete';
      finish(element);

      return;
    }
    const block = open(tag ? 'html' : 'expression', from + start);

    block.lines = [raw];
    block.starts = [from + start];
    finish(block);
  };
  /** Tags and expressions on lines of their own. A tag holds the blocks below it. */
  const startPieces = (container: Block): number => {
    const view = viewOf(container);
    const pieces = piecesOf(view);
    const last = pieces.at(-1);

    if (!last) return NO_MATCH;
    // Side by side, whole tags may also stand in a line.
    if (pieces.length > 1 && isClosed(pieces)) {
      return startSource('paragraph', view, last.to);
    }
    closeUnmatched();
    resume = endLine(view.from + last.to);
    for (const piece of pieces) placePiece(view, piece);

    return LINE_DONE;
  };
  /** An import or export, at the first column of a document or a component. */
  const startModule = (): number => {
    const isInText = tip.kind === 'paragraph' || tip.kind === 'table';

    if (isInText || next > lineFrom || !mdx) return NO_MATCH;
    const view = views[0];
    const to = T.match(MODULE, source, next) ? view.braces(next, '') : 0;

    miss(to);
    if (to <= 0) return NO_MATCH;
    const text = T.trimEnd(source.slice(next, to));

    return startSource('expression', view, next + text.length);
  };
  const start = (container: Block): number => {
    if (blank) return NO_MATCH;
    if (isDeep()) {
      if (tip.kind === 'paragraph') return NO_MATCH;
      const from = at;

      skip(4);
      open('code', from);

      return LEAF;
    }
    const mark = source[next];

    if (
      isPartial() &&
      (T.match(MARKS, source, next) ||
        (mark === '<' && T.mayBecomeTag(source, next, syntax)) ||
        (container.kind === 'paragraph' && isUndecided(container)))
    ) {
      return LINE_DONE;
    }
    // Most lines are prose, and only the blocks of MDX start with a letter.
    if (T.isAlpha(source.charCodeAt(next))) {
      return mark === 'i' || mark === 'e' ? startModule() : NO_MATCH;
    }
    const canNest = container.kind !== 'paragraph' || lineFrom >= held;

    if (mark === '>') {
      if (!canNest) return NO_MATCH;
      open('quote');
      skipMarker(1, 1);

      return CONTAINER;
    }
    if (mark === '<') {
      if (mdx) return startPieces(container);

      return (syntax.tags?.size && startTags()) || startHtml();
    }
    if (mark === '{' && mdx) return startPieces(container);
    const [marks] = T.match(ATX, source, next) ?? [];

    if (marks) {
      const from = T.skipBlank(source, next + marks.length);
      const text = T.trimEnd(source.slice(from, eol));
      const heading = open('heading');

      heading.level = marks.length;
      // Marks after a space only close the heading.
      heading.lines = [T.trimEnd(text.replace(/(?:^|[ \t])#+$/, ''))];
      heading.starts = [from];
      if (isPartial()) growing = heading;

      return finish(heading);
    }
    const [fence] = T.match(FENCE, source, next) ?? [];

    if (fence && (!fence.startsWith('$') || syntax.math)) {
      const info = T.trim(source.slice(next + fence.length, eol));
      const kind = fence.startsWith('$') ? 'math' : 'code';

      Object.assign(open(kind), { fence, indent, info });

      return LINE_DONE;
    }
    const [note, label] =
      (syntax.footnotes && canNest && T.match(T.NOTE_MARK, source, next)) || [];

    if (note && label) {
      const key = T.normalizeLabel(label);

      Object.assign(open('note'), { indent: 4, info: label.slice(1) });
      refs.links.set(key, T.NOTE);
      if (!refs.notes.has(key)) refs.notes.set(key, label.slice(1));
      const from = next;

      marked = true;
      skipMarker(note.length, eol);
      hang += at - from - 4;

      return CONTAINER;
    }
    if (container.kind === 'paragraph' && startUnderline(container)) {
      return LINE_DONE;
    }
    if (T.match(RULE, source, next)) return finish(open('rule'));
    const item = canNest ? startItem(container) : NO_MATCH;

    // A list marker wins over a table: `- | -` starts an item, as on GitHub.
    return item === NO_MATCH && container.kind === 'paragraph'
      ? startTable(container)
      : item;
  };
  const readLine = (): void => {
    oldTip = tip;
    let container = root;

    measure();
    for (;;) {
      const child = container.kids.at(-1);

      if (!child?.open) break;
      const result = continues(child);

      if (result === LINE_DONE) return;
      if (result === NO_MATCH) break;
      container = child;
    }
    matched = container;
    let isLeaf =
      container.kind === 'code' ||
      container.kind === 'html' ||
      container.kind === 'math';

    while (!isLeaf) {
      const result = start(container);

      if (result === LINE_DONE) return;
      if (result === NO_MATCH) break;
      container = tip;
      isLeaf = result === LEAF;
    }
    if (!isLeaf && !blank) {
      skip(indent);
      // Lazy continuation: the paragraph goes on without its markers.
      if (matched !== oldTip && tip.kind === 'paragraph') {
        addLine(tip);

        return;
      }
    }
    // More of this line may still go on what is open.
    if (!isLeaf && blank && isPartial()) return;
    closeUnmatched();
    const { kind, level } = container;

    if (blank && !marked && !container.fence) gap = container.quotes;
    if (!isLeaf && blank) return;
    const isText = isLeaf || kind === 'paragraph' || kind === 'table';

    addLine(isText ? container : open('paragraph'));
    const last = kind === 'html' && HTML_BLOCKS[level]?.[1];

    if (last && source.slice(at, eol).search(last) >= 0) finish(container);
  };

  for (; resume < source.length; lastEol = eol) {
    lineFrom = resume;
    at = resume;
    resume = endLine(resume);
    column = 0;
    spare = 0;
    hang = 0;
    marked = false;
    readLine();
    if (!blank || marked) gap = -1;
  }
  // Behind the last line ending, an HTML block that is still open has a line.
  if (
    !goesOn &&
    tip.kind === 'html' &&
    tip.level < 5 &&
    !tip.quotes &&
    /[\r\n]$/.test(source)
  ) {
    tip.lines.push('');
    tip.starts.push(source.length);
    tip.to = source.length;
  }
  if (tip.kids === NONE) growing = tip;
  for (let block = tip; block !== root; block = block.parent) {
    close(block, true);
  }

  return { growing, kids: root.kids, refs, unsure };
};

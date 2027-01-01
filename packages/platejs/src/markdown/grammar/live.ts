import * as B from './blocks';
import * as I from './inline';
import * as T from './text';

/** Returns the address that a click may open, or null. */
type LiveUrl = (url: string) => string | null;

/** A format or a token. Its marks are `[from, open)` and `[close, to)`. */
export type LiveSpan = {
  close: number;
  from: number;
  readonly kind: I.AtomKind | I.SpanKind;
  open: number;
  to: number;
  /** The address of a link, or null if nothing may open it. */
  readonly url?: string | null;
  readonly value?: string;
};

/** Stands for an inline element, which no format and no marker crosses. */
export const OBJECT = '\uFFFC';
/** Marks nested deeper stay text, because each format costs every one inside it. */
const MAX_DEPTH = 32;
// Other marks in the same word could make an address, a tag or a list.
const BEFORE = /^(?!\d)[\w'",;!?()*~-]*[a-z\d]$/i;
const WITHIN = /^[a-z\d]*$/i;
const AFTER = /^[a-z\d][\w'",;!?()*~-]*[.:]?(?:\s|$)/i;
const SPANS: ReadonlySet<LiveSpan['kind']> = new Set<I.SpanKind>([
  'bold',
  'highlight',
  'image',
  'italic',
  'link',
  'strike',
  'tag',
]);

/** One run of text and its formats, kept while the text changes. */
class LiveText implements I.InlineSink {
  /** In the order in which they open. */
  spans: LiveSpan[] = [];
  /** Labels this text asked for, found or not. */
  labels = new Set<string>();
  source = '';
  /** Where the text starts in its block. */
  at = 0;
  private isParagraph = false;
  /** Where the text behind its definitions starts. */
  private head = 0;
  private opened: LiveSpan[] = [];
  /** Whether a word may decide what a bracket or a sign of less means. */
  private isFragile = false;
  private isStale = true;

  private readonly scanner: I.InlineScanner;
  private readonly url: LiveUrl;

  constructor({ scanner, url }: LiveDoc) {
    this.scanner = scanner;
    this.url = url;
  }

  /** Takes the changed source. Only a paragraph may start with definitions. */
  update(source: string, isParagraph = true): void {
    const old = this.source;
    const isSame = !this.isStale && this.isParagraph === isParagraph;

    if (isSame && source === old) return;
    this.source = source;
    this.isParagraph = isParagraph;
    if (!isSame || !this.shift(old)) this.scan();
  }

  /** Reads the text again if it asked for one of these labels. */
  forget(labels: ReadonlySet<string>): boolean {
    const asked = [...this.labels].some((label) => labels.has(label));

    this.isStale ||= asked;

    return asked;
  }

  atom({ close, from, kind, open, to, value }: I.Atom): void {
    const { head } = this;

    this.spans.push({
      close: head + close,
      from: head + from,
      kind,
      open: head + open,
      to: head + to,
      url: kind === 'autolink' ? this.url(value) : undefined,
      value,
    });
  }

  open({ from, kind, label, to, url }: I.Edge): void {
    const { head } = this;
    const span: LiveSpan = {
      close: 0,
      from: head + from,
      kind,
      open: head + to,
      to: 0,
      url: url === undefined ? undefined : this.url(url),
    };

    this.isFragile ||= label !== undefined;
    if (this.opened.length < MAX_DEPTH) this.spans.push(span);
    this.opened.push(span);
  }

  close({ from, to }: I.Edge): void {
    const span = this.opened.pop();

    if (!span) return;
    span.close = this.head + from;
    span.to = this.head + to;
  }

  text(from: number, to: number): void {
    const { head, source } = this;

    this.isFragile ||= /[[<{]/.test(source.slice(head + from, head + to));
  }

  /** Moves the spans, if the change is inside one word of plain text. */
  private shift(old: string): boolean {
    const { source, spans } = this;
    const shared = Math.min(old.length, source.length);
    const growth = source.length - old.length;
    let from = 0;
    let to = old.length;

    while (from < shared && old[from] === source[from]) from += 1;
    while (
      to > from &&
      to + growth > from &&
      old[to - 1] === source[to + growth - 1]
    ) {
      to -= 1;
    }
    let low = Math.max(this.head, old.lastIndexOf(' ', from - 1) + 1);
    let high = old.length;

    if (this.isFragile || this.labels.size) return false;
    for (const { close, from: start, kind, open, to: end } of spans) {
      const isAtom = !SPANS.has(kind);

      if (from < end && to > start && (isAtom || from < open || to > close)) {
        return false;
      }
      for (const edge of [start, open, close, end]) {
        if (edge <= from) low = Math.max(low, edge);
        else if (edge >= to) high = Math.min(high, edge);
      }
    }
    if (
      !BEFORE.test(old.slice(low, from)) ||
      !WITHIN.test(old.slice(from, to) + source.slice(from, to + growth)) ||
      !AFTER.test(old.slice(to, high))
    ) {
      return false;
    }
    if (growth) {
      for (const span of spans) {
        if (span.from > from) span.from += growth;
        if (span.open > from) span.open += growth;
        if (span.close > from) span.close += growth;
        if (span.to > from) span.to += growth;
      }
    }

    return true;
  }

  private scan(): void {
    const { refs, scan, syntax } = this.scanner;

    this.head = this.isParagraph
      ? I.readHead(this.source, syntax, T.references())
      : 0;
    this.isFragile = false;
    this.isStale = false;
    this.labels = new Set();
    this.opened = [];
    this.spans = [];
    refs.seen = (label) => this.labels.add(label);
    scan(this.source.slice(this.head), this);
  }
}

/** The marks in front of a text. */
export type LivePrefix = Readonly<{
  /** Where the check of a task stands, or -1. */
  box: number;
  indent: string;
  isChecked: boolean;
  isOrdered: boolean;
  kind: 'blockquote' | 'heading' | 'list-item' | 'task';
  /** Of a heading, or how many quotes hold the text. */
  level: number;
  text: string;
}>;

// Every line stands alone, so a list item has any indent. Marks without a space
// behind them are still being typed.
const PREFIX =
  /^(?: {0,3}(#{1,6})[ \t]+|([ \t]*)(?:[-*+][ \t]+(?:\[([ xX])\][ \t]+)?|(\d{1,9})[.)][ \t]+)|(?:[ \t]*>[ \t]?)+)/;

const readPrefix = (line: string): LivePrefix | null => {
  const [text, marks, indent, check, number] = PREFIX.exec(line) ?? [];

  if (!text) return null;

  return {
    box: check ? text.indexOf('[') : -1,
    indent: indent ?? '',
    isChecked: !!check && check !== ' ',
    isOrdered: !!number,
    kind: marks
      ? 'heading'
      : check
        ? 'task'
        : indent === undefined
          ? 'blockquote'
          : 'list-item',
    level: marks ? marks.length : text.split('>').length - 1,
    text,
  };
};

type Columns = readonly B.Side[] | null;
/** What the lines above leave open. */
type LiveState = Readonly<{
  /** The columns of a table. */
  columns: Columns;
  /** The marks that end code or math, or nothing. */
  fence: string;
  /** The first word behind those marks. */
  language: string;
}>;

const TOP: LiveState = { columns: null, fence: '', language: '' };
const isSameState = (a: LiveState, b: LiveState): boolean =>
  a === b ||
  (a.fence === b.fence &&
    a.language === b.language &&
    String(a.columns) === String(b.columns));

type TableKind = 'table-delimiter' | 'table-header' | 'table-row';
type FenceKind = 'code-block' | 'code-fence' | 'math-block' | 'math-fence';

/** One line of a block. */
export type LiveRow = Readonly<{
  /** The cells of a table row, unless an inline element stands in it. */
  cells: readonly B.Cell[];
  /** Whether a line of marks starts or ends code or math. */
  fence: 'close' | 'open' | null;
  from: number;
  kind: FenceKind | LivePrefix['kind'] | TableKind | 'hr' | 'paragraph';
  prefix: LivePrefix | null;
  /** What is open on this line or behind it. */
  state: LiveState;
  to: number;
}>;

/** The marks that start code on a line, or nothing. */
export const readFence = (line: string): string => {
  const [marks = ''] = T.match(B.FENCE, line, T.skipBlank(line, 0)) ?? [];

  return marks.startsWith('$') ? '' : marks;
};

const PIPE = /^(?:\\.|[^\\|])*\|/;
/** An empty pair of strong marks, which a shortcut inserts. */
const EMPTY_STRONG = /^(?:\*\*|__){2,3}$/;

const columnsOf = (source = ''): Columns => {
  const end = source.indexOf('\n');
  const line = end === -1 ? source : source.slice(0, end);

  return line.includes('|') ? B.readSides(line) : null;
};

/** Reads one line. What stands above and below it decides the rest. */
const readRow = (
  line: string,
  from: number,
  above: LiveState,
  below: Columns,
  { math }: T.Syntax
): LiveRow => {
  const start = T.skipBlank(line, 0);
  const text = T.trim(line);
  const row = (
    kind: LiveRow['kind'],
    state = TOP,
    fence: LiveRow['fence'] = null,
    prefix: LivePrefix | null = null
  ): LiveRow => ({
    cells:
      (kind === 'table-header' || kind === 'table-row') &&
      !line.includes(OBJECT)
        ? B.splitRow(line)
        : [],
    fence,
    from,
    kind,
    prefix,
    state,
    to: from + line.length,
  });

  if (above.fence) {
    const name = above.fence.startsWith('$') ? 'math' : 'code';
    const isEnd =
      text.startsWith(above.fence) && text === text[0].repeat(text.length);

    return isEnd
      ? row(`${name}-fence`, TOP, 'close')
      : row(`${name}-block`, above);
  }
  const fence = readFence(line);

  if (fence) {
    const [language = ''] = T.trim(text.slice(fence.length)).split(/\s/);

    return row('code-fence', { ...TOP, fence, language }, 'open');
  }
  // Text behind the marks is math that is still being typed.
  if (math && text === '$$') {
    return row('math-fence', { ...TOP, fence: text }, 'open');
  }
  const columns = above.columns && columnsOf(line);

  if (columns) return row('table-delimiter', { ...TOP, columns });
  if ((above.columns || below) && PIPE.test(line)) {
    return above.columns
      ? row('table-row', above)
      : row('table-header', { ...TOP, columns: below });
  }
  if (T.match(B.RULE, line, start) && !EMPTY_STRONG.test(text)) {
    return row('hr');
  }
  const prefix = readPrefix(line);

  return row(prefix?.kind ?? 'paragraph', TOP, null, prefix);
};

const TEXT_KINDS: ReadonlySet<LiveRow['kind']> = new Set([
  'blockquote',
  'heading',
  'list-item',
  'paragraph',
  'table-header',
  'table-row',
  'task',
]);

type Run = { from: number; isParagraph: boolean; to: number };

/** A paragraph of source text, with any number of lines. */
export class LiveBlock {
  source = '';
  rows: LiveRow[] = [];
  /** What it leaves open for the block below. */
  after = TOP;
  /** The links and footnotes that it defines. */
  links: T.References['links'] | null = null;
  /** Another one each time that the block reads differently. */
  version = 0;
  private above: LiveState | null = null;
  private below: Columns = null;
  private runs: Run[] = [];
  private readonly held: LiveText[] = [];
  private isScanned = false;

  private readonly doc: LiveDoc;

  constructor(doc: LiveDoc) {
    this.doc = doc;
  }

  /** The text behind the markers. Only the text that changed is read again. */
  get texts(): readonly LiveText[] {
    const { doc, held, runs, source } = this;

    if (this.isScanned) return held;
    held.length = Math.min(held.length, runs.length);
    for (const [index, { from, isParagraph, to }] of runs.entries()) {
      held[index] ??= new LiveText(doc);
      held[index].at = from;
      held[index].update(source.slice(from, to), isParagraph);
    }
    this.isScanned = true;

    return held;
  }

  /** Reads the lines, unless nothing changed. */
  read(source: string, above: LiveState, below: Columns): boolean {
    if (
      this.above &&
      this.source === source &&
      isSameState(this.above, above) &&
      String(this.below) === String(below)
    ) {
      return false;
    }
    this.version += 1;
    this.source = source;
    this.above = above;
    this.below = below;
    this.isScanned = false;
    this.links = null;
    this.rows = [];
    this.runs = [];
    const lines = source.split('\n');
    let from = 0;
    let state = above;
    let isOpen = false;

    for (const [index, line] of lines.entries()) {
      const next =
        index + 1 < lines.length ? columnsOf(lines[index + 1]) : below;
      const row = readRow(line, from, state, next, this.doc.syntax);

      this.rows.push(row);
      isOpen = this.addRuns(row, T.trim(line) !== '', isOpen);
      from = row.to + 1;
      ({ state } = row);
    }
    this.after = state;
    if (source.includes(OBJECT)) {
      this.runs = this.runs.flatMap((run) => this.split(run));
    }
    for (const { from: start, isParagraph, to } of this.runs) {
      if (!isParagraph || !/^[ \t]*\[/.test(source.slice(start, to))) continue;
      const refs = T.references();

      if (!I.readHead(source.slice(start, to), this.doc.syntax, refs)) continue;
      this.links = new Map([...refs.links, ...(this.links ?? [])]);
    }

    return true;
  }

  /** Reads text again if it asked for one of these labels. */
  forget(labels: ReadonlySet<string>): boolean {
    const asked = this.held.filter((text) => text.forget(labels));

    if (asked.length) {
      this.isScanned = false;
      this.version += 1;
    }

    return asked.length > 0;
  }

  /** Adds the text of a line. Returns whether the next line may go on with it. */
  private addRuns(row: LiveRow, hasText: boolean, isOpen: boolean): boolean {
    const { cells, from, kind, prefix, to } = row;

    if (!hasText || !TEXT_KINDS.has(kind)) return false;
    if (cells.length) {
      for (const { from: start, text } of cells) {
        if (!text) continue;
        this.runs.push({
          from: from + start,
          isParagraph: false,
          to: from + start + text.length,
        });
      }

      return false;
    }
    const last = this.runs.at(-1);

    // A format may go on over a line break, as it does in a document.
    if (isOpen && last && kind === 'paragraph') last.to = to;
    else {
      this.runs.push({
        from: from + (prefix?.text.length ?? 0),
        isParagraph: kind !== 'heading',
        to,
      });
    }

    return kind !== 'heading' && !kind.startsWith('table');
  }

  /** The parts of a run between inline elements. */
  private split(run: Run): Run[] {
    let { from } = run;

    return this.source
      .slice(run.from, run.to)
      .split(OBJECT)
      .map((text, index) => {
        const part = {
          from,
          isParagraph: run.isParagraph && index === 0,
          to: from + text.length,
        };

        from = part.to + 1;

        return part;
      });
  }
}

/** Labels whose definition is not the same in both. */
const staleLabels = (
  before: T.References['links'],
  after: T.References['links']
): Set<string> =>
  new Set(
    [...before.keys(), ...after.keys()].filter((label) => {
      const [old, next] = [before.get(label), after.get(label)];

      return old?.url !== next?.url || old?.title !== next?.title;
    })
  );

/** Every block of a document, read again only as far as a change reaches. */
export class LiveDoc {
  blocks: readonly LiveBlock[] = [];
  readonly scanner: I.InlineScanner;
  private readonly refs = T.references();

  readonly syntax: T.Syntax;
  readonly url: LiveUrl;

  constructor(syntax: T.Syntax, url: LiveUrl) {
    this.syntax = syntax;
    this.url = url;
    this.scanner = I.inlineScanner(syntax, this.refs);
  }

  /**
   * Replaces the blocks `[from, to)`. Returns those that read differently with
   * the same source, because of a fence, a table or a definition elsewhere.
   */
  splice(from: number, to: number, sources: readonly string[]): Set<number> {
    const gone = this.blocks.slice(from, to);
    const end = from + sources.length;
    const others = new Set<number>();
    let defines = gone.some((block) => block.links);

    if (gone.length !== sources.length) {
      const fresh = sources.map(
        (_, index) => gone[index] ?? new LiveBlock(this)
      );

      this.blocks = this.blocks
        .slice(0, from)
        .concat(fresh, this.blocks.slice(to));
    }
    const { blocks } = this;
    const sourceOf = (index: number): string =>
      index >= from && index < end
        ? sources[index - from]
        : (blocks[index]?.source ?? '');
    // The block above a change may become the header of a table.
    let index = Math.max(0, from - 1);
    let state = blocks[index - 1]?.after ?? TOP;

    for (; index < blocks.length; index += 1) {
      const block = blocks[index];
      const source = sourceOf(index);
      const isSame = block.source === source;
      const defined = !!block.links;

      if (block.read(source, state, columnsOf(sourceOf(index + 1)))) {
        defines ||= defined || !!block.links;
        if (isSame) others.add(index);
      } else if (index >= end) break;
      state = block.after;
    }
    if (defines) for (const asked of this.define()) others.add(asked);

    return others;
  }

  /** Collects the definitions again. Returns the blocks that used another one. */
  private define(): number[] {
    const { blocks, refs } = this;
    const links = new Map<string, T.Definition>();

    for (const block of blocks) {
      for (const [label, link] of block.links ?? []) {
        if (!links.has(label)) links.set(label, link);
      }
    }
    const stale = staleLabels(refs.links, links);

    refs.links = links;

    return stale.size
      ? [...blocks.keys()].filter((index) => blocks[index].forget(stale))
      : [];
  }
}

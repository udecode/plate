import {
  type Block,
  type BlockOptions,
  NestingError,
  parseBlocks,
  splitRow,
} from './grammar/blocks';
import * as I from './grammar/inline';
import * as T from './grammar/text';
import type {
  Nodes,
  Parent,
  Point,
  Position,
  Root,
  RootContent,
  TableRow,
  Text,
} from './mdast';

/** Tags that Plate writes itself, to break a line and to put a list in a cell. */
const BREAK_TAG = /^<br\s*\/?>$/;
const LIST_TAG = /^(?:input|li|ol|ul)$/;

/** Finds the line and column of an offset. Lookups mostly ascend. */
export const sourcePoints = (source: string) => {
  const ending = /\r\n?|\n/g;
  const starts = [0];
  let line = 0;

  while (ending.test(source)) starts.push(ending.lastIndex);

  return (offset: number): Required<Point> => {
    const isIn = (index: number) =>
      offset >= starts[index] &&
      offset < (starts[index + 1] ?? Number.POSITIVE_INFINITY);

    if (isIn(line + 1)) line += 1;
    else if (!isIn(line)) {
      let high = starts.length - 1;

      line = 0;
      while (line < high) {
        const middle = Math.ceil((line + high) / 2);

        if (starts[middle] <= offset) line = middle;
        else high = middle - 1;
      }
    }

    // A tab is one column, as in other tools that read mdast.
    return { column: offset - starts[line] + 1, line: line + 1, offset };
  };
};

/** The parts of a text that its source escapes, so they are no markup. */
const escapes = new WeakMap<Text, Array<readonly [from: number, to: number]>>();

export const markEscaped = (text: Text, from: number, to: number): void => {
  const parts = escapes.get(text);

  if (parts) parts.push([from, to]);
  else escapes.set(text, [[from, to]]);
};

export const isEscapedIn = (text: Text, from: number, to: number): boolean =>
  !!escapes.get(text)?.some(([start, end]) => start < to && end > from);

/** Copies what is known about `from` to a text that holds it at `offset`. */
export const copyEscapes = (from: Text, to: Text, offset = 0): void => {
  for (const [start, end] of escapes.get(from) ?? []) {
    markEscaped(to, start + offset, end + offset);
  }
};

/** Joins the texts that `separate` split, once no transform can see them. */
export const joinTexts = (parent: { children: Nodes[] }): void => {
  const children: Nodes[] = [];

  for (const child of parent.children) {
    const last = children.at(-1);

    if (last?.type === 'text' && child.type === 'text') {
      copyEscapes(child, last, last.value.length);
      last.value += child.value;
      last.position =
        last.position && child.position
          ? { end: child.position.end, start: last.position.start }
          : undefined;
      continue;
    }
    if ('children' in child) joinTexts(child);
    children.push(child);
  }
  parent.children = children;
};

/** A registered tag that has no partner yet. */
export type TagMarker = {
  flow: boolean;
  position: Position;
  raw: string;
  tag: T.Tag;
  type: 'markdownTagMarker';
};

export type ReadOptions = Readonly<{
  /** The tree may be this deep. More is an error, never flat text. */
  maxDepth?: number;
  /** Starts a text at each escape, so no transform matches across one. */
  separate?: boolean;
  /** More source may follow, so the leaf at the end shows what it has so far. */
  unfinished?: T.OpenLinks;
}>;

const MARKS = {
  bold: 'strong',
  italic: 'emphasis',
  strike: 'delete',
} as const;

/** A node that spans may still go into. */
type OpenNode = { children: Nodes[]; position: Position };

/** What a brace holds, without the braces. */
const inBraces = (raw: string) => raw.slice(1, -1);

/**
 * The one sink that makes a tree. Every other consumer of the grammar starts
 * from these nodes or from their positions.
 */
const markdownReader = (
  source: string,
  syntax: T.Syntax,
  refs: T.References,
  {
    growing,
    maxDepth = 1000,
    separate = false,
    unfinished,
  }: ReadOptions & { growing?: Block | null } = {}
) => {
  const point = sourcePoints(source);
  const range = (from: number, to: number): Position => {
    const start = point(from);

    return { end: point(to), start };
  };
  const scanner = I.inlineScanner(syntax, refs);
  let s = '';
  /** Where each piece of `s` starts, in `s` and in the source. */
  let cuts: number[] = [];
  let starts: readonly number[] = [];
  let piece = 0;
  let parent: OpenNode = { children: [], position: range(0, 0) };
  /** The nodes around `parent`. */
  const outer: OpenNode[] = [];
  let depth = 0;
  /** The text of the outermost image, or null outside of one. */
  let alt: string | null = null;
  let images = 0;
  let imageFrom = 0;
  let hasTags = false;
  let isInCell = false;

  const sourceOf = (at: number, isEnd = false): number => {
    const starting = (index: number) =>
      isEnd ? cuts[index] < at : cuts[index] <= at;

    while (piece + 1 < cuts.length && starting(piece + 1)) piece += 1;
    while (piece > 0 && !starting(piece)) piece -= 1;
    const from = starts[piece] + at - cuts[piece];
    // The backslash of a pipe is gone from the text of its cell.
    const isPipe = !isEnd && s[at] === '|' && at === cuts[piece];

    return isPipe && source[from - 1] === '\\' ? from - 1 : from;
  };
  const rangeOf = ({ from, to }: { from: number; to: number }): Position =>
    range(sourceOf(from), sourceOf(to, true));
  const push = (node: Nodes): void => {
    parent.children.push(node);
  };
  /** Behind the line ending at `at`, which may be two characters. */
  const behindLine = (at: number): number => {
    const from = sourceOf(at);

    return from + (source.startsWith('\r\n', from) ? 2 : 1);
  };
  const put = (
    value: string,
    from: number,
    end: number,
    isEscape = false
  ): void => {
    if (alt !== null) {
      alt += value;

      return;
    }
    const last = parent.children.at(-1);
    const isApart =
      separate &&
      last?.type === 'text' &&
      (isEscape || isEscapedIn(last, 0, last.value.length));

    if (last?.type === 'text' && last.position && !isApart) {
      const { length } = last.value;

      last.value += value;
      last.position.end = point(end);
      if (isEscape) markEscaped(last, length, last.value.length);

      return;
    }
    const text: Text = {
      position: range(sourceOf(from), end),
      type: 'text',
      value,
    };

    push(text);
    if (isEscape) markEscaped(text, 0, value.length);
  };
  const enter = (node: Parent): void => {
    if (depth + outer.length >= maxDepth) throw new NestingError(maxDepth);
    push(node);
    outer.push(parent);
    parent = node as OpenNode;
  };
  const leave = (): void => {
    parent = outer.pop() ?? parent;
  };
  const element = (
    { attributes, name }: T.Tag,
    type: 'mdxJsxFlowElement' | 'mdxJsxTextElement',
    position: Position
  ) =>
    ({ attributes, children: [], name: name || null, position, type }) as
      | Extract<Nodes, { type: 'mdxJsxFlowElement' }>
      | Extract<Nodes, { type: 'mdxJsxTextElement' }>;
  /** Whether a JSX tag is HTML that Plate writes, and no component has its name. */
  const isHtml = ({ name }: T.Tag, raw: string): boolean =>
    !syntax.tags?.has(name) &&
    (BREAK_TAG.test(raw) || (isInCell && LIST_TAG.test(name)));
  const marker = (
    raw: string,
    tag: T.Tag,
    position: Position,
    flow: boolean
  ): Nodes => {
    hasTags = true;

    const node: TagMarker = {
      flow,
      position,
      raw,
      tag,
      type: 'markdownTagMarker',
    };

    return node as unknown as Nodes;
  };
  const note = (label: string) => {
    const key = T.normalizeLabel(label);

    return {
      identifier: key.slice(1).toLowerCase(),
      label: T.unescape(refs.notes.get(key) ?? label.slice(1)),
    };
  };
  const wikilink = ({ from, value }: I.Atom, position: Position): Nodes => {
    const { aliasFrom: _, ...parts } = I.readWikilink(value) ?? {
      aliasFrom: 0,
      target: value,
    };

    return {
      ...parts,
      ...(s[from] === '!' ? { embed: true } : {}),
      position,
      type: 'wikilink',
    };
  };
  const atomNode = (atom: I.Atom): Nodes => {
    const { kind, tag, value } = atom;
    const position = rangeOf(atom);

    if (tag && kind === 'tag') {
      if (!syntax.mdx) return marker(value, tag, position, false);

      return isHtml(tag, value)
        ? { position, type: 'html', value }
        : element(tag, 'mdxJsxTextElement', position);
    }
    switch (kind) {
      case 'code': {
        return { position, type: 'inlineCode', value };
      }
      case 'expression': {
        return { position, type: 'mdxTextExpression', value: inBraces(value) };
      }
      case 'html': {
        return {
          ...(tag ? { data: { markdownTagRepair: 'unmatched' } } : {}),
          position,
          type: 'html',
          value,
        };
      }
      case 'math': {
        return { position, type: 'inlineMath', value };
      }
      case 'note': {
        return { ...note(`^${value}`), position, type: 'footnoteReference' };
      }
      default: {
        return wikilink(atom, position);
      }
    }
  };
  const sink: I.InlineSink = {
    atom(atom) {
      const { close, from, kind, open, tag, to, value } = atom;

      if (kind === 'char') {
        // A stream hides what means nothing yet.
        if (!value) return;
        if (value === '\n' && s[open] === '\n') {
          put(value, open, behindLine(open));
        } else put(value, from, sourceOf(to, true), /[&\\]/.test(s[from]));

        return;
      }
      if (kind === 'autolink') {
        if (value && alt === null) {
          enter({
            children: [],
            position: rangeOf(atom),
            title: null,
            type: 'link',
            url: value,
          });
        }
        put(s.slice(open, close), open, sourceOf(close, true));
        if (value && alt === null) leave();

        return;
      }
      if (kind === 'break' && alt === null) {
        push({
          position: range(sourceOf(from), behindLine(open)),
          type: 'break',
        });
      } else if (alt === null) push(atomNode(atom));
      else if (kind === 'wikilink') alt += s.slice(from, to);
      else if (!tag && kind !== 'note') alt += value;
    },
    close(edge) {
      const { kind, title = null, to, url = '' } = edge;
      const end = sourceOf(to, true);

      if (kind === 'image') images -= 1;
      if (alt === null) {
        if (edge.tag && isHtml(edge.tag, '')) {
          push({
            position: rangeOf(edge),
            type: 'html',
            value: s.slice(edge.from, to),
          });

          return;
        }
        parent.position.end = point(end);
        leave();
      } else if (images === 0) {
        const position = range(imageFrom, end);

        push({ alt, position, title, type: 'image', url });
        alt = null;
      }
    },
    open(edge) {
      const { kind, tag, title = null, url = '' } = edge;

      if (kind === 'image') {
        if (images === 0) {
          alt = '';
          imageFrom = sourceOf(edge.from);
        }
        images += 1;

        return;
      }
      if (alt !== null) return;
      const position = rangeOf(edge);

      if (tag && isHtml(tag, '')) {
        push({ position, type: 'html', value: s.slice(edge.from, edge.to) });
      } else if (tag) enter(element(tag, 'mdxJsxTextElement', position));
      else if (kind === 'link') {
        enter({ children: [], position, title, type: 'link', url });
      } else if (kind !== 'highlight' && kind !== 'tag') {
        // Only live text has highlights, a document reads them as text.
        enter({ children: [], position, type: MARKS[kind] });
      }
    },
    text(from, to) {
      put(s.slice(from, to), from, sourceOf(to, true));
    },
  };
  /** Reads the inline text of a leaf into its node. */
  const inline = <TNode extends Parent>(
    node: TNode,
    text: string,
    pieces: { cuts: number[]; starts: readonly number[] },
    isGrowing = false
  ): TNode => {
    if (!text) return node;
    s = text;
    ({ cuts, starts } = pieces);
    piece = 0;
    outer.push(parent);
    parent = node as OpenNode;
    scanner.scan(text, sink, isGrowing ? unfinished : undefined);
    leave();

    return node;
  };
  const lines = ({ starts: from, text }: Block) => {
    const at = [0];

    for (
      let end = text.indexOf('\n');
      end >= 0;
      end = text.indexOf('\n', end + 1)
    ) {
      at.push(end + 1);
    }

    return { cuts: at, starts: from };
  };
  /**
   * A cell without the backslashes before its pipes. As in other readers, code
   * in MDX keeps them.
   */
  const cellText = (raw: string, from: number) => {
    const code: Array<{ from: number; to: number }> = [];
    const keep = (part: I.Atom | I.Edge): void => {
      if (part.tag || /^(?:expression|html)$/.test(part.kind)) code.push(part);
    };

    if (syntax.mdx && /[<{]/.test(raw) && raw.includes('\\|')) {
      scanner.scan(raw, { atom: keep, close: keep, open: keep, text() {} });
    }
    const pieces = { cuts: [0], starts: [from] };
    let next = 0;
    let gone = 0;
    const text = raw.replace(/\\\|/g, (mark, at: number) => {
      while (next < code.length && code[next].to <= at) next += 1;
      if (next < code.length && code[next].from < at) return mark;
      pieces.cuts.push(at - gone);
      pieces.starts.push(from + at + 1);
      gone += 1;

      return '|';
    });

    return { pieces, text };
  };
  const table = (block: Block): Nodes => {
    const { align, lines: rows, starts: from, to } = block;
    const rowAt = (row: string, index: number): TableRow => {
      const at = from[index];
      const cells = splitRow(row);
      const last = cells.at(-1);
      // Without a pipe behind it, the last cell may still go on.
      const isOpen =
        block === growing &&
        at + row.length === source.length &&
        !!last &&
        last.from + last.text.length === T.trimEnd(row).length;

      // A row that is only a pipe has one empty cell.
      if (cells.length === 0) {
        const end = row.length;

        cells.push({
          from: 0,
          left: 0,
          right: end,
          start: 0,
          text: '',
          to: end,
        });
      }

      return {
        children: cells.map((cell) => {
          const { pieces, text } = cellText(cell.text, at + cell.from);

          isInCell = true;
          const node = inline(
            {
              children: [],
              position: range(at + cell.start, at + cell.to),
              type: 'tableCell',
            },
            text,
            pieces,
            isOpen && cell === last
          );

          isInCell = false;

          return node;
        }),
        position: range(at, at + row.length),
        type: 'tableRow',
      };
    };

    return {
      align: [...align],
      children: rows.map(rowAt),
      position: range(from[0], to),
      type: 'table',
    };
  };
  const code = ({ info, text }: Block, position: Position): Nodes => {
    const [, lang, meta] = /^([^ \t]*)[ \t]*(.*)$/s.exec(info) ?? [];

    return {
      lang: lang ? T.unescape(lang) : null,
      meta: meta ? T.unescape(meta) : null,
      position,
      type: 'code',
      value: text,
    };
  };
  const read = (block: Block, into: Nodes[]): void => {
    const { checked, info, kids, kind, level, loose, start, tag, text } = block;

    if (kind === 'definition') return;
    if (kind === 'tags') {
      for (const { from, tag: placed } of block.tags) {
        const raw = source.slice(from, placed.to);

        into.push(marker(raw, placed, range(from, placed.to), true));
      }

      return;
    }
    const position = range(start, block.to);
    const children = <TChild extends RootContent>(): TChild[] => {
      const nodes: Nodes[] = [];

      depth += 1;
      for (const kid of kids) read(kid, nodes);
      depth -= 1;

      return nodes as TChild[];
    };

    switch (kind) {
      case 'code': {
        into.push(code(block, position));
        break;
      }
      case 'element': {
        if (!tag) break;
        if (kids.length === 0 && isHtml(tag, info)) {
          into.push({ position, type: 'html', value: info });
          break;
        }
        into.push(
          Object.assign(element(tag, 'mdxJsxFlowElement', position), {
            children: children(),
          })
        );
        break;
      }
      case 'expression': {
        into.push(
          text.startsWith('{')
            ? { position, type: 'mdxFlowExpression', value: inBraces(text) }
            : { position, type: 'mdxjsEsm', value: text }
        );
        break;
      }
      case 'heading':
      case 'paragraph': {
        const node: Nodes =
          kind === 'paragraph'
            ? { children: [], position, type: kind }
            : {
                children: [],
                depth: level as 1 | 2 | 3 | 4 | 5 | 6,
                position,
                type: kind,
              };

        into.push(inline(node, text, lines(block), block === growing));
        break;
      }
      case 'html': {
        into.push({
          ...(syntax.mdx ? { data: { markdownTagRepair: 'unmatched' } } : {}),
          position,
          type: kind,
          value: text,
        });
        break;
      }
      case 'item': {
        into.push({
          checked,
          children: children(),
          position,
          spread: loose,
          type: 'listItem',
        });
        break;
      }
      case 'list': {
        into.push({
          children: children(),
          ordered: level >= 0,
          position,
          spread: loose,
          start: level < 0 ? null : level,
          type: kind,
        });
        break;
      }
      case 'math': {
        into.push({
          meta: info ? T.unescape(info) : null,
          position,
          type: kind,
          value: text,
        });
        break;
      }
      case 'note': {
        into.push({
          ...note(`^${info}`),
          children: children(),
          position,
          type: 'footnoteDefinition',
        });
        break;
      }
      case 'quote': {
        into.push({ children: children(), position, type: 'blockquote' });
        break;
      }
      case 'rule': {
        into.push({ position, type: 'thematicBreak' });
        break;
      }
      case 'table': {
        into.push(table(block));
        break;
      }
      default: {
        throw new TypeError(`Unknown Markdown block "${kind}".`);
      }
    }
  };

  return {
    /** Whether a registered tag still waits for its partner. */
    get hasTags() {
      return hasTags;
    },
    point,
    /** The nodes of one top-level block. Tags and definitions vary in number. */
    read(block: Block): RootContent[] {
      const nodes: Nodes[] = [];

      hasTags = false;
      read(block, nodes);

      return nodes as RootContent[];
    },
  };
};

export const BYTE_ORDER_MARK = '\uFEFF';

/** Reads a whole source. Its positions are those of the source it was given. */
export const readMarkdown = (
  source: string,
  syntax: T.Syntax = T.commonmark,
  options: BlockOptions & ReadOptions = {}
) => {
  const from = options.from ?? (source.startsWith(BYTE_ORDER_MARK) ? 1 : 0);
  const { growing, kids, refs, unsure } = parseBlocks(source, syntax, {
    ...options,
    from,
  });
  const reader = markdownReader(source, syntax, refs, { ...options, growing });
  const children: RootContent[] = [];
  let hasTags = false;

  for (const block of kids) {
    for (const node of reader.read(block)) children.push(node);
    hasTags ||= reader.hasTags;
  }
  const { point } = reader;
  const start = point(from);
  const tree: Root = {
    children,
    position: { end: point(source.length), start },
    type: 'root',
  };

  return { growing, hasTags, refs, tree, unsure };
};

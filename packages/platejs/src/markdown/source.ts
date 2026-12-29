import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
} from '../core';
import type { MarkdownPart } from './decode';
import { MarkdownDiagnostics } from './diagnostics';
import { BYTE_ORDER_MARK, readMarkdownFrontmatter } from './frontmatter';
import type { Block } from './grammar/blocks';
import { lineStart, references, type References } from './grammar/text';
import { landsMarkdownParagraph } from './paragraphs';
import {
  convertText,
  nodesOf,
  normalizeDocumentChildren,
  readMarkdownDocument,
} from './parse';
import { getMarkdownParser } from './parser';
import type { MarkdownRuntime } from './runtime';
import { type MarkdownStyle, styleOf } from './style';
import type {
  MarkdownDiagnostic,
  MarkdownDocumentParseResult,
  MarkdownParsePolicy,
  Value,
} from './types';

type Range = readonly [from: number, to: number];

/** Blocks that share their text, as the items of a list do. */
export type SourceUnit = Readonly<{
  /** The blocks that the text reads as. */
  blocks: readonly Descendant[];
  /** Whether reading the text lost something. */
  isLossy: boolean;
  /** Where the blocks stand in `text`, which has whole lines. */
  range: Range;
  /** Where each block stands in `text`. */
  ranges: readonly Range[];
  text: string;
}>;

/** Text in pieces: a gap, then a unit and the gap below it, and so on. */
export type SourceCut = Readonly<{
  /** Text of no block, such as blank lines, comments and definitions. */
  gaps: readonly string[];
  units: readonly SourceUnit[];
}>;

export type MarkdownSource = SourceCut &
  Readonly<{
    /** The byte order mark and the front matter, which stand above the first gap. */
    front: string;
    /** What the document stores as its front matter. */
    frontmatter: unknown;
    newline: '\n' | '\r\n';
    /** An offset behind all those that a list id of the units was made from. */
    nextOffset: number;
    refs: References;
    /** Below this many units, a change can give text above it another meaning. */
    settled: number;
    style: MarkdownStyle;
    text: string;
  }>;

type Content = Readonly<{
  /** The content with the ids of inline nodes, which the source may set. */
  named: string;
  /** The content without any id. */
  plain: string;
}>;

const contents = new WeakMap<Descendant, Content>();

/** What a block says. Only the pattern of the lists inside it counts, and not its own list. */
export const contentOf = (block: Descendant): Content => {
  const known = contents.get(block);

  if (known) return known;
  let hasNames = false;
  const write = (withNames: boolean): string => {
    const lists = new Map<unknown, number>();
    const strip = (node: Descendant, isInline: boolean): object => {
      const out: Record<string, unknown> = {};

      for (const key of Object.keys(node).sort()) {
        const value: unknown = Reflect.get(node, key);

        if (key === 'id' && !isTextNode(node)) {
          hasNames ||= isInline;
          if (isInline && withNames) out.id = value;
        } else if (key === 'listId') {
          if (node === block) continue;
          if (!lists.has(value)) lists.set(value, lists.size);
          out.listId = lists.get(value);
        } else if (key !== 'children') out[key] = value;
      }
      if (isElementNode(node)) {
        const hasText = node.children.some(isTextNode);

        out.children = node.children.map((child) => strip(child, hasText));
      }

      return out;
    };

    return JSON.stringify(strip(block, false));
  };
  const plain = write(false);
  const content = { named: hasNames ? write(true) : plain, plain };

  contents.set(block, content);

  return content;
};

/** Whether `block` says what `read` says. An id counts when the source sets it. */
export const isSameContent = (read: Descendant, block: Descendant): boolean => {
  const { named, plain } = contentOf(read);
  const other = contentOf(block);

  return plain === other.plain && (named === plain || named === other.named);
};

/** Pairs the list ids of two documents one for one. A missing id fits every other. */
export const createListPairs = () => {
  const lefts = new Map<string, string>();
  const rights = new Map<string, string>();

  return {
    /** Keeps `right` from being paired. */
    block: (right: Descendant): void => {
      const { listId } = right as ElementNode;

      if (typeof listId === 'string') rights.set(listId, '');
    },
    fit: (left: Descendant, right: Descendant): boolean => {
      const { listId: a } = left as ElementNode;
      const { listId: b } = right as ElementNode;

      if (typeof a !== 'string' || typeof b !== 'string') return true;
      if ((lefts.get(a) ?? b) !== b || (rights.get(b) ?? a) !== a) return false;
      lefts.set(a, b);
      rights.set(b, a);

      return true;
    },
  };
};

/** Whether `blocks` say what `read` says, in the same lists. */
export const areSameBlocks = (
  read: readonly Descendant[],
  blocks: readonly Descendant[]
): boolean => {
  const lists = createListPairs();

  return (
    read.length === blocks.length &&
    read.every(
      (block, at) =>
        isSameContent(block, blocks[at]) && lists.fit(block, blocks[at])
    )
  );
};

const lineEnd = (text: string, at: number): number => {
  if (at > 0 && /[\n\r]/.test(text[at - 1])) return at;
  const ending = /[\n\r]/g;

  ending.lastIndex = at;

  return ending.exec(text)?.index ?? text.length;
};

/** Source text, and what it became. */
type Reading = Readonly<{
  /** The blocks before the schema fit them. */
  blocks: readonly ElementNode[];
  diagnostics: readonly MarkdownDiagnostic[];
  fitted: readonly Descendant[];
  /** Where the first gap starts. */
  from: number;
  growing: Block | null;
  /** What the offsets in `parts` and `diagnostics` count from. */
  offset: number;
  parts: readonly MarkdownPart[];
  text: string;
}>;

type Group = {
  end: number;
  first: number;
  /** The first and last line of the group. */
  from: number;
  isLossy: boolean;
  last: number;
  ranges: Array<[from: number, to: number]>;
  start: number;
  to: number;
};

/** Finds the blocks that share text, or returns null when their places are unclear. */
const groupBlocks = ({
  blocks,
  fitted,
  from: top,
  growing,
  offset,
  parts,
  text,
}: Reading): Group[] | null => {
  const owners = new Map<Descendant, number>();
  const own = new Set(parts.flatMap(({ nodes }) => nodes));
  const groups: Group[] = [];

  if (blocks.length !== fitted.length) return null;
  for (const [index, block] of blocks.entries()) {
    // A paragraph around inline nodes belongs to each part with one of them.
    for (const node of own.has(block) ? [block] : block.children) {
      owners.set(node, index);
    }
  }
  for (const { nodes, root } of parts) {
    const found = nodes.flatMap((node) => owners.get(node) ?? []);
    const [first] = found;

    if (first === undefined) continue;
    const start = (root.position?.start.offset ?? Number.NaN) - offset;
    const end = (root.position?.end.offset ?? Number.NaN) - offset;
    let group = groups.at(-1);

    if (!(start >= (group?.end ?? 0) && end >= start)) return null;
    if (!group || (first > group.last && lineStart(text, start) >= group.to)) {
      if (first !== (group?.last ?? -1) + 1) return null;
      group = {
        end,
        first,
        from: Math.max(top, lineStart(text, start)),
        isLossy: false,
        last: first,
        ranges: [],
        start,
        to: end,
      };
      groups.push(group);
    }
    const items =
      root.type === 'list' && root.children.length === nodes.length
        ? root.children
        : [];

    group.end = end;
    group.last = found.at(-1) ?? first;
    group.to = lineEnd(text, end);
    for (const [at, node] of nodes.entries()) {
      const index = owners.get(node);

      if (index === undefined) continue;
      const { position } = items[at] ?? root;
      const from = (position?.start.offset ?? offset + start) - offset;
      const to = (position?.end.offset ?? offset + end) - offset;
      const range = group.ranges[index - group.first];

      if (range) range[1] = to;
      else group.ranges[index - group.first] = [from, to];
    }
  }
  const last = groups.at(-1);

  // Without its closing mark, a block has all lines to the end, also blank ones.
  if (last && (growing?.fence || growing?.kind === 'html')) {
    last.to = text.length;
  }

  return (last?.last ?? -1) + 1 === blocks.length ? groups : null;
};

/** The places where reading lost something, from the first to the last. */
const lossesIn = ({ diagnostics, offset }: Reading): Range[] =>
  diagnostics
    .flatMap((diagnostic): Range[] => {
      if (!('impact' in diagnostic) || diagnostic.impact !== 'lossy') return [];
      const { end, start } =
        ('source' in diagnostic ? diagnostic.source : undefined) ?? {};

      return start?.offset === undefined
        ? []
        : [[start.offset - offset, (end?.offset ?? start.offset) - offset]];
    })
    .sort(([a], [b]) => a - b);

/** Marks each group that a loss touches. Both are in order. */
const markLosses = (
  groups: readonly Group[],
  losses: readonly Range[]
): void => {
  let next = 0;

  for (const [from, to] of losses) {
    while (next < groups.length && groups[next].end <= from) next += 1;
    for (let at = next; at < groups.length && groups[at].start <= to; at += 1) {
      groups[at].isLossy = true;
    }
  }
};

const BLANK_LINES = /^(?:[ \t]*(?:\r\n?|\n))+/;

const cutSource = (reading: Reading): SourceCut & { isWhole: boolean } => {
  const { blocks, fitted, from, text } = reading;
  const found = groupBlocks(reading);
  const losses = lossesIn(reading);

  if (!found) {
    const body = text.slice(from);
    const start =
      blocks.length > 0
        ? from + (body.match(BLANK_LINES)?.[0].length ?? 0)
        : text.length;
    const end = Math.max(start, lineEnd(text, text.trimEnd().length));
    const range: Range = [0, end - start];

    return {
      gaps: [text.slice(from, start), text.slice(end)],
      isWhole: true,
      units: [
        {
          blocks: fitted,
          isLossy: losses.length > 0,
          range,
          ranges: fitted.map(() => range),
          text: text.slice(start, end),
        },
      ],
    };
  }
  markLosses(found, losses);
  const gaps: string[] = [];
  let end = from;

  for (const group of found) {
    gaps.push(text.slice(end, group.from));
    end = group.to;
  }
  gaps.push(text.slice(end));

  return {
    gaps,
    isWhole: false,
    units: found.map((group) => {
      const own = text.slice(group.from, group.to);

      return {
        blocks: fitted.slice(group.first, group.last + 1),
        isLossy: group.isLossy || !own.isWellFormed(),
        range: [group.start - group.from, group.end - group.from],
        ranges: group.ranges.map(([start, to]) => [
          start - group.from,
          to - group.from,
        ]),
        text: own,
      };
    }),
  };
};

/** The line ending that a text has first. */
const newlineOf = (text: string): '\n' | '\r\n' =>
  /\r\n|\n/.exec(text)?.[0] === '\r\n' ? '\r\n' : '\n';

const topOf = (text: string): Pick<MarkdownSource, 'front' | 'frontmatter'> => {
  const { end = Number(text.startsWith(BYTE_ORDER_MARK)), ...frontmatter } =
    readMarkdownFrontmatter(text.toWellFormed()) ?? {};

  return {
    front: text.slice(0, end),
    frontmatter: 'value' in frontmatter ? frontmatter : undefined,
  };
};

/** The source without its body, for a text that cannot be read. */
export const topOfSource = (text: string): MarkdownSource => {
  const top = topOf(text);

  return {
    ...top,
    gaps: [''],
    newline: newlineOf(text),
    nextOffset: text.length + 1,
    refs: references(),
    settled: 0,
    style: {},
    text: top.front,
    units: [],
  };
};

/** Parses a document, and cuts its source into units. */
export const readMarkdownSource = <V extends Value = Value>(
  runtime: MarkdownRuntime,
  text: string,
  policy: MarkdownParsePolicy
): Readonly<
  | {
      result: Extract<MarkdownDocumentParseResult<V>, { ok: false }>;
      source: null;
    }
  | {
      result: Extract<MarkdownDocumentParseResult<V>, { ok: true }>;
      source: MarkdownSource;
    }
> => {
  const read = readMarkdownDocument<V>(runtime, text, policy);
  const { blocks, growing, parts, refs, result, unsure } = read;

  if (!result.ok) return { result, source: null };
  const top = topOf(text);
  const { front } = top;
  const { isWhole, ...cut } = cutSource({
    blocks,
    diagnostics: result.diagnostics,
    fitted: result.document.children,
    from: front.length,
    growing,
    offset: 0,
    parts,
    text,
  });
  let settled = 0;

  // Only the whole source tells what each block of the others means.
  if (
    !isWhole &&
    getMarkdownParser(runtime).isLocal &&
    !landsMarkdownParagraph(runtime.registry)
  ) {
    let at = front.length;

    for (const [index, unit] of cut.units.entries()) {
      at += cut.gaps[index].length;
      if (at > unsure) break;
      at += unit.text.length;
      settled += 1;
    }
    if (unsure >= text.length) settled += 1;
  }

  return {
    result,
    source: {
      ...cut,
      ...top,
      newline: newlineOf(text),
      nextOffset: text.length + 1,
      refs,
      settled,
      style: styleOf(
        { children: parts.map(({ root }) => root), type: 'root' },
        text
      ),
      text,
    },
  };
};

/** Reads a stretch of a source alone, or returns null when that fails. */
export const readSourcePart = (
  runtime: MarkdownRuntime,
  text: string,
  policy: MarkdownParsePolicy,
  {
    goesOn,
    offset,
    refs,
  }: Readonly<{ goesOn: boolean; offset: number; refs: References }>
): (SourceCut & { unsure: number }) | null => {
  const diagnostics = new MarkdownDiagnostics();
  const read = convertText(runtime, text.toWellFormed(), policy, diagnostics, {
    goesOn,
    place: { lines: 0, offset },
    refs: references(refs),
  });

  if (!read || diagnostics.failure()) return null;
  const { growing, parts, unsure } = read;
  const blocks = normalizeDocumentChildren(runtime, nodesOf(parts));

  return {
    ...cutSource({
      blocks,
      diagnostics: diagnostics.all(),
      fitted: blocks.map(runtime.state.schema.fitBlock),
      from: 0,
      growing,
      offset,
      parts,
      text,
    }),
    unsure,
  };
};
